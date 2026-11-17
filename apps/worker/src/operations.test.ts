import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { defaultRuntimeSettings, ENGINE_VERSION, type ExecutionHeader, type GateState } from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";
import {
  answerLearning,
  bindRepository,
  answerPause,
  cancelRun,
  describeRun,
  OperationError,
  startIntent,
  type OperationDeps,
} from "./operations.js";

const RUN = "run-1";
const SPACE = "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11";
const SESSION = "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a";

function makeRun(status: WorkflowRun["status"]): WorkflowRun {
  return { id: RUN, status } as WorkflowRun;
}

function fakeDeps(options: {
  run?: WorkflowRun["status"] | "missing";
  execution?: ExecutionHeader["status"] | "missing";
  gates?: GateState[];
  /** null: a run pinned before engine versions were recorded. */
  engineVersion?: number | null;
} = {}) {
  const calls = {
    started: [] as unknown[],
    triggered: [] as { eventName: string; data?: Record<string, unknown> }[],
    cancelled: [] as string[],
    status: [] as string[],
    events: [] as { type: string; payload: unknown }[],
    bound: [] as { spaceId: string; name: string; url: string; baseBranch: string }[],
  };
  let executionStatus: ExecutionHeader["status"] | "missing" = options.execution ?? "WAITING";
  const deps: OperationDeps = {
    workflowId: "intent",
    engine: {
      async startWorkflow(params) {
        calls.started.push(params.input);
        return makeRun("running");
      },
      async triggerEvent(params) {
        calls.triggered.push({ eventName: params.eventName, ...(params.data ? { data: params.data } : {}) });
        return makeRun("running");
      },
      async getRun() {
        if (options.run === "missing") {
          const error = new Error("Workflow run not found");
          error.name = "WorkflowRunNotFoundError";
          throw error;
        }
        return makeRun(options.run ?? "paused");
      },
      async cancelWorkflow(params) {
        calls.cancelled.push(params.runId);
        return makeRun("cancelled");
      },
    },
    execution: {
      async get() {
        if (executionStatus === "missing") return undefined;
        return {
          executionId: RUN,
          intentId: SESSION,
          status: executionStatus,
          workflow: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
          scopeId: "bugfix",
          spaceId: SPACE,
          settings: defaultRuntimeSettings,
        };
      },
      async gates() {
        return options.gates ?? [];
      },
      async setStatus(_id, status) {
        calls.status.push(status);
        executionStatus = status;
      },
      async appendEvent(_id, type, payload) {
        calls.events.push({ type, payload });
        return {};
      },
      async events() {
        return options.engineVersion === null
          ? [{ type: "workflow-pinned", payload: { owner: "SYSTEM" } }]
          : [{ type: "workflow-pinned", payload: { engineVersion: options.engineVersion ?? ENGINE_VERSION } }];
      },
    },
    memory: {
      async learningCandidates() {
        return [{ candidateId: "c0123456789ab", heading: "Testing", text: "Run the unit tests first." }];
      },
    },
    session: { create: async () => SESSION },
    space: {
      ensureDefault: async () => ({ id: SPACE }),
      bindRepository: async (spaceId, binding) => {
        calls.bound.push({ spaceId, ...binding });
        return binding;
      },
      repository: async () => undefined,
    },
  };
  return { deps, calls };
}

function gate(gateId: string, status: GateState["status"] = "PENDING"): GateState {
  return { executionId: RUN, gateId, stageInstanceId: `${RUN}:requirements-analysis`, status, answer: null };
}

async function refusal(promise: Promise<unknown>, status: number): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof OperationError, `expected an OperationError, got ${String(error)}`);
    assert.equal(error.status, status);
    return error.message;
  }
  assert.fail(`expected a ${status} refusal`);
}

test("start opens a session in the default space and starts the intent workflow", async () => {
  const { deps, calls } = fakeDeps();
  const started = await startIntent(deps, { text: "fix the login 500", scopeId: "poc" });
  assert.deepEqual(started, { sessionId: SESSION, runId: RUN });
  assert.deepEqual(calls.started, [{ sessionId: SESSION, text: "fix the login 500", scopeId: "poc", spaceId: SPACE }]);
});

test("start defaults the scope to bugfix and refuses empty text", async () => {
  const { deps, calls } = fakeDeps();
  await startIntent(deps, { text: "fix it" });
  assert.equal((calls.started[0] as { scopeId: string }).scopeId, "bugfix");
  await refusal(startIntent(deps, { text: "   " }), 400);
  await refusal(startIntent(deps, { text: "x", scopeId: 7 }), 400);
});

test("describe reports the open pause and leaves learning out when none is open", async () => {
  const { deps } = fakeDeps({ gates: [gate("approve:requirements-analysis")] });
  const view = await describeRun(deps, RUN);
  assert.equal(view.status, "paused");
  assert.deepEqual(view.pause, { gateId: "approve:requirements-analysis", kind: "stage-approval" });
  assert.equal(view.learning, undefined);
});

test("describe reports an open learning question with its candidates", async () => {
  const { deps } = fakeDeps({ gates: [gate("learning:requirements-analysis")] });
  const view = await describeRun(deps, RUN);
  assert.equal(view.pause, undefined);
  assert.equal(view.learning?.stageId, "requirements-analysis");
  assert.deepEqual(view.learning?.choices, ["project", "team", "no"]);
  assert.equal(view.learning?.questions.length, 1);
});

