import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildDelivery, environmentsFromOutput, readEnvironment, snapshotStageDelivery } from "./delivery.js";
import { openLocalPullRequests, openRecordedDelivery, type LocalUnit } from "./local-pr.js";

const exec = promisify(execFile);

const units: LocalUnit[] = [
  { id: "api", title: "API service", files: [{ path: "src/api.ts", body: "export const api = 1;\n" }] },
  { id: "web", title: "Web client", files: [{ path: "src/web.ts", body: "export const web = 1;\n" }] },
];

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, windowsHide: true });
  return stdout;
}

test("intent-pr opens one local pull request and traces each unit file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "caidlc-pr-"));
  try {
    const opened = await openLocalPullRequests({
      work: path.join(root, "work"),
      remote: path.join(root, "remote"),
      strategy: "intent-pr",
      units,
    });
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0]?.unitIds, ["api", "web"]);
    assert.equal(opened[0]?.head, "pr-intent");
    const remote = path.join(root, "remote");
    const refs = await git(remote, ["ls-remote", "."]);
    assert.match(refs, /refs\/pull\/1\/head/);
    assert.equal(refs.includes("refs/pull/2/head"), false);
    const names = await git(remote, ["diff", "--name-only", "main", "refs/pull/1/head"]);
    assert.match(names, /src\/api\.ts/);
    assert.match(names, /src\/web\.ts/);
    assert.equal(opened[0]?.files.find((file) => file.path === "src/api.ts")?.unitId, "api");
    assert.equal(opened[0]?.files.find((file) => file.path === "src/web.ts")?.unitId, "web");
    const record = buildDelivery({
      units: units.map((unit) => ({ id: unit.id, title: unit.title })),
      strategy: "intent-pr",
      files: opened[0]?.files ?? [],
      environments: environmentsFromOutput("deployment-execution", "environment: staging\n"),
      pullRequests: opened.map((request) => ({
        id: request.id,
        unitIds: request.unitIds,
        head: request.head,
      })),
    });
    assert.equal(record.pullRequests.length, 1);
    assert.deepEqual(readEnvironment(record, "deployment-execution"), ["staging"]);
    assert.equal(record.files.find((file) => file.path === "src/api.ts")?.unitId, "api");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pr-per-unit opens one local pull request for each unit", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "caidlc-pr-"));
  try {
    const opened = await openLocalPullRequests({
      work: path.join(root, "work"),
      remote: path.join(root, "remote"),
      strategy: "pr-per-unit",
      units,
    });
    assert.equal(opened.length, 2);
    assert.deepEqual(
      opened.map((request) => request.unitIds),
      [["api"], ["web"]],
    );
    const remote = path.join(root, "remote");
    const refs = await git(remote, ["ls-remote", "."]);
    assert.match(refs, /refs\/pull\/1\/head/);
    assert.match(refs, /refs\/pull\/2\/head/);
    const first = await git(remote, ["diff", "--name-only", "main", "refs/pull/1/head"]);
    const second = await git(remote, ["diff", "--name-only", "main", "refs/pull/2/head"]);
    assert.match(first, /src\/api\.ts/);
    assert.equal(first.includes("src/web.ts"), false);
    assert.match(second, /src\/web\.ts/);
    assert.equal(second.includes("src/api.ts"), false);
    assert.equal(opened[0]?.files[0]?.unitId, "api");
    assert.equal(opened[1]?.files[0]?.unitId, "web");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const stageOutput = [
  "unit: api API service",
  "unit: web Web client",
  "environment: staging",
  "environment: prod",
  "file: api src/api.ts",
  "export const api = 1;",
  "<<<",
  "file: web src/web.ts",
  "export const web = 1;",
  "<<<",
].join("\n");

test("openRecordedDelivery stores one opened pull request and a non-empty file trace", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "caidlc-pr-"));
  try {
    const snap = snapshotStageDelivery("deployment-execution", stageOutput);
    const record = await openRecordedDelivery({
      work: path.join(root, "work"),
      remote: path.join(root, "remote"),
      strategy: "intent-pr",
      units: snap.units,
      environments: snap.environments,
    });
    assert.equal(record.pullRequests.length, 1);
    assert.equal(record.pullRequests[0]?.id, "1");
    assert.equal(record.pullRequests[0]?.head, "pr-intent");
    assert.deepEqual(record.pullRequests[0]?.unitIds, ["api", "web"]);
    assert.ok(record.files.length > 0);
    assert.equal(record.files.find((file) => file.path === "src/api.ts")?.unitId, "api");
    assert.equal(record.files.find((file) => file.path === "src/web.ts")?.unitId, "web");
    assert.deepEqual(readEnvironment(record, "deployment-execution"), ["staging", "prod"]);
    assert.deepEqual(readEnvironment(record, "deployment-pipeline"), []);
    const remote = path.join(root, "remote");
    const refs = await git(remote, ["ls-remote", "."]);
    assert.match(refs, /refs\/pull\/1\/head/);
    assert.equal(refs.includes("refs/pull/2/head"), false);
    const names = await git(remote, ["diff", "--name-only", "main", "refs/pull/1/head"]);
    assert.match(names, /src\/api\.ts/);
    assert.match(names, /src\/web\.ts/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("openRecordedDelivery stores one opened pull request for each unit", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "caidlc-pr-"));
  try {
    const snap = snapshotStageDelivery("deployment-execution", stageOutput);
    const record = await openRecordedDelivery({
      work: path.join(root, "work"),
      remote: path.join(root, "remote"),
      strategy: "pr-per-unit",
      units: snap.units,
      environments: snap.environments,
    });
    assert.equal(record.pullRequests.length, 2);
    assert.deepEqual(
      record.pullRequests.map((request) => request.id),
      ["1", "2"],
    );
    assert.deepEqual(
      record.pullRequests.map((request) => request.head),
      ["pr-api", "pr-web"],
    );
    assert.deepEqual(
      record.pullRequests.map((request) => request.unitIds),
      [["api"], ["web"]],
    );
    assert.equal(record.files.length, 2);
    assert.equal(record.files.find((file) => file.path === "src/api.ts")?.unitId, "api");
    assert.equal(record.files.find((file) => file.path === "src/web.ts")?.unitId, "web");
    const remote = path.join(root, "remote");
    const refs = await git(remote, ["ls-remote", "."]);
    assert.match(refs, /refs\/pull\/1\/head/);
    assert.match(refs, /refs\/pull\/2\/head/);
    const first = await git(remote, ["diff", "--name-only", "main", "refs/pull/1/head"]);
    const second = await git(remote, ["diff", "--name-only", "main", "refs/pull/2/head"]);
    assert.match(first, /src\/api\.ts/);
    assert.equal(first.includes("src/web.ts"), false);
    assert.match(second, /src\/web\.ts/);
    assert.equal(second.includes("src/api.ts"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("pr-per-unit opens a pull request only for the unit that snapshotted a file", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "caidlc-pr-"));
  try {
    const snap = snapshotStageDelivery(
      "deployment-execution",
      [
        "unit: web Web client",
        "unit: api API service",
        "environment: staging",
        "file: api src/api.ts",
        "export const api = 1;",
        "<<<",
      ].join("\n"),
    );
    assert.deepEqual(
      snap.units.map((unit) => [unit.id, unit.files.length]),
      [
        ["web", 0],
        ["api", 1],
      ],
    );
    const record = await openRecordedDelivery({
      work: path.join(root, "work"),
      remote: path.join(root, "remote"),
      strategy: "pr-per-unit",
      units: snap.units,
      environments: snap.environments,
    });
    assert.deepEqual(
      record.units.map((unit) => unit.id),
      ["web", "api"],
    );
    assert.equal(record.pullRequests.length, 1);
    assert.equal(record.pullRequests[0]?.id, "1");
    assert.equal(record.pullRequests[0]?.head, "pr-api");
    assert.deepEqual(record.pullRequests[0]?.unitIds, ["api"]);
    assert.deepEqual(record.files, [{ unitId: "api", path: "src/api.ts" }]);
    assert.deepEqual(readEnvironment(record, "deployment-execution"), ["staging"]);
    const remote = path.join(root, "remote");
    const refs = await git(remote, ["ls-remote", "."]);
    assert.match(refs, /refs\/pull\/1\/head/);
    assert.equal(refs.includes("refs/pull/2/head"), false);
    const names = await git(remote, ["diff", "--name-only", "main", "refs/pull/1/head"]);
    assert.match(names, /src\/api\.ts/);
    assert.equal(names.includes("src/web.ts"), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("openRecordedDelivery stores no fabricated pull request when no file was snapshotted", async () => {
  const snap = snapshotStageDelivery("code-generation", "unit: api API service\n");
  const record = await openRecordedDelivery({
    work: path.join(tmpdir(), "unused-work"),
    remote: path.join(tmpdir(), "unused-remote"),
    strategy: "intent-pr",
    units: snap.units,
    environments: snap.environments,
  });
  assert.deepEqual(record.pullRequests, []);
  assert.deepEqual(record.files, []);
  assert.deepEqual(record.units, [{ id: "api", title: "API service" }]);
});
