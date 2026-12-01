import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { defaultTenantSettings, defaultRuntimeSettings, ENGINE_VERSION, RESUMABLE_ENGINE_VERSION, type CliId, type ExecutionHeader, type GateState, type SpaceWorkflow } from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";
import {
  answerLearning,
  bindRepository,
  answerPause,
  cancelRun,
  describeRun,
  OperationError,
  repairRun,
  verifyRepository,
  restartRun,
  describePause,
  startIntent,
  type OperationDeps,
} from "./operations.js";

const RUN = "run-1";
const PLANNED = ["requirements-analysis", "code-generation", "build-and-test"];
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
  /** More recorded events, after the pin and the plan. */
  events?: { type: string; payload: unknown }[];
  /** The run's workflow input. */
  input?: unknown;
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
        return { ...makeRun(options.run ?? "paused"), input: options.input } as WorkflowRun;
      },
      async cancelWorkflow(params) {
        calls.cancelled.push(params.runId);
        return makeRun("cancelled");
      },
    },
    execution: {
      async questions() {
        return [];
      },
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
          : [
              { type: "workflow-pinned", payload: { engineVersion: options.engineVersion ?? ENGINE_VERSION } },
              { type: "stages-planned", payload: { stageIds: PLANNED } },
              ...(options.events ?? []),
            ];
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
  assert.deepEqual(calls.started, [{ sessionId: SESSION, text: "fix the login 500", scopeId: "poc", spaceId: SPACE, skipStages: [], attachments: [] }]);

  calls.started.length = 0;
  const otherSpace = "0a7c3e1d-5b2f-4c8a-9d6e-1f2a3b4c5d6e";
  await startIntent(deps, {
    text: "add slug options",
    scopeId: "feature",
    spaceId: otherSpace,
    depth: "Comprehensive",
    testStrategy: "Standard",
    skipStages: ["ci-pipeline"],
    attachments: [{ name: "notes.md", body: "Keep URLs stable." }],
  });
  assert.deepEqual(calls.started, [
    {
      sessionId: SESSION,
      text: "add slug options",
      scopeId: "feature",
      spaceId: otherSpace,
      depth: "Comprehensive",
      testStrategy: "Standard",
      skipStages: ["ci-pipeline"],
      attachments: [{ name: "notes.md", body: "Keep URLs stable." }],
    },
  ]);
  await assert.rejects(startIntent(deps, { text: "x", depth: "Deep" }), /depth|Invalid/i);
  await assert.rejects(startIntent(deps, { text: "x", attachments: [{ name: "../etc/passwd", body: "" }] }), /attachment names/);
});

const TENANT = "8b9a2a0e-1c1f-4f3b-9b7e-3f0e7a1c2d4e";
const OTHER = "1f0e2d3c-4b5a-4968-8776-655443322110";

test("start runs on its tenant's saved version the catalog holds, and never on another tenant's", async () => {
  const { deps, calls } = fakeDeps();
  const saved = { owner: TENANT, workflowId: "aidlc-v2", version: 2 };
  const held = (pin: { owner: string; version: number }) => pin.owner !== "SYSTEM" && pin.version === 2;
  deps.space.tenantOf = async () => TENANT;
  deps.catalog = {
    getWorkflow: async (pin) => (held(pin) ? ({ ...pin } as never) : undefined),
    latestPin: async () => ({ owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 }),
    editBase: async () => saved,
  };
  await startIntent(deps, { text: "fix it", workflow: saved });
  assert.deepEqual((calls.started[0] as { workflow: unknown }).workflow, saved);
  const message = await refusal(startIntent(deps, { text: "fix it", workflow: { ...saved, version: 9 } }), 400);
  assert.match(message, /saved v9 of aidlc-v2 is not in the catalog/);
  // Another tenant's version, held by the catalog, reads as missing.
  assert.match(await refusal(startIntent(deps, { text: "fix it", workflow: { ...saved, owner: OTHER } }), 404), /not in the catalog/);
  await refusal(startIntent(deps, { text: "fix it", workflow: { owner: "someone", workflowId: "aidlc-v2", version: 1 } }), 400);
  assert.equal(calls.started.length, 1);
});

