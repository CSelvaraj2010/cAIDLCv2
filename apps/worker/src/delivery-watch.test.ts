import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRuntimeSettings, ENGINE_VERSION, type DeliveryRecord, type ExecutionHeader, type GateState, type IntegrationWait } from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";
import { checkDelivery, pollDeliveries, resyncTracker, type WatchDeps } from "./delivery-watch.js";

const RUN = "run-9";
const SPACE = "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11";
const NOW = new Date("2026-11-22T12:00:00.000Z");

function deps(options: {
  host: "github" | "local";
  state?: "open" | "merged" | "closed" | "error";
  localMerged?: boolean;
  status?: ExecutionHeader["status"];
}) {
  const waits: IntegrationWait[] = [{ executionId: RUN, waitId: "pr:7", kind: "PR", status: "OPEN", nextCheckAt: null }];
  const record: DeliveryRecord = {
    units: [{ id: "slug", title: "Slug" }],
    pullRequests: [
      options.host === "github"
        ? { id: "7", unitIds: ["slug"], head: "aidlc/fix-slug-abc123", url: "https://github.com/acme/app/pull/7", number: 7, host: "github" }
        : { id: "7", unitIds: ["slug"], head: "pr-7" },
    ],
    files: [],
    environments: [],
    branch: { repository: "app", name: "aidlc/fix-slug-abc123", base: "main", head: null, files: [] },
  };
  const gates: GateState[] = [{ executionId: RUN, gateId: "human-gate", stageInstanceId: `${RUN}:build-and-test`, status: "PENDING", answer: null }];
  const calls = { events: [] as { type: string; payload: unknown }[], triggered: [] as string[], statuses: [] as unknown[] };
  const value: WatchDeps = {
    workflowId: "intent",
    engine: {
      startWorkflow: async () => ({ id: RUN, status: "running" }) as WorkflowRun,
      triggerEvent: async (params) => {
        calls.triggered.push(params.eventName);
        return { id: RUN, status: "running" } as WorkflowRun;
      },
      getRun: async () => ({ id: RUN, status: "paused" }) as WorkflowRun,
      cancelWorkflow: async () => ({ id: RUN, status: "cancelled" }) as WorkflowRun,
    },
    execution: {
      get: async () => ({
        executionId: RUN,
        intentId: "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a",
        status: options.status ?? "WAITING",
        workflow: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
        scopeId: "bugfix",
        spaceId: SPACE,
        settings: defaultRuntimeSettings,
      }),
      gates: async () => gates,
      setStatus: async () => undefined,
      appendEvent: async (_id, type, payload) => {
        calls.events.push({ type, payload });
        return {};
      },
      events: async () => [{ type: "workflow-pinned", payload: { engineVersion: ENGINE_VERSION } }],
      questions: async () => [],
      delivery: async () => record,
      waits: async () => waits,
      setWaitStatus: async (input) => {
        calls.statuses.push(input);
        const wait = waits.find((item) => item.waitId === input.waitId);
        if (wait) {
          wait.status = input.status;
          wait.nextCheckAt = input.nextCheckAt;
        }
      },
      dueWaits: async () => waits.filter((wait) => wait.status === "OPEN"),
    },
    memory: { learningCandidates: async () => [] },
    session: { create: async () => "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a" },
    space: {
      ensureDefault: async () => ({ id: SPACE }),
      bindRepository: async (_id, binding) => binding,
      repository: async () =>
        options.host === "github"
          ? { name: "app", url: "https://github.com/acme/app", baseBranch: "main", host: "github" }
          : { name: "app", url: "C:\\repos\\app", baseBranch: "main", host: "local" },
    },
    repositoryAccess: async () => ({
      provider: {
        check: async () => undefined,
        status: async () => {
          if (options.state === "error") throw new Error("GitHub answered 502");
          return options.state ?? "open";
        },
      },
    }),
    merged: async () => options.localMerged ?? false,
  };
  return { deps: value, calls, waits };
}

