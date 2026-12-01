import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

/**
 * Git on the worker host. The agent never runs git and never holds the remote or its credentials;
 * the host clones into the sandbox workspace before a stage and commits and pushes after it.
 */

const identity = ["-c", "user.name=AI-DLC engine", "-c", "user.email=aidlc-engine@users.noreply.local"];
// The checkout is written by the sandbox user, so its owner can differ from the host user.
// autocrlf is off so a Windows host hands the Linux sandbox the repository's exact bytes.
const safe = ["-c", "safe.directory=*", "-c", "core.autocrlf=false"];

/**
 * How the host authenticates to a hosted remote (slice 24): one HTTP header, passed to git through its
 * environment for that one command. It is never put in a URL, never written to .git/config, and so never
 * reaches the checkout the sandbox sees.
 */
export type GitAuth = { header: string };

/** The header GitHub accepts for a token over HTTPS. */
export function githubGitAuth(token: string): GitAuth {
  return { header: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` };
}

/** The header Azure DevOps accepts for a personal access token over HTTPS. */
export function azureDevOpsGitAuth(token: string): GitAuth {
  return { header: `AUTHORIZATION: basic ${Buffer.from(`:${token}`).toString("base64")}` };
}

/** git's per-command config through the environment, so the header is not on the command line either. */
export function gitAuthEnv(auth: GitAuth | null | undefined): Record<string, string> {
  if (!auth) return {};
  return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: auth.header };
}

/** A working directory for commands about a remote: its parent folder when local, a temp folder when hosted. */
function remoteCwd(remote: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(remote) ? tmpdir() : path.dirname(remote);
}

/** The git subcommand in an argument list, past any `-c key=value` options (verification S8 showed "git -c failed"). */
export function gitSubcommand(args: readonly string[]): string {
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? "";
    if (arg === "-c" || arg === "-C") {
      index++;
      continue;
    }
    if (!arg.startsWith("-")) return arg;
  }
  return "";
}

async function git(cwd: string, args: string[], auth?: GitAuth | null): Promise<string> {
  try {
    const { stdout } = await exec("git", [...safe, ...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...gitAuthEnv(auth) },
    });
    return stdout;
  } catch (error) {
    // git reports some failures (a merge conflict) on stdout, not stderr.
    const failure = error as { stderr?: string; stdout?: string };
    const output = failure.stderr?.trim() || failure.stdout?.trim() || "";
    const detail = output.split(/\r?\n/).slice(-3).join(" ");
    throw new Error(`git ${gitSubcommand(args)} failed${detail ? `: ${detail}` : ""}`);
  }
}

/** The sparse-checkout patterns for repository directories: each directory and everything under it. */
export function sparsePatterns(directories: readonly string[]): string[] {
  return directories.map((dir) => `/${dir.replace(/^\/+|\/+$/g, "")}/`);
}

/** The remote's branch names (slice 41), for choosing an intent's base branch. */
export async function remoteBranches(remote: string, auth?: GitAuth | null): Promise<string[]> {
  const out = await git(remoteCwd(remote), ["ls-remote", "--heads", remote], auth);
  return out
    .split(/\r?\n/)
    .map((line) => line.split("\t")[1] ?? "")
    .filter((ref) => ref.startsWith("refs/heads/"))
    .map((ref) => ref.slice("refs/heads/".length))
    .sort();
}

/** Whether a branch exists on the remote. */
export async function remoteHasBranch(remote: string, branch: string, auth?: GitAuth | null): Promise<boolean> {
  const out = await git(remoteCwd(remote), ["ls-remote", "--heads", remote, `refs/heads/${branch}`], auth);
  return out.trim().length > 0;
}

/** The commit a branch points at on the remote, or null when it does not exist. */
export async function remoteBranchHead(remote: string, branch: string, auth?: GitAuth | null): Promise<string | null> {
  const out = await git(remoteCwd(remote), ["ls-remote", "--heads", remote, `refs/heads/${branch}`], auth);
  const sha = out.trim().split(/\s+/)[0];
  return sha && /^[0-9a-f]{40}$/.test(sha) ? sha : null;
}

/**
 * Clones the intent branch into dir. The first stage clones the base branch and creates the intent branch.
 * dir must not exist yet or be empty.
 */
export async function prepareCheckout(input: {
  remote: string;
  base: string;
  branch: string;
  dir: string;
  /**
   * A restarted run's starting point (ADR 0008): a commit on an earlier run's branch. Used only while the
   * intent branch does not exist yet; the new branch starts there instead of at the base branch.
   */
  seed?: { branch: string; commit: string } | null;
  auth?: GitAuth | null;
  /** Repository directories (slice 41): only these are checked out; empty checks out everything. */
  directories?: readonly string[];
}): Promise<{ created: boolean; head: string }> {
  await rm(input.dir, { recursive: true, force: true });
  await mkdir(path.dirname(input.dir), { recursive: true });
  const exists = await remoteHasBranch(input.remote, input.branch, input.auth);
  const seed = !exists && input.seed && /^[0-9a-f]{40}$/.test(input.seed.commit) ? input.seed : null;
  const from = exists ? input.branch : seed ? seed.branch : input.base;
  await git(path.dirname(input.dir), ["clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=false", "--branch", from, input.remote, input.dir], input.auth);
  if (!exists) {
    await git(input.dir, seed ? ["checkout", "--quiet", "-b", input.branch, seed.commit] : ["checkout", "--quiet", "-b", input.branch]);
  }
  if (input.directories && input.directories.length > 0) {
    // Non-cone patterns, so files at the root and in other directories are left out too, not only other folders.
    await git(input.dir, ["sparse-checkout", "set", "--no-cone", ...sparsePatterns(input.directories)]);
  }
  const head = (await git(input.dir, ["rev-parse", "HEAD"])).trim();
  return { created: !exists, head };
}

export type Checkpoint = {
  /** Null when the stage changed nothing. */
  commit: string | null;
  /** `A`, `M`, `D`, or `R` with the path, for each changed file. */
  changes: { status: string; path: string }[];
};

/** Commits everything the stage left in the checkout and pushes the intent branch. */
export async function checkpoint(input: {
  dir: string;
  branch: string;
  message: string;
  auth?: GitAuth | null;
  /** Repository directories (slice 41): only changes inside them are committed. */
  directories?: readonly string[];
}): Promise<Checkpoint> {
  // With a sparse checkout, a file the agent left outside the chosen directories is not committed.
  await git(input.dir, input.directories && input.directories.length > 0 ? ["add", "--all", "--", ...input.directories] : ["add", "--all"]);
  const staged = await git(input.dir, ["diff", "--cached", "--name-status", "--find-renames"]);
  const changes = staged
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .filter((parts) => parts.length >= 2 && parts[0])
    .map((parts) => ({ status: (parts[0] ?? "").charAt(0), path: parts[parts.length - 1] ?? "" }));
  if (changes.length === 0) {
    // The branch is still pushed, so the first stage's branch exists even when it changed nothing.
    await git(input.dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${input.branch}`], input.auth);
    return { commit: null, changes: [] };
  }
  await commitWithMessage(input.dir, input.message);
  const commit = (await git(input.dir, ["rev-parse", "HEAD"])).trim();
  await git(input.dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${input.branch}`], input.auth);
  return { commit, changes };
}

async function commitWithMessage(dir: string, message: string): Promise<void> {
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const child = execFile(
      "git",
      [...safe, ...identity, "commit", "--quiet", "--no-verify", "--file", "-"],
      { cwd: dir, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
      (error, _stdout, stderr) => {
        if (error) {
          rejectPromise(new Error(`git commit failed${stderr ? `: ${String(stderr).trim().split(/\r?\n/).pop()}` : ""}`));
          return;
        }
        resolvePromise();
      },
    );
    child.stdin?.end(message);
  });
}

/** Paths that differ between the base branch and the intent branch on the remote. */
export async function branchChanges(input: { remote: string; base: string; branch: string; scratch: string; auth?: GitAuth | null }): Promise<string[]> {
  await rm(input.scratch, { recursive: true, force: true });
  await mkdir(path.dirname(input.scratch), { recursive: true });
  await git(path.dirname(input.scratch), ["clone", "--quiet", "--bare", "--no-hardlinks", input.remote, input.scratch], input.auth);
  try {
    const out = await git(input.scratch, ["diff", "--name-only", `${input.base}...${input.branch}`]);
    return out.split(/\r?\n/).filter((line) => line.length > 0);
  } finally {
    await rm(input.scratch, { recursive: true, force: true });
  }
}

/**
 * Integrates a lane's branch into the intent branch with `--no-ff` (ADR 0005), and pushes it. The intent branch
 * is created from the base when no stage has pushed it yet. A conflict aborts the merge and throws: the lane
 * fails rather than leaving a half-merged branch.
 */
export async function integrateBranch(input: {
  remote: string;
  base: string;
  into: string;
  from: string;
  dir: string;
  message: string;
  auth?: GitAuth | null;
}): Promise<{ commit: string }> {
  await rm(input.dir, { recursive: true, force: true });
  await mkdir(path.dirname(input.dir), { recursive: true });
  const exists = await remoteHasBranch(input.remote, input.into, input.auth);
  await git(
    path.dirname(input.dir),
    ["clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=false", "--branch", exists ? input.into : input.base, input.remote, input.dir],
    input.auth,
  );
  try {
    if (!exists) await git(input.dir, ["checkout", "--quiet", "-b", input.into]);
    await git(input.dir, ["fetch", "--quiet", "origin", `${input.from}:refs/remotes/origin/${input.from}`], input.auth);
    try {
      await git(input.dir, [...identity, "merge", "--no-ff", "--no-edit", "-m", input.message, `origin/${input.from}`]);
    } catch (error) {
      // Name the files that conflict, so a halted lane says what to fix.
      const conflicted = (await git(input.dir, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ""))
        .split(/\r?\n/)
        .filter((line) => line.trim().length > 0);
      await git(input.dir, ["merge", "--abort"]).catch(() => undefined);
      const why =
        conflicted.length > 0
          ? `conflicts in ${conflicted.slice(0, 10).join(", ")}${conflicted.length > 10 ? ` and ${conflicted.length - 10} more` : ""}`
          : error instanceof Error
            ? error.message.split("\n")[0]
            : String(error);
      throw new Error(`${input.from} does not merge cleanly into ${input.into}: ${why}`);
    }
    await git(input.dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${input.into}`], input.auth);
    return { commit: (await git(input.dir, ["rev-parse", "HEAD"])).trim() };
  } finally {
    await rm(input.dir, { recursive: true, force: true });
  }
}

