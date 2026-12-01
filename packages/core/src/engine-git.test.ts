import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { branchChanges, checkpoint, gitSubcommand, integrateBranch, prepareCheckout, remoteBranches, remoteBranchHead } from "./engine-git.js";
import { checkpointMessage, intentBranch, repositoryBindingSchema } from "./repository.js";

const root = mkdtempSync(path.join(os.tmpdir(), "caidlc-engine-git-"));
after(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd, encoding: "utf8" });
}

/** A bare remote whose main branch holds one README commit. */
function makeRemote(): string {
  const remote = path.join(root, "remote.git");
  const seed = path.join(root, "seed");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  writeFileSync(path.join(seed, "README.md"), "# app\n");
  git(seed, "add", "README.md");
  git(seed, "-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", remote, "main");
  return remote;
}

test("intent branch names are slugged from the intent and end with the run suffix", () => {
  assert.equal(
    intentBranch("Fix the login 500 on /signin!", "run_3LyHzzwplM1esAwUgPhsBQuBxHw"),
    "aidlc/fix-the-login-500-on-signin-qubxhw",
  );
});

test("intent branch keeps at most six words and a six-character suffix", () => {
  const branch = intentBranch("Add an audit log for every admin action in billing", "run_ABCDEF123456");
  assert.equal(branch, "aidlc/add-an-audit-log-for-every-123456");
  assert.equal(intentBranch("!!!", "r"), "aidlc/intent-r");
});

test("a binding must be an absolute local path until hosted providers land", () => {
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: path.join(root, "x"), baseBranch: "main" }).success, true);
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: "https://github.com/a/b.git", baseBranch: "main" }).success, false);
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: "relative/path", baseBranch: "main" }).success, false);
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: path.join(root, "x"), baseBranch: "../main" }).success, false);
});

test("checkpoint messages are Conventional Commits with the AIDLC trailers", () => {
  const ok = checkpointMessage({ stageId: "code-generation", executionId: "run_1", outcome: "succeeded", summary: "Fixed the null session.\nmore" });
  assert.equal(ok, "chore(aidlc): code-generation: Fixed the null session\n\nAIDLC-Stage: code-generation\nAIDLC-Execution: run_1\n");
  const protocol = checkpointMessage({ stageId: "units-generation", executionId: "run_1", outcome: "succeeded", summary: "unit: auth Login" });
  assert.match(protocol, /^chore\(aidlc\): checkpoint units-generation stage\n/);
  const failed = checkpointMessage({ stageId: "build-and-test", executionId: "run_1", outcome: "failed", unitId: "auth" });
  assert.match(failed, /^chore\(aidlc\): checkpoint failed build-and-test stage\n\nAIDLC-Stage: build-and-test\nAIDLC-Unit: auth\n/);
});

test("stages share one intent branch: create, commit, skip an empty stage, resume, and list changes", async () => {
  const remote = makeRemote();
  const branch = "aidlc/fix-login-abc123";

  const first = await prepareCheckout({ remote, base: "main", branch, dir: path.join(root, "ws1", "repo") });
  assert.equal(first.created, true);
  writeFileSync(path.join(root, "ws1", "repo", "login.ts"), "export const ok = true;\n");
  writeFileSync(path.join(root, "ws1", "repo", "README.md"), "# app\nfixed\n");
  const one = await checkpoint({
    dir: path.join(root, "ws1", "repo"),
    branch,
    message: checkpointMessage({ stageId: "code-generation", executionId: "run_1", outcome: "succeeded" }),
  });
  assert.match(one.commit ?? "", /^[0-9a-f]{40}$/);
  assert.deepEqual([...one.changes].sort((a, b) => (a.path < b.path ? -1 : 1)), [
    { status: "M", path: "README.md" },
    { status: "A", path: "login.ts" },
  ]);
  assert.equal(await remoteBranchHead(remote, branch), one.commit);

  const second = await prepareCheckout({ remote, base: "main", branch, dir: path.join(root, "ws2", "repo") });
  assert.equal(second.created, false, "a later stage resumes the intent branch");
  assert.equal(second.head, one.commit);
  assert.equal(readFileSync(path.join(root, "ws2", "repo", "login.ts"), "utf8"), "export const ok = true;\n");
  const none = await checkpoint({ dir: path.join(root, "ws2", "repo"), branch, message: "unused\n" });
  assert.deepEqual(none, { commit: null, changes: [] });

  const message = git(remote, "log", "-1", "--format=%B", branch);
  assert.match(message, /AIDLC-Stage: code-generation/);
  assert.equal(git(remote, "log", "-1", "--format=%an", branch).trim(), "AI-DLC engine");

  const changed = await branchChanges({ remote, base: "main", branch, scratch: path.join(root, "not-yet", "made", "scratch.git") });
  assert.deepEqual(changed.sort(), ["README.md", "login.ts"]);
  assert.equal(git(remote, "rev-parse", "main").trim().length, 40, "the base branch is untouched");
});

test("a stage that changes nothing still publishes the new intent branch", async () => {
  const remote = path.join(root, "remote.git");
  const branch = "aidlc/docs-only-zzz999";
  await prepareCheckout({ remote, base: "main", branch, dir: path.join(root, "ws3", "repo") });
  await checkpoint({ dir: path.join(root, "ws3", "repo"), branch, message: "unused\n" });
  assert.equal(await remoteBranchHead(remote, branch), git(remote, "rev-parse", "main").trim());
});

