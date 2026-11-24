import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { checkpoint, gitAuthEnv, githubGitAuth, prepareCheckout } from "./engine-git.js";
import { githubProvider, openHostedDelivery, ProviderError, type PullRequestProvider } from "./pull-request.js";
import { githubRepository, repositoryBindingSchema } from "./repository.js";

const root = mkdtempSync(path.join(os.tmpdir(), "caidlc-pr-"));
after(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "safe.directory=*", ...args], { cwd, encoding: "utf8" });
}

function makeRemote(name: string): string {
  const remote = path.join(root, `${name}.git`);
  const seed = path.join(root, `${name}-seed`);
  git(root, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  git(root, "init", "--quiet", "--initial-branch=main", seed);
  writeFileSync(path.join(seed, "README.md"), "# app\n");
  git(seed, "add", "README.md");
  git(seed, "-c", "user.name=seed", "-c", "user.email=seed@example.com", "commit", "--quiet", "-m", "base");
  git(seed, "push", "--quiet", remote, "main");
  return remote;
}

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function fakeFetch(responses: { status: number; body: unknown }[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, ...init });
    const next = responses.shift() ?? { status: 500, body: {} };
    return { status: next.status, ok: next.status >= 200 && next.status < 300, json: async () => next.body };
  };
  return { calls, fetch };
}

function recordingProvider(): PullRequestProvider & { opened: { head: string; base: string; title: string }[] } {
  const opened: { head: string; base: string; title: string }[] = [];
  return {
    host: "github",
    opened,
    async check() {},
    async open(request) {
      opened.push({ head: request.head, base: request.base, title: request.title });
      return { number: opened.length, url: `https://github.com/acme/app/pull/${opened.length}`, head: request.head, created: true };
    },
  };
}

test("a GitHub binding takes the HTTPS URL, refuses credentials in it, and finds the API", () => {
  assert.deepEqual(githubRepository("https://github.com/acme/app.git"), { owner: "acme", repo: "app", apiBase: "https://api.github.com" });
  assert.deepEqual(githubRepository("https://git.corp.example/team/svc"), { owner: "team", repo: "svc", apiBase: "https://git.corp.example/api/v3" });
  assert.equal(githubRepository("git@github.com:acme/app.git"), null);
  assert.equal(repositoryBindingSchema.parse({ name: "app", url: "https://github.com/acme/app", baseBranch: "main", host: "github" }).host, "github");
  assert.equal(repositoryBindingSchema.parse({ name: "app", url: path.join(root, "x"), baseBranch: "main" }).host, "local");
  const leaked = repositoryBindingSchema.safeParse({ name: "app", url: "https://ghp_x@github.com/acme/app", baseBranch: "main", host: "github" });
  assert.equal(leaked.success, false);
  assert.match(JSON.stringify(leaked.error?.issues), /not in the URL/);
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: "https://github.com/acme/app", baseBranch: "main", host: "local" }).success, false);
  // Since slice 25 an Azure DevOps clone URL binds; a GitHub URL under that host does not.
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: "https://dev.azure.com/o/p/_git/r", baseBranch: "main", host: "azure-devops" }).success, true);
  assert.equal(repositoryBindingSchema.safeParse({ name: "app", url: "https://github.com/acme/app", baseBranch: "main", host: "azure-devops" }).success, false);
});

test("git gets the token only as a per-command header in its environment", () => {
  const env = gitAuthEnv(githubGitAuth("tok_123"));
  assert.equal(env.GIT_CONFIG_KEY_0, "http.extraHeader");
  assert.equal(env.GIT_CONFIG_VALUE_0, `AUTHORIZATION: basic ${Buffer.from("x-access-token:tok_123").toString("base64")}`);
  assert.deepEqual(gitAuthEnv(null), {});
});