test("a merged pull request closes its wait and finishes the run through its final gate", async () => {
  const { deps: d, calls, waits } = deps({ host: "github", state: "merged" });
  const result = await checkDelivery(d, RUN, NOW);
  assert.deepEqual(result.waits, [{ waitId: "pr:7", status: "MERGED", url: "https://github.com/acme/app/pull/7" }]);
  assert.equal(result.finished, true);
  assert.equal(waits[0]?.status, "MERGED");
  assert.equal(waits[0]?.nextCheckAt, null);
  assert.deepEqual(calls.triggered, ["gate-answered"]);
  assert.deepEqual(
    calls.events.map((event) => event.type),
    ["pr-merged", "delivery-merged"],
  );
});

test("an open pull request is checked again in a minute; an unreachable host backs off five minutes", async () => {
  const open = deps({ host: "github", state: "open" });
  const result = await checkDelivery(open.deps, RUN, NOW);
  assert.equal(result.finished, false);
  assert.equal(open.waits[0]?.nextCheckAt, "2026-11-22T12:01:00.000Z");
  assert.deepEqual(open.calls.triggered, []);
  const down = deps({ host: "github", state: "error" });
  const failed = await checkDelivery(down.deps, RUN, NOW);
  assert.equal(failed.waits[0]?.error, "GitHub answered 502");
  assert.equal(down.waits[0]?.status, "OPEN");
  assert.equal(down.waits[0]?.nextCheckAt, "2026-11-22T12:05:00.000Z");
});

test("a pull request closed without merging leaves the run waiting for a person", async () => {
  const { deps: d, calls } = deps({ host: "github", state: "closed" });
  const result = await checkDelivery(d, RUN, NOW);
  assert.equal(result.waits[0]?.status, "CLOSED");
  assert.equal(result.finished, false);
  assert.deepEqual(calls.triggered, []);
  assert.deepEqual(
    calls.events.map((event) => event.type),
    ["pr-closed"],
  );
});

test("a local repository's wait closes when the intent branch is merged into the base", async () => {
  const notYet = deps({ host: "local", localMerged: false });
  assert.equal((await checkDelivery(notYet.deps, RUN, NOW)).waits[0]?.status, "OPEN");
  const merged = deps({ host: "local", localMerged: true });
  const result = await checkDelivery(merged.deps, RUN, NOW);
  assert.equal(result.waits[0]?.status, "MERGED");
  assert.equal(result.finished, true);
});

test("the poll checks every run with a due wait, and a finished run is not answered twice", async () => {
  const { deps: d, calls } = deps({ host: "github", state: "merged", status: "SUCCEEDED" });
  const checked = await pollDeliveries(d, NOW);
  assert.deepEqual(
    checked.map((item) => [item.runId, item.finished]),
    [[RUN, false]],
  );
  assert.deepEqual(calls.triggered, []);
});

test("when the run came from a tracker issue, its merge also completes the issue (slice 27)", async () => {
  const { deps: d, calls } = deps({ host: "github", state: "merged" });
  const tracker = { kind: "linear" as const, key: "ENG-12", id: "uuid-1", url: "https://linear.app/acme/issue/ENG-12" };
  d.engine.getRun = async () => ({ id: RUN, status: "paused", input: { tracker } }) as unknown as WorkflowRun;
  const synced: string[] = [];
  d.trackerMerged = async (input) => {
    synced.push(input.tracker.key);
    return "Done";
  };
  const result = await checkDelivery(d, RUN, NOW);
  assert.equal(result.finished, true);
  assert.deepEqual(synced, ["ENG-12"]);
  assert.deepEqual(calls.events.at(-1), { type: "tracker-completed", payload: { key: "ENG-12", state: "Done" } });
  const failing = deps({ host: "github", state: "merged" });
  failing.deps.engine.getRun = d.engine.getRun;
  failing.deps.trackerMerged = async () => {
    throw new Error("Linear answered 500");
  };
  assert.equal((await checkDelivery(failing.deps, RUN, NOW)).finished, true);
  assert.equal(failing.calls.events.at(-1)?.type, "tracker-sync-failed");
});

