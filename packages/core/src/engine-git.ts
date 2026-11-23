import { execFile } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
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

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", [...safe, ...args], {
      cwd,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout;
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim().split(/\r?\n/).slice(-3).join(" ");
    throw new Error(`git ${args[0] ?? ""} failed${stderr ? `: ${stderr}` : ""}`);
  }
}

/** Whether a branch exists on the remote. */
export async function remoteHasBranch(remote: string, branch: string): Promise<boolean> {
  const out = await git(path.dirname(remote), ["ls-remote", "--heads", remote, `refs/heads/${branch}`]);
  return out.trim().length > 0;
}

/** The commit a branch points at on the remote, or null when it does not exist. */
export async function remoteBranchHead(remote: string, branch: string): Promise<string | null> {
  const out = await git(path.dirname(remote), ["ls-remote", "--heads", remote, `refs/heads/${branch}`]);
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
}): Promise<{ created: boolean; head: string }> {
  await rm(input.dir, { recursive: true, force: true });
  await mkdir(path.dirname(input.dir), { recursive: true });
  const exists = await remoteHasBranch(input.remote, input.branch);
  const seed = !exists && input.seed && /^[0-9a-f]{40}$/.test(input.seed.commit) ? input.seed : null;
  const from = exists ? input.branch : seed ? seed.branch : input.base;
  await git(path.dirname(input.dir), ["clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=false", "--branch", from, input.remote, input.dir]);
  if (!exists) {
    await git(input.dir, seed ? ["checkout", "--quiet", "-b", input.branch, seed.commit] : ["checkout", "--quiet", "-b", input.branch]);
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
export async function checkpoint(input: { dir: string; branch: string; message: string }): Promise<Checkpoint> {
  await git(input.dir, ["add", "--all"]);
  const staged = await git(input.dir, ["diff", "--cached", "--name-status", "--find-renames"]);
  const changes = staged
    .split(/\r?\n/)
    .map((line) => line.split("\t"))
    .filter((parts) => parts.length >= 2 && parts[0])
    .map((parts) => ({ status: (parts[0] ?? "").charAt(0), path: parts[parts.length - 1] ?? "" }));
  if (changes.length === 0) {
    // The branch is still pushed, so the first stage's branch exists even when it changed nothing.
    await git(input.dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${input.branch}`]);
    return { commit: null, changes: [] };
  }
  await commitWithMessage(input.dir, input.message);
  const commit = (await git(input.dir, ["rev-parse", "HEAD"])).trim();
  await git(input.dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${input.branch}`]);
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
export async function branchChanges(input: { remote: string; base: string; branch: string; scratch: string }): Promise<string[]> {
  await rm(input.scratch, { recursive: true, force: true });
  await mkdir(path.dirname(input.scratch), { recursive: true });
  await git(path.dirname(input.scratch), ["clone", "--quiet", "--bare", "--no-hardlinks", input.remote, input.scratch]);
  try {
    const out = await git(input.scratch, ["diff", "--name-only", `${input.base}...${input.branch}`]);
    return out.split(/\r?\n/).filter((line) => line.length > 0);
  } finally {
    await rm(input.scratch, { recursive: true, force: true });
  }
}