test("the GitHub provider opens a pull request, finds an existing one, and never echoes the token", async () => {
  const created = fakeFetch([{ status: 201, body: { number: 7, html_url: "https://github.com/acme/app/pull/7" } }]);
  const provider = githubProvider({ url: "https://github.com/acme/app", token: "tok_secret", fetch: created.fetch });
  const opened = await provider.open({ head: "aidlc/fix-1", base: "main", title: "Fix", body: "b" });
  assert.deepEqual(opened, { number: 7, url: "https://github.com/acme/app/pull/7", head: "aidlc/fix-1", created: true });
  assert.equal(created.calls[0]?.url, "https://api.github.com/repos/acme/app/pulls");
  assert.equal(created.calls[0]?.headers.authorization, "Bearer tok_secret");
  assert.deepEqual(JSON.parse(created.calls[0]?.body ?? "{}").head, "aidlc/fix-1");

  const existing = fakeFetch([
    { status: 422, body: { message: "A pull request already exists" } },
    { status: 200, body: [{ number: 3, html_url: "https://github.com/acme/app/pull/3" }] },
  ]);
  const again = await githubProvider({ url: "https://github.com/acme/app", token: "t", fetch: existing.fetch }).open({
    head: "aidlc/fix-1",
    base: "main",
    title: "Fix",
    body: "b",
  });
  assert.deepEqual([again.number, again.created], [3, false]);
  assert.match(existing.calls[1]?.url ?? "", /pulls\?head=acme%3Aaidlc%2Ffix-1&base=main&state=open/);

  const refused = fakeFetch([{ status: 403, body: { message: "Resource not accessible by personal access token" } }]);
  await assert.rejects(
    githubProvider({ url: "https://github.com/acme/app", token: "tok_secret", fetch: refused.fetch }).open({ head: "h", base: "main", title: "t", body: "" }),
    (error: unknown) => error instanceof ProviderError && error.status === 403 && /Pull requests and Contents/.test(error.message) && !error.message.includes("tok_secret"),
  );
  const missing = fakeFetch([{ status: 404, body: {} }]);
  await assert.rejects(githubProvider({ url: "https://github.com/acme/app", token: "t", fetch: missing.fetch }).check("main"), /no such repository or branch/);
});

test("intent-pr opens one pull request from the branch the stages committed to", async () => {
  const remote = makeRemote("intent");
  const work = path.join(root, "intent-work");
  await prepareCheckout({ remote, base: "main", branch: "aidlc/fix-slug-abc123", dir: work });
  writeFileSync(path.join(work, "slug.js"), "export const slug = (s) => s;\n");
  await checkpoint({ dir: work, branch: "aidlc/fix-slug-abc123", message: "chore(aidlc): code-generation" });
  const provider = recordingProvider();
  const record = await openHostedDelivery({
    remote,
    auth: null,
    base: "main",
    branch: "aidlc/fix-slug-abc123",
    strategy: "intent-pr",
    units: [{ id: "slug", title: "Slug", files: [{ path: "slug.js", body: "export const slug = (s) => s;\n" }] }],
    environments: [],
    provider,
    title: "Fix slug",
    body: "body",
    scratch: path.join(root, "intent-scratch"),
  });
  assert.deepEqual(provider.opened, [{ head: "aidlc/fix-slug-abc123", base: "main", title: "Fix slug" }]);
  assert.equal(record.pullRequests[0]?.url, "https://github.com/acme/app/pull/1");
  assert.equal(record.pullRequests[0]?.host, "github");
  assert.deepEqual(record.files, [{ unitId: "slug", path: "slug.js" }]);
});