test("lanes branch off the intent branch and integrate into it with --no-ff; a conflict fails the lane", async () => {
  const remote = path.join(root, "lanes.git");
  const seed = path.join(root, "lanes-seed");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  writeFileSync(path.join(seed, "README.md"), "# app\n");
  git(seed, "add", "README.md");
  git(seed, "-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", remote, "main");
  const intent = "aidlc/two-units-abc123";
  // Each lane starts from the intent branch (here: not pushed yet, so from main) and commits its own file.
  for (const [lane, file, body] of [
    [`${intent}--s1-unit-api`, "api.ts", "export const api = 1;\n"],
    [`${intent}--s2-unit-ui`, "ui.ts", "export const ui = 1;\n"],
    [`${intent}--s2-unit-clash`, "README.md", "# clash\n"],
  ] as const) {
    const dir = path.join(root, "lanes", lane.replace(/[^a-z0-9]+/gi, "-"), "repo");
    await prepareCheckout({ remote, base: "main", branch: lane, dir });
    writeFileSync(path.join(dir, file), body);
    await checkpoint({ dir, branch: lane, message: `lane ${lane}\n` });
  }
  await integrateBranch({ remote, base: "main", into: intent, from: `${intent}--s1-unit-api`, dir: path.join(root, "integrate", "1"), message: "Integrate api" });
  // The intent branch moved on (README changed) before the clashing lane integrates.
  const work = path.join(root, "lanes", "intent", "repo");
  await prepareCheckout({ remote, base: "main", branch: intent, dir: work });
  writeFileSync(path.join(work, "README.md"), "# app, integrated\n");
  await checkpoint({ dir: work, branch: intent, message: "intent edit\n" });
  await integrateBranch({ remote, base: "main", into: intent, from: `${intent}--s2-unit-ui`, dir: path.join(root, "integrate", "2"), message: "Integrate ui" });
  const log = git(remote, "log", "--format=%s|%p", intent).trim().split("\n");
  assert.equal(log[0]?.split("|")[0], "Integrate ui");
  assert.equal(log[0]?.split("|")[1]?.split(" ").length, 2, "a --no-ff merge commit has two parents");
  assert.deepEqual(git(remote, "ls-tree", "--name-only", intent).trim().split("\n").sort(), ["README.md", "api.ts", "ui.ts"]);
  const before = git(remote, "rev-parse", intent).trim();
  await assert.rejects(
    integrateBranch({ remote, base: "main", into: intent, from: `${intent}--s2-unit-clash`, dir: path.join(root, "integrate", "3"), message: "Integrate clash" }),
    /does not merge cleanly into .*: conflicts in README.md$/,
  );
  assert.equal(git(remote, "rev-parse", intent).trim(), before, "a failed integration leaves the intent branch as it was");
});

test("a git failure names its subcommand past -c options", () => {
  assert.equal(gitSubcommand(["-c", "user.name=a", "-c", "user.email=b", "merge", "--no-ff"]), "merge");
  assert.equal(gitSubcommand(["clone", "--quiet"]), "clone");
  assert.equal(gitSubcommand(["-C", "dir", "status"]), "status");
});

test("repository directories (slice 41): a sparse checkout holds only the chosen directories, and only changes inside them are committed", async () => {
  const remote = path.join(root, "sparse.git");
  const seed = path.join(root, "sparse-seed");
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  for (const file of ["README.md", "services/api/index.ts", "services/web/index.ts", "libs/core/util.ts"]) {
    mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
    writeFileSync(path.join(seed, file), `// ${file}\n`);
  }
  git(seed, "add", "--all");
  git(seed, "-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", remote, "main");
  git(seed, "branch", "release");
  git(seed, "push", "--quiet", remote, "release");
  assert.deepEqual(await remoteBranches(remote), ["main", "release"]);

  const dir = path.join(root, "sparse-checkout");
  await prepareCheckout({ remote, base: "release", branch: "aidlc/sparse-x", dir, directories: ["services/api/", "libs/core"] });
  assert.equal(existsSync(path.join(dir, "services/api/index.ts")), true);
  assert.equal(existsSync(path.join(dir, "libs/core/util.ts")), true);
  assert.equal(existsSync(path.join(dir, "services/web/index.ts")), false, "other directories are left out");
  assert.equal(existsSync(path.join(dir, "README.md")), false, "so are files at the root");

  writeFileSync(path.join(dir, "services/api/index.ts"), "// changed\n");
  mkdirSync(path.join(dir, "services/web"), { recursive: true });
  writeFileSync(path.join(dir, "services/web/new.ts"), "// outside\n");
  writeFileSync(path.join(dir, "ROOT.md"), "outside\n");
  const saved = await checkpoint({ dir, branch: "aidlc/sparse-x", message: "chore: sparse", directories: ["services/api", "libs/core"] });
  assert.deepEqual(saved.changes, [{ status: "M", path: "services/api/index.ts" }]);
  assert.deepEqual(git(remote, "ls-tree", "-r", "--name-only", "aidlc/sparse-x").trim().split("\n").sort(), [
    "README.md",
    "libs/core/util.ts",
    "services/api/index.ts",
    "services/web/index.ts",
  ]);
});