test("a failed tracker sync retries the delivery comment, or the close once merged, and records the outcome", async () => {
  const tracker = { kind: "linear", key: "ENG-7", id: "i1", url: "https://linear.app/acme/issue/ENG-7" };
  const linked = { type: "tracker-linked", payload: tracker };
  const failed = { type: "tracker-sync-failed", payload: { key: "ENG-7", message: "key refused" } };
  const harness = (events: { type: string; payload?: unknown }[]) => {
    const { deps: value, calls } = deps({ host: "github" });
    const log = [...events];
    value.execution.events = async () => log as never;
    value.execution.appendEvent = async (_id, type, payload) => {
      calls.events.push({ type, payload });
      log.push({ type, payload });
      return {};
    };
    value.engine.getRun = async () => ({ id: RUN, status: "completed", input: { tracker } }) as WorkflowRun;
    const synced: string[] = [];
    value.trackerDelivered = async () => void synced.push("comment");
    value.trackerMerged = async () => {
      synced.push("close");
      return "Done";
    };
    return { value, calls, synced };
  };
  const delivered = harness([linked, failed]);
  assert.equal((await resyncTracker(delivered.value, RUN)).state, "commented");
  assert.deepEqual(delivered.synced, ["comment"]);
  const merged = harness([linked, { type: "delivery-merged" }, failed]);
  const after = await resyncTracker(merged.value, RUN);
  assert.deepEqual([after.state, after.completedAs], ["merged", "Done"]);
  assert.deepEqual(merged.synced, ["close"]);
  await assert.rejects(resyncTracker(harness([linked, { type: "tracker-synced" }]).value, RUN), /already in sync/);
  const again = harness([linked, failed]);
  again.value.trackerDelivered = async () => {
    throw new Error("Linear answered 500");
  };
  await assert.rejects(resyncTracker(again.value, RUN), /Linear answered 500/);
  assert.equal(again.calls.events.at(-1)?.type, "tracker-sync-failed");
});

test("several repositories (slice 42): each pull request is checked on its own repository's branch, and the run finishes when all merge", async () => {
  const { deps: value, waits } = deps({ host: "local" });
  waits.push({ executionId: RUN, waitId: "pr:web:1", kind: "PR", status: "OPEN", nextCheckAt: null });
  const record = await value.execution.delivery(RUN);
  record.pullRequests.push({ id: "web:1", unitIds: ["slug"], head: "aidlc/fix-slug-abc123", host: "local", repository: "web" });
  record.branches = [{ repository: "web", name: "aidlc/fix-slug-abc123", base: "develop", head: null, files: ["src/app.ts"] }];
  value.space.repositories = async () => [
    { name: "app", url: "C:\repos\app", baseBranch: "main", host: "local" as const },
    { name: "web", url: "C:\repos\web", baseBranch: "develop", host: "local" as const },
  ];
  const checked: string[] = [];
  let webMerged = false;
  value.merged = async (input) => {
    checked.push(`${input.remote}:${input.base}`);
    return input.remote.endsWith("web") ? webMerged : true;
  };
  const first = await checkDelivery(value, RUN, NOW);
  assert.deepEqual(checked, ["C:\repos\app:main", "C:\repos\web:develop"], "each repository against its own base");
  assert.deepEqual(first.waits.map((wait) => [wait.waitId, wait.status]), [["pr:7", "MERGED"], ["pr:web:1", "OPEN"]]);
  assert.equal(first.finished, false);
  webMerged = true;
  const second = await checkDelivery(value, RUN, NOW);
  assert.equal(second.waits.find((wait) => wait.waitId === "pr:web:1")?.status, "MERGED");
  assert.equal(second.finished, true);
});