test("a start that names no version walks the space's choice within its tenant; the baseline adds nothing", async () => {
  const { deps, calls } = fakeDeps();
  const saved = { owner: TENANT, workflowId: "aidlc-v2", version: 2 };
  const asked: string[] = [];
  deps.space.tenantOf = async () => TENANT;
  deps.catalog = {
    getWorkflow: async (pin) => (pin.owner !== "SYSTEM" && pin.version === 2 ? ({ ...pin } as never) : undefined),
    latestPin: async () => ({ owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 }),
    editBase: async (tenantId) => {
      asked.push(tenantId);
      return saved;
    },
  };
  let choice: SpaceWorkflow = { mode: "baseline" };
  deps.space.workflow = async () => choice;
  await startIntent(deps, { text: "fix it" });
  assert.equal((calls.started[0] as { workflow?: unknown }).workflow, undefined);
  choice = { mode: "latest" };
  await startIntent(deps, { text: "fix it" });
  assert.deepEqual((calls.started[1] as { workflow?: unknown }).workflow, saved);
  assert.deepEqual(asked, [TENANT]);
  choice = { mode: "pinned", pin: { ...saved, version: 7 } };
  assert.match(await refusal(startIntent(deps, { text: "fix it" }), 409), /choose another in Space settings/);
  choice = { mode: "pinned", pin: { ...saved, owner: OTHER } };
  assert.match(await refusal(startIntent(deps, { text: "fix it" }), 409), /choose another in Space settings/);
  // A start that names its version keeps it, whatever the space chose.
  await startIntent(deps, { text: "fix it", workflow: saved });
  assert.deepEqual((calls.started[2] as { workflow?: unknown }).workflow, saved);
});