test("describe of an unknown run is a 404", async () => {
  const { deps } = fakeDeps({ run: "missing" });
  await refusal(describeRun(deps, RUN), 404);
});

test("answer resumes the open pause with its own event", async () => {
  const { deps, calls } = fakeDeps({ gates: [gate("plan-approval", "ANSWERED"), gate("summary:code-generation")] });
  await answerPause(deps, RUN, "looks right");
  assert.deepEqual(calls.triggered, [{ eventName: "summary-answered:code-generation", data: { text: "looks right" } }]);
});

test("answer is refused while a learning question is open, when nothing is open, and on a finished run", async () => {
  const learning = fakeDeps({ gates: [gate("learning:requirements-analysis")] });
  assert.match(await refusal(answerPause(learning.deps, RUN, "yes"), 409), /Learning question/);
  const none = fakeDeps({ gates: [] });
  assert.match(await refusal(answerPause(none.deps, RUN, "yes"), 409), /No pause is open/);
  const done = fakeDeps({ execution: "SUCCEEDED", gates: [gate("human-gate")] });
  assert.match(await refusal(answerPause(done.deps, RUN, "yes"), 409), /SUCCEEDED/);
  await refusal(answerPause(none.deps, RUN, ""), 400);
});

test("learn sends the selections to that stage's learning event", async () => {
  const { deps, calls } = fakeDeps({ gates: [gate("learning:requirements-analysis")] });
  const selections = { selections: [{ candidateId: "c0123456789ab", choice: "project" }] };
  await answerLearning(deps, RUN, "requirements-analysis", selections);
  assert.deepEqual(calls.triggered, [{ eventName: "learning-answered:requirements-analysis", data: selections }]);
});

test("learn is refused when that stage's question is not open or the selections are invalid", async () => {
  const closed = fakeDeps({ gates: [] });
  await refusal(answerLearning(closed.deps, RUN, "requirements-analysis", { selections: [] }), 409);
  const open = fakeDeps({ gates: [gate("learning:requirements-analysis")] });
  await refusal(answerLearning(open.deps, RUN, "requirements-analysis", { selections: [] }), 400);
  await refusal(answerLearning(open.deps, RUN, "", {}), 400);
});

test("cancel stops a waiting run, marks it CANCELLED, and records the event", async () => {
  const { deps, calls } = fakeDeps({ execution: "WAITING", run: "paused" });
  await cancelRun(deps, RUN);
  assert.deepEqual(calls.cancelled, [RUN]);
  assert.deepEqual(calls.status, ["CANCELLED"]);
  assert.deepEqual(calls.events, [{ type: "run-cancelled", payload: { from: "WAITING" } }]);
});

test("cancel of a failed run does not cancel an engine run that already ended", async () => {
  const { deps, calls } = fakeDeps({ execution: "FAILED", run: "completed" });
  await cancelRun(deps, RUN);
  assert.deepEqual(calls.cancelled, []);
  assert.deepEqual(calls.status, ["CANCELLED"]);
});

test("cancel refuses a running or succeeded run and is a no-op on a cancelled one", async () => {
  const running = fakeDeps({ execution: "RUNNING", run: "running" });
  assert.match(await refusal(cancelRun(running.deps, RUN), 409), /waiting or failed/);
  assert.deepEqual(running.calls.cancelled, []);
  const succeeded = fakeDeps({ execution: "SUCCEEDED", run: "completed" });
  await refusal(cancelRun(succeeded.deps, RUN), 409);
  const cancelled = fakeDeps({ execution: "CANCELLED", run: "cancelled" });
  await cancelRun(cancelled.deps, RUN);
  assert.deepEqual(cancelled.calls.status, []);
});

test("binding a repository validates the path and base branch and names it from the folder", async () => {
  const { deps, calls } = fakeDeps();
  const repo = path.resolve("/work/shop-api");
  const bound = await bindRepository(deps, { url: repo }, async (_url, branch) => branch === "main");
  assert.deepEqual(bound, { name: "shop-api", url: repo, baseBranch: "main" });
  assert.deepEqual(calls.bound, [{ spaceId: SPACE, name: "shop-api", url: repo, baseBranch: "main" }]);
  await refusal(bindRepository(deps, { url: repo, baseBranch: "develop" }, async () => false), 400);
  await refusal(bindRepository(deps, { url: "https://github.com/acme/shop-api.git" }, async () => true), 400);
  await refusal(
    bindRepository(deps, { url: repo }, async () => {
      throw new Error("not a repo");
    }),
    400,
  );
});

test("a run that started under an older engine is not resumed, but can still be cancelled", async () => {
  const old = fakeDeps({ gates: [gate("approve:code-generation")], engineVersion: null });
  assert.match(await refusal(answerPause(old.deps, RUN, "yes"), 409), /engine version 1/);
  assert.deepEqual(old.calls.triggered, []);
  const learning = fakeDeps({ gates: [gate("learning:requirements-analysis")], engineVersion: ENGINE_VERSION - 1 });
  await refusal(
    answerLearning(learning.deps, RUN, "requirements-analysis", {
      selections: [{ candidateId: "c0123456789ab", choice: "no" }],
    }),
    409,
  );
  await cancelRun(old.deps, RUN);
  assert.deepEqual(old.calls.status, ["CANCELLED"]);
});