test("pr-per-unit pushes one unit branch each from the base and opens one pull request per unit", async () => {
  const remote = makeRemote("units");
  const provider = recordingProvider();
  const record = await openHostedDelivery({
    remote,
    auth: null,
    base: "main",
    branch: "aidlc/two-units-xyz789",
    strategy: "pr-per-unit",
    units: [
      { id: "api", title: "API", files: [{ path: "src/api.js", body: "api\n" }] },
      { id: "ui", title: "UI", files: [{ path: "src/ui.js", body: "ui\n" }] },
    ],
    environments: [],
    provider,
    title: "Two units",
    body: "body",
    scratch: path.join(root, "units-scratch"),
  });
  assert.deepEqual(
    provider.opened.map((item) => item.head),
    ["aidlc/two-units-xyz789--unit-api", "aidlc/two-units-xyz789--unit-ui"],
  );
  assert.deepEqual(record.pullRequests.map((request) => [request.id, request.number, request.unitIds[0]]), [["1", 1, "api"], ["2", 2, "ui"]]);
  const files = git(root, "--git-dir", remote, "ls-tree", "-r", "--name-only", "aidlc/two-units-xyz789--unit-ui").trim().split("\n");
  assert.deepEqual(files.sort(), ["README.md", "src/ui.js"]);
  await assert.rejects(
    openHostedDelivery({
      remote,
      auth: null,
      base: "main",
      branch: "aidlc/escape-000000",
      strategy: "pr-per-unit",
      units: [{ id: "bad", title: "Bad", files: [{ path: "../outside.js", body: "x" }] }],
      environments: [],
      provider: recordingProvider(),
      title: "t",
      body: "",
      scratch: path.join(root, "escape-scratch"),
    }),
    /Refusing path/,
  );
});

test("an Azure DevOps binding takes the clone URL, drops the organization user name, and refuses a password", async () => {
  const { azureDevOpsRepository, normalizeRepositoryUrl } = await import("./repository.js");
  assert.deepEqual(azureDevOpsRepository("https://dev.azure.com/acme/Shop%20App/_git/api"), {
    organization: "acme",
    project: "Shop App",
    repo: "api",
    apiBase: "https://dev.azure.com/acme",
    webBase: "https://dev.azure.com/acme/Shop%20App/_git/api",
  });
  assert.equal(azureDevOpsRepository("https://acme.visualstudio.com/DefaultCollection/shop/_git/api")?.organization, "acme");
  assert.equal(azureDevOpsRepository("https://github.com/acme/app"), null);
  assert.equal(normalizeRepositoryUrl("azure-devops", "https://acme@dev.azure.com/acme/shop/_git/api"), "https://dev.azure.com/acme/shop/_git/api");
  assert.equal(
    repositoryBindingSchema.parse({ name: "api", url: "https://dev.azure.com/acme/shop/_git/api", baseBranch: "main", host: "azure-devops" }).host,
    "azure-devops",
  );
  assert.equal(
    repositoryBindingSchema.safeParse({ name: "api", url: "https://acme:pat@dev.azure.com/acme/shop/_git/api", baseBranch: "main", host: "azure-devops" }).success,
    false,
  );
});