/**
 * Whether a branch has been merged into the base: its tip is already in the base's history. A local
 * repository has no pull-request page, so this is how its delivery wait closes (slice 26).
 */
export async function branchMerged(input: { remote: string; base: string; branch: string; scratch: string; auth?: GitAuth | null }): Promise<boolean> {
  const head = await remoteBranchHead(input.remote, input.branch, input.auth);
  if (!head) return false;
  await rm(input.scratch, { recursive: true, force: true });
  await mkdir(path.dirname(input.scratch), { recursive: true });
  await git(path.dirname(input.scratch), ["clone", "--quiet", "--bare", "--no-hardlinks", input.remote, input.scratch], input.auth);
  try {
    await git(input.scratch, ["merge-base", "--is-ancestor", head, input.base]);
    return true;
  } catch {
    return false;
  } finally {
    await rm(input.scratch, { recursive: true, force: true });
  }
}

/**
 * A unit's own branch for pr-per-unit delivery (ADR 0003): the base branch plus that unit's declared
 * files, committed by the engine and pushed. Returns the paths the commit changed, or none when the
 * files already match the base (then nothing is pushed).
 */
export async function publishUnitBranch(input: {
  remote: string;
  base: string;
  branch: string;
  files: readonly { path: string; body: string }[];
  dir: string;
  message: string;
  auth?: GitAuth | null;
}): Promise<string[]> {
  await rm(input.dir, { recursive: true, force: true });
  await mkdir(path.dirname(input.dir), { recursive: true });
  await git(path.dirname(input.dir), ["clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=false", "--branch", input.base, input.remote, input.dir], input.auth);
  try {
    await git(input.dir, ["checkout", "--quiet", "-B", input.branch]);
    const root = path.resolve(input.dir);
    for (const file of input.files) {
      if (file.path.includes("\\") || path.isAbsolute(file.path) || file.path.split("/").includes("..")) {
        throw new Error(`Refusing path ${file.path}`);
      }
      const full = path.resolve(root, file.path);
      if (!full.startsWith(`${root}${path.sep}`)) throw new Error(`Refusing path ${file.path}`);
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, file.body);
    }
    await git(input.dir, ["add", "--all"]);
    const staged = await git(input.dir, ["diff", "--cached", "--name-only"]);
    const changed = staged.split(/\r?\n/).filter((line) => line.length > 0);
    if (changed.length === 0) return [];
    await commitWithMessage(input.dir, input.message);
    await git(input.dir, ["push", "--quiet", "--force", "origin", `HEAD:refs/heads/${input.branch}`], input.auth);
    return changed;
  } finally {
    await rm(input.dir, { recursive: true, force: true });
  }
}