test("the platform refuses a CLI or model it does not offer and picks the space's published toolchain", async () => {
  const { deps, calls } = fakeDeps();
  let platform = { ...defaultTenantSettings, toolchains: [{ id: "java", name: "Java 21", image: "registry.example/stage-java:21", description: "" }] };
  deps.tenantSettings = { forSpace: async () => platform };
  let settings = { cli: "claude" as const, model: "claude-opus-5-5" };
  let picked: string | null = null;
  deps.space.get = async () => ({ settings });
  deps.space.toolchain = async () => picked;
  await startIntent(deps, { text: "fix it" });
  assert.equal((calls.started[0] as { toolchain?: unknown }).toolchain, undefined, "the standard image adds nothing");
  picked = "java";
  await startIntent(deps, { text: "fix it", toolchain: { id: "evil", image: "attacker/image" } } as never);
  assert.deepEqual((calls.started[1] as { toolchain?: unknown }).toolchain, { id: "java", image: "registry.example/stage-java:21" }, "a request cannot name an image");
  picked = "gone";
  await startIntent(deps, { text: "fix it" });
  assert.equal((calls.started[2] as { toolchain?: unknown }).toolchain, undefined, "a withdrawn toolchain falls back to the default");
  platform = { ...platform, agents: { clis: ["codex"], models: [] } };
  assert.match(await refusal(startIntent(deps, { text: "fix it" }), 409), /does not offer the claude CLI/);
  platform = { ...platform, agents: { clis: ["claude"], models: ["claude-sonnet-5-5"] } };
  assert.match(await refusal(startIntent(deps, { text: "fix it" }), 409), /does not offer the model claude-opus-5-5/);
  settings = { cli: "claude", model: "claude-sonnet-5-5" };
  await startIntent(deps, { text: "fix it" });
  assert.equal(calls.started.length, 4);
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
  assert.deepEqual(view.pause, {
    gateId: "approve:requirements-analysis",
    kind: "stage-approval",
    stageId: "requirements-analysis",
    revision: 0,
    maxRevisions: 3,
    options: ["approve", "request-changes", "skip-to"],
    laterStages: ["code-generation", "build-and-test"],
  });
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

test("a structured decision resumes the gate with its text and decision", async () => {
  const { deps, calls } = fakeDeps({ gates: [gate("approve:requirements-analysis")] });
  await answerPause(deps, RUN, { decision: "request-changes", feedback: "Cover unicode input" });
  assert.deepEqual(calls.triggered, [
    {
      eventName: "approve-answered:requirements-analysis",
      data: {
        text: "Changes requested: Cover unicode input",
        decision: { decision: "request-changes", feedback: "Cover unicode input" },
      },
    },
  ]);
});

test("a revision's gate resumes on its own event and reports what it offers", async () => {
  const { deps, calls } = fakeDeps({ gates: [gate("approve:requirements-analysis", "ANSWERED"), gate("approve:requirements-analysis#r1")] });
  const view = await describeRun(deps, RUN);
  assert.equal(view.pause?.revision, 1);
  assert.equal(view.pause?.stageId, "requirements-analysis");
  assert.deepEqual(view.pause?.options, ["approve", "request-changes", "accept-as-is", "skip-to"]);
  assert.deepEqual(view.pause?.laterStages, ["code-generation", "build-and-test"]);
  await answerPause(deps, RUN, { decision: "accept-as-is" });
  assert.equal(calls.triggered[0]?.eventName, "approve-answered:requirements-analysis#r1");
});

test("a decision the gate does not offer, or a skip to an earlier stage, is refused", async () => {
  const third = fakeDeps({ gates: [gate("approve:code-generation#r3")] });
  assert.match(await refusal(answerPause(third.deps, RUN, { decision: "request-changes", feedback: "again" }), 409), /does not offer/);
  const first = fakeDeps({ gates: [gate("approve:code-generation")] });
  assert.match(await refusal(answerPause(first.deps, RUN, { decision: "accept-as-is" }), 409), /does not offer/);
  assert.match(
    await refusal(answerPause(first.deps, RUN, { decision: "skip-to", skipTo: "requirements-analysis" }), 400),
    /not a stage after/,
  );
  await refusal(answerPause(first.deps, RUN, { decision: "request-changes" }), 400);
  await answerPause(first.deps, RUN, { decision: "skip-to", skipTo: "build-and-test" });
  assert.equal(first.calls.triggered.length, 1);
});

test("plan approval offers approve with notes, or starting at a later stage", async () => {
  const { deps } = fakeDeps({ gates: [gate("plan-approval")] });
  const view = await describeRun(deps, RUN);
  assert.deepEqual(view.pause?.options, ["approve", "skip-to"]);
  assert.deepEqual(view.pause?.laterStages, ["code-generation", "build-and-test"]);
  assert.equal(view.pause?.stageId, undefined);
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
  assert.deepEqual(bound, { name: "shop-api", url: repo, baseBranch: "main", host: "local" });
  assert.deepEqual(calls.bound, [{ spaceId: SPACE, name: "shop-api", url: repo, baseBranch: "main", host: "local" }]);
  await refusal(bindRepository(deps, { url: repo, baseBranch: "develop" }, async () => false), 400);
  // A hosted URL needs the worker's host access; without it the bind is refused, not guessed.
  await refusal(bindRepository(deps, { url: "https://github.com/acme/shop-api.git" }, async () => true), 503);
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
  const learning = fakeDeps({ gates: [gate("learning:requirements-analysis")], engineVersion: RESUMABLE_ENGINE_VERSION - 1 });
  await refusal(
    answerLearning(learning.deps, RUN, "requirements-analysis", {
      selections: [{ candidateId: "c0123456789ab", choice: "no" }],
    }),
    409,
  );
  await cancelRun(old.deps, RUN);
  assert.deepEqual(old.calls.status, ["CANCELLED"]);
});

const earlierInput = {
  sessionId: SESSION,
  text: "Fix slugify",
  scopeId: "bugfix",
  spaceId: SPACE,
  skipStages: ["reverse-engineering"],
  attachments: [],
  startedBy: "owner-1",
};
const reached = [
  { type: "stage-started", payload: { stageId: "requirements-analysis" } },
  { type: "stage-started", payload: { stageId: "code-generation" } },
];

test("restart starts a new run of the same intent from a reached stage, and cancels a waiting run first (ADR 0008)", async () => {
  const { deps, calls } = fakeDeps({ input: earlierInput, events: reached });
  const started = await restartRun(deps, RUN, {
    fromStage: "code-generation",
    guidance: "  Keep the public API unchanged.  ",
    skipStages: ["requirements-analysis", "build-and-test"],
    startedBy: "member-2",
  });
  assert.equal(started.restartOf, RUN);
  assert.deepEqual(calls.status, ["CANCELLED"]);
  const input = calls.started[0] as Record<string, unknown>;
  assert.equal(input.sessionId, SESSION);
  assert.equal(input.text, "Fix slugify");
  assert.equal(input.startedBy, "member-2");
  // A stage before the restart point is carried, so reshape cannot turn it off; the earlier run's skips stay.
  assert.deepEqual(input.skipStages, ["reverse-engineering", "build-and-test"]);
  assert.deepEqual(input.restart, { of: RUN, fromStage: "code-generation", guidance: "Keep the public API unchanged.", revisedAnswers: [] });
  const restarted = calls.events.find((event) => event.type === "run-restarted");
  assert.deepEqual(restarted?.payload, { as: RUN, fromStage: "code-generation", by: "member-2" });
});

test("restart refuses a run mid-stage, a stage it never reached, a missing guidance, and a second restart", async () => {
  const running = fakeDeps({ input: earlierInput, events: reached, execution: "RUNNING" });
  assert.match(await refusal(restartRun(running.deps, RUN, { fromStage: "code-generation", guidance: "x" }), 409), /middle of a stage/);
  const unreached = fakeDeps({ input: earlierInput, events: reached });
  assert.match(await refusal(restartRun(unreached.deps, RUN, { fromStage: "build-and-test", guidance: "x" }), 400), /never reached/);
  assert.equal(unreached.calls.started.length, 0);
  const silent = fakeDeps({ input: earlierInput, events: reached });
  await refusal(restartRun(silent.deps, RUN, { fromStage: "code-generation", guidance: "   " }), 400);
  const twice = fakeDeps({ input: earlierInput, events: [...reached, { type: "run-restarted", payload: { as: "run-2" } }] });
  assert.match(await refusal(restartRun(twice.deps, RUN, { fromStage: "code-generation", guidance: "x" }), 409), /already restarted/);
  const own = fakeDeps({ input: earlierInput, events: reached });
  await refusal(restartRun(own.deps, RUN, { fromStage: "code-generation", guidance: "x", skipStages: ["code-generation"] }), 400);
});

test("a completed run restarts without a cancel, and a revised answer travels with the restart", async () => {
  const { deps, calls } = fakeDeps({ input: earlierInput, events: reached, execution: "SUCCEEDED", run: "completed" });
  await restartRun(deps, RUN, {
    fromStage: "requirements-analysis",
    guidance: "Use the new answer.",
    revisedAnswers: [{ stageId: "requirements-analysis", text: "Which locale?", answer: "en-GB" }],
  });
  assert.deepEqual(calls.status, []);
  assert.deepEqual(calls.cancelled, []);
  const input = calls.started[0] as { restart: { revisedAnswers: unknown[] }; startedBy: string };
  assert.equal(input.startedBy, "owner-1");
  assert.deepEqual(input.restart.revisedAnswers, [{ stageId: "requirements-analysis", text: "Which locale?", answer: "en-GB" }]);
});

test("a GitHub repository binds after the host confirms the token reaches its base branch (slice 24)", async () => {
  const { deps, calls } = fakeDeps();
  const checked: string[] = [];
  deps.repositoryAccess = async (_spaceId, binding) => ({
    provider: {
      async check(base: string) {
        checked.push(`${binding.url}@${base}`);
        if (base === "missing") throw new Error("Could not read acme/shop-api@missing: GitHub found no such repository or branch for this token");
      },
    },
  });
  const bound = await bindRepository(deps, { url: "https://github.com/acme/shop-api.git", baseBranch: "main" });
  assert.deepEqual(bound, { name: "shop-api", url: "https://github.com/acme/shop-api.git", baseBranch: "main", host: "github" });
  assert.deepEqual(checked, ["https://github.com/acme/shop-api.git@main"]);
  assert.match(await refusal(bindRepository(deps, { url: "https://github.com/acme/shop-api", baseBranch: "missing" }), 400), /no such repository/);
  await refusal(bindRepository(deps, { url: "https://tok@github.com/acme/shop-api", baseBranch: "main" }), 400);
  assert.equal(calls.bound.length, 1);
});

test("an Azure DevOps clone URL binds as azure-devops, without the organization user name (slice 25)", async () => {
  const { deps, calls } = fakeDeps();
  const seen: { url: string; host: string; base: string }[] = [];
  deps.repositoryAccess = async (_spaceId, binding) => ({
    provider: {
      async check(base: string) {
        seen.push({ url: binding.url, host: binding.host, base });
      },
    },
  });
  const bound = await bindRepository(deps, { url: "https://acme@dev.azure.com/acme/Shop%20App/_git/orders-api", baseBranch: "main" });
  assert.deepEqual(bound, {
    name: "orders-api",
    url: "https://dev.azure.com/acme/Shop%20App/_git/orders-api",
    baseBranch: "main",
    host: "azure-devops",
  });
  assert.deepEqual(seen, [{ url: "https://dev.azure.com/acme/Shop%20App/_git/orders-api", host: "azure-devops", base: "main" }]);
  await refusal(bindRepository(deps, { url: "https://acme:pat@dev.azure.com/acme/shop/_git/api", baseBranch: "main" }), 400);
  assert.equal(calls.bound.length, 1);
});

test("lane gates: a halt lists why each lane failed, offers retry, skip, abort, and an answer names who gave it", async () => {
  const { deps, calls } = fakeDeps({
    gates: [{ ...gate("lanes:halt@1"), stageInstanceId: `${RUN}:code-generation` }],
    events: [
      { type: "lane-failed", payload: { laneId: "api", reason: "code-generation failed in lane api: tests red" } },
      { type: "lane-failed", payload: { laneId: "ui", reason: "Integration failed: conflict" } },
    ],
  });
  const pause = await describePause(deps, RUN, await deps.execution.gates(RUN));
  assert.equal(pause?.kind, "lane-halt");
  assert.deepEqual(pause?.options, ["retry", "skip", "abort"]);
  assert.equal(pause?.stageId, undefined);
  assert.equal(pause?.error, "api: code-generation failed in lane api: tests red\nui: Integration failed: conflict");
  await refusal(answerPause(deps, RUN, { decision: "approve" }), 409);
  await answerPause(deps, RUN, { decision: "skip", by: { id: "user_1", name: "Ada" } });
  assert.deepEqual(calls.triggered.at(-1), {
    eventName: "lanes-answered:halt@1",
    data: { text: "Skip the failed stage.", decision: { decision: "skip" }, by: { id: "user_1", name: "Ada" } },
  });
  const skeleton = fakeDeps({ gates: [gate("lanes:skeleton")] });
  assert.deepEqual((await describePause(skeleton.deps, RUN, await skeleton.deps.execution.gates(RUN)))?.options, ["autonomous", "gated", "request-changes", "abort"]);
});

test("Repair execution marks a lane whose run is lost as failed and wakes a parent parked on its lane poll", async () => {
  const { deps, calls } = fakeDeps({ run: "paused" });
  const lanes = [
    { laneId: "api", status: "RUNNING", runId: "run_lane_api" },
    { laneId: "ui", status: "RUNNING", runId: "run_lane_gone" },
    { laneId: "db", status: "MERGED", runId: "run_lane_db" },
  ];
  const set: string[] = [];
  deps.execution.lanes = async () => lanes;
  deps.execution.setLane = async (_id, laneId, update) => void set.push(`${laneId}=${update.status}`);
  deps.lanes = { cancel: async () => undefined, status: async (id) => (id === "run_lane_gone" ? undefined : { status: "running" }) };
  deps.engine.getRun = async () => ({ ...makeRun("paused"), currentStepId: "lanes:wait#4" }) as WorkflowRun;
  assert.deepEqual(await repairRun(deps, RUN), { lost: ["ui"], nudged: true });
  assert.deepEqual(set, ["ui=FAILED"]);
  assert.deepEqual(calls.triggered.at(-1), { eventName: "__poll_lanes:wait#4" });
  assert.equal(calls.events.at(-1)?.type, "execution-repaired");
});

test("Verify checks the current binding again without changing it, and records when it passed (slice 35)", async () => {
  const { deps } = fakeDeps();
  await refusal(verifyRepository(deps, SPACE, async () => true), 404);
  const local = { name: "app", url: "C:\repos\app", baseBranch: "main", host: "local" as const };
  deps.space.repository = async () => local;
  let marked = 0;
  deps.space.markRepositoryVerified = async () => {
    marked += 1;
    return "2026-11-24T12:00:00.000Z";
  };
  assert.deepEqual(await verifyRepository(deps, SPACE, async () => true), { binding: local, verifiedAt: "2026-11-24T12:00:00.000Z" });
  assert.match(await refusal(verifyRepository(deps, SPACE, async () => false), 400), /has no branch main/);
  const hosted = { name: "app", url: "https://github.com/acme/app", baseBranch: "main", host: "github" as const };
  deps.space.repository = async () => hosted;
  deps.repositoryAccess = async () => ({ auth: null, provider: { check: async () => { throw new Error("The GitHub token was refused"); } } as never });
  assert.match(await refusal(verifyRepository(deps, SPACE), 400), /token was refused/);
  assert.equal(marked, 1, "only a passing check is recorded");
});

test("delete intent (slice 38) refuses a run in progress, cancels a waiting one first, then purges the whole intent", async () => {
  const { deleteIntent, deleteSpace } = await import("./deletion.js");
  const purged: string[] = [];
  const withDeletion = (status: ExecutionHeader["status"]) => {
    const fake = fakeDeps({ execution: status, run: status === "WAITING" ? "paused" : "completed" });
    const runs = [
      { id: RUN, status },
      { id: "run-earlier", status: "CANCELLED" as const },
    ];
    return {
      ...fake,
      deps: {
        ...fake.deps,
        deletion: {
          runsOfIntent: async () => runs,
          runsOfSpace: async () => runs,
          purgeIntent: async (intentId: string) => {
            purged.push(intentId);
            return { runs: runs.length };
          },
          purgeSpace: async (spaceId: string) => {
            purged.push(spaceId);
            return { intents: 1, runs: runs.length };
          },
        },
      },
    };
  };

  const running = withDeletion("RUNNING");
  assert.match(await refusal(deleteIntent(running.deps, RUN), 409), /in progress/);
  assert.deepEqual(purged, []);

  const waiting = withDeletion("WAITING");
  assert.deepEqual(await deleteIntent(waiting.deps, RUN), { intentId: SESSION, runs: 2 });
  assert.deepEqual(waiting.calls.cancelled, [RUN], "the waiting run is cancelled before its rows go");
  assert.deepEqual(purged, [SESSION]);

  const finished = withDeletion("SUCCEEDED");
  await deleteIntent(finished.deps, RUN);
  assert.deepEqual(finished.calls.cancelled, []);

  // The fakes' default space is SPACE: it stays. Another space is purged.
  assert.match(await refusal(deleteSpace(finished.deps, SPACE), 409), /default space/);
  const other = "0d8f5a2e-3b1c-4d7e-9f6a-1c2b3d4e5f60";
  assert.deepEqual(await deleteSpace(finished.deps, other), { intents: 1, runs: 2 });
  assert.match(await refusal(deleteSpace(running.deps, other), 409), /in progress/);
  assert.match(await refusal(deleteIntent(fakeDeps().deps, RUN), 503), /cannot delete/);
});

test("a CLI chosen in Compose (slice 39) runs with the space's model for it, else the tenant's default, else the built-in one", async () => {
  const { deps, calls } = fakeDeps();
  let platform = { ...defaultTenantSettings, agents: { clis: ["claude", "codex", "opencode"] as CliId[], models: [] as string[], defaultModels: { codex: "gpt-5.5-mini" } } };
  deps.tenantSettings = { forSpace: async () => platform };
  deps.space.get = async () => ({ settings: { cli: "claude" as const, model: "claude-opus-5-5", models: { opencode: "claude-sonnet-5-5" } } });
  const agentOf = (index: number) => (calls.started[index] as { agent?: unknown }).agent;

  await startIntent(deps, { text: "fix it" });
  assert.equal(agentOf(0), undefined, "no choice: the space's recommended CLI, as before");
  await startIntent(deps, { text: "fix it", cli: "opencode" });
  assert.deepEqual(agentOf(1), { cli: "opencode", model: "claude-sonnet-5-5" }, "the space's override for the CLI");
  await startIntent(deps, { text: "fix it", cli: "codex" });
  assert.deepEqual(agentOf(2), { cli: "codex", model: "gpt-5.5-mini" }, "the tenant's default for the CLI");
  await startIntent(deps, { text: "fix it", cli: "claude" });
  assert.deepEqual(agentOf(3), { cli: "claude", model: "claude-opus-5-5" }, "no override and no tenant default: the built-in model");

  await refusal(startIntent(deps, { text: "fix it", cli: "vim" }), 400);
  platform = { ...platform, agents: { ...platform.agents, clis: ["claude"] } };
  assert.match(await refusal(startIntent(deps, { text: "fix it", cli: "codex" }), 409), /does not offer the codex CLI.*another CLI for this intent/);
});

test("an intent's repository choices (slice 41): a base branch the repository holds, and repository directories", async () => {
  const { deps, calls } = fakeDeps();
  deps.space.repository = async () => ({ name: "slugs", url: "C:/repos/slugs.git", baseBranch: "main", host: "local" as const });
  const branches = new Set(["main", "release"]);
  const hasBranch = async (_url: string, branch: string) => branches.has(branch);
  const repositoriesOf = (index: number) => (calls.started[index] as { repositories?: unknown }).repositories;

  await startIntent(deps, { text: "fix it", repositories: [{ name: "slugs", baseBranch: "release", directories: ["services/api/", "libs/core"] }] }, hasBranch);
  assert.deepEqual(repositoriesOf(0), [{ name: "slugs", baseBranch: "release", directories: ["services/api", "libs/core"] }]);
  await startIntent(deps, { text: "fix it", repositories: [{ name: "slugs", directories: [] }] }, hasBranch);
  assert.equal(repositoriesOf(1), undefined, "no change from the binding records nothing");

  assert.match(await refusal(startIntent(deps, { text: "x", repositories: [{ name: "slugs", baseBranch: "gone" }] }, hasBranch), 400), /has no branch gone/);
  assert.match(await refusal(startIntent(deps, { text: "x", repositories: [{ name: "other" }] }, hasBranch), 400), /no repository named other/);
  await refusal(startIntent(deps, { text: "x", repositories: [{ name: "slugs", directories: ["../etc"] }] }, hasBranch), 400);
  assert.equal(calls.started.length, 2);
});

test("several repositories (slice 42): choices name any bound repository; verify and remove take a name; branches are listed per repository", async () => {
  const { verifyRepository, removeRepository, repositoryBranches } = await import("./operations.js");
  const { deps, calls } = fakeDeps();
  const bound = [
    { name: "api", url: "C:/repos/api.git", baseBranch: "main", host: "local" as const },
    { name: "web", url: "C:/repos/web.git", baseBranch: "develop", host: "local" as const },
  ];
  deps.space.repository = async () => bound[0];
  deps.space.repositories = async () => [...bound];
  deps.space.removeRepository = async (_spaceId, name) => {
    const at = bound.findIndex((item) => item.name === name);
    if (at < 0) return false;
    bound.splice(at, 1);
    return true;
  };
  const verifiedNames: (string | undefined)[] = [];
  deps.space.markRepositoryVerified = async (_spaceId, name) => {
    verifiedNames.push(name);
    return "2026-12-01T00:00:00.000Z";
  };
  const hasBranch = async (url: string, branch: string) => (url.includes("web") ? ["develop", "release"] : ["main"]).includes(branch);

  await startIntent(deps, { text: "both", repositories: [{ name: "web", baseBranch: "release", directories: ["app"] }] }, hasBranch);
  assert.deepEqual((calls.started[0] as { repositories?: unknown }).repositories, [{ name: "web", baseBranch: "release", directories: ["app"] }]);
  assert.match(await refusal(startIntent(deps, { text: "x", repositories: [{ name: "api", baseBranch: "release" }] }, hasBranch), 400), /has no branch release/);

  assert.equal((await verifyRepository(deps, SPACE, hasBranch, "web")).binding.name, "web");
  assert.equal((await verifyRepository(deps, SPACE, hasBranch)).binding.name, "api", "no name: the first");
  assert.deepEqual(verifiedNames, ["web", "api"]);
  await refusal(verifyRepository(deps, SPACE, hasBranch, "nope"), 404);

  const listed = await repositoryBranches(deps, SPACE, async (url) => {
    if (url.includes("web")) throw new Error("unreachable");
    return ["main", "feature/x"];
  });
  assert.deepEqual(listed.repositories, [
    { repository: "api", baseBranch: "main", branches: ["main", "feature/x"] },
    { repository: "web", baseBranch: "develop", branches: [], error: "unreachable" },
  ]);

  assert.deepEqual(await removeRepository(deps, SPACE, "web"), { removed: "web" });
  await refusal(removeRepository(deps, SPACE, "web"), 404);
  assert.deepEqual(bound.map((item) => item.name), ["api"]);
});