test("the Azure DevOps provider opens a pull request, finds an active one, checks the base branch, and never echoes the token", async () => {
  const { azureDevOpsProvider } = await import("./pull-request.js");
  const url = "https://dev.azure.com/acme/shop/_git/api";
  const created = fakeFetch([{ status: 201, body: { pullRequestId: 42 } }]);
  const provider = azureDevOpsProvider({ url, token: "pat_secret", fetch: created.fetch });
  const opened = await provider.open({ head: "aidlc/fix-1", base: "main", title: "Fix", body: "b" });
  assert.deepEqual(opened, { number: 42, url: "https://dev.azure.com/acme/shop/_git/api/pullrequest/42", head: "aidlc/fix-1", created: true });
  assert.equal(created.calls[0]?.url, "https://dev.azure.com/acme/shop/_apis/git/repositories/api/pullrequests?api-version=7.1");
  assert.equal(created.calls[0]?.headers.authorization, `Basic ${Buffer.from(":pat_secret").toString("base64")}`);
  assert.deepEqual(
    [JSON.parse(created.calls[0]?.body ?? "{}").sourceRefName, JSON.parse(created.calls[0]?.body ?? "{}").targetRefName],
    ["refs/heads/aidlc/fix-1", "refs/heads/main"],
  );

  const active = fakeFetch([
    { status: 409, body: { message: "TF401179: An active pull request for the source and target branch already exists." } },
    { status: 200, body: { value: [{ pullRequestId: 9 }] } },
  ]);
  const again = await azureDevOpsProvider({ url, token: "t", fetch: active.fetch }).open({ head: "aidlc/fix-1", base: "main", title: "Fix", body: "" });
  assert.deepEqual([again.number, again.created], [9, false]);
  assert.match(active.calls[1]?.url ?? "", /searchCriteria\.sourceRefName=refs%2Fheads%2Faidlc%2Ffix-1/);

  const branches = fakeFetch([{ status: 200, body: { value: [{ name: "refs/heads/main" }] } }]);
  await azureDevOpsProvider({ url, token: "t", fetch: branches.fetch }).check("main");
  assert.match(branches.calls[0]?.url ?? "", /refs\?filter=heads%2Fmain&api-version=7\.1/);
  const none = fakeFetch([{ status: 200, body: { value: [] } }]);
  await assert.rejects(azureDevOpsProvider({ url, token: "t", fetch: none.fetch }).check("develop"), /no such project, repository or branch/);
  // Without valid auth Azure DevOps answers 203 with a sign-in page instead of 401.
  const signIn = fakeFetch([{ status: 203, body: {} }]);
  await assert.rejects(
    azureDevOpsProvider({ url, token: "pat_secret", fetch: signIn.fetch }).check("main"),
    (error: unknown) => error instanceof ProviderError && /token was refused/.test(error.message) && !error.message.includes("pat_secret"),
  );
});

test("a failed delivery holds at its own gate with retry and skip, and a wait can close (slice 26)", async () => {
  const { pauseSpec, resumeTarget } = await import("./pause.js");
  const { gateOptions } = await import("./gate-decision.js");
  const { integrationWaitSchema, nextWaitCheck } = await import("./wait.js");
  const { pauseNotice } = await import("./notification.js");
  assert.deepEqual(pauseSpec("delivery-failed"), { gateId: "delivery-failed", eventName: "delivery-failed-answered", kind: "delivery-failed" });
  assert.equal(pauseSpec("delivery-failed", undefined, 2).gateId, "delivery-failed#r2");
  assert.equal(resumeTarget("delivery-failed#r2").eventName, "delivery-failed-answered#r2");
  assert.deepEqual(gateOptions({ kind: "delivery-failed", revision: 0, laterStages: [] }), ["retry", "skip"]);
  assert.deepEqual(gateOptions({ kind: "delivery-failed", revision: 3, laterStages: [] }), ["skip"]);
  assert.match(pauseNotice("delivery-failed", null), /Delivery failed/);
  for (const status of ["OPEN", "MERGED", "CLOSED"]) {
    assert.equal(integrationWaitSchema.safeParse({ executionId: "r", waitId: "pr:7", kind: "PR", status, nextCheckAt: null }).success, true);
  }
  assert.equal(nextWaitCheck(new Date("2026-11-22T12:00:00.000Z"), true), "2026-11-22T12:05:00.000Z");
});

test("each host reports a pull request as open, merged or closed", async () => {
  const { azureDevOpsProvider } = await import("./pull-request.js");
  const github = (body: unknown) => githubProvider({ url: "https://github.com/acme/app", token: "t", fetch: fakeFetch([{ status: 200, body }]).fetch });
  assert.equal(await github({ state: "open", merged: false }).status?.(7), "open");
  assert.equal(await github({ state: "closed", merged: true }).status?.(7), "merged");
  assert.equal(await github({ state: "closed", merged: false, merged_at: null }).status?.(7), "closed");
  const azure = (status: string) =>
    azureDevOpsProvider({ url: "https://dev.azure.com/acme/shop/_git/api", token: "t", fetch: fakeFetch([{ status: 200, body: { status } }]).fetch });
  assert.equal(await azure("active").status?.(9), "open");
  assert.equal(await azure("completed").status?.(9), "merged");
  assert.equal(await azure("abandoned").status?.(9), "closed");
});
