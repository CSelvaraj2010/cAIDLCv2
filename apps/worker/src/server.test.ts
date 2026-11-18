import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { defaultRuntimeSettings, ENGINE_VERSION, type GateState } from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";
import { ControlClient } from "./client.js";
import type { OperationDeps } from "./operations.js";
import { createControlServer } from "./server.js";

const TOKEN = "t".repeat(40);
const SPACE = "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11";
const SESSION = "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a";

const triggered: string[] = [];
let gates: GateState[] = [];

const deps: OperationDeps = {
  workflowId: "intent",
  engine: {
    startWorkflow: async () => ({ id: "run-1", status: "running" }) as WorkflowRun,
    triggerEvent: async (params) => {
      triggered.push(params.eventName);
      return { id: params.runId, status: "running" } as WorkflowRun;
    },
    getRun: async ({ runId }) => {
      if (runId !== "run-1") {
        const error = new Error("Workflow run not found");
        error.name = "WorkflowRunNotFoundError";
        throw error;
      }
      return { id: runId, status: "paused" } as WorkflowRun;
    },
    cancelWorkflow: async ({ runId }) => ({ id: runId, status: "cancelled" }) as WorkflowRun,
  },
  execution: {
    questions: async () => [
      {
        executionId: "run-1",
        stageInstanceId: "run-1:requirements-analysis",
        revision: 0,
        round: 1,
        questionId: "Q1",
        text: "Transliterate or strip accents?",
        choices: ["Transliterate", "Strip"],
        recommended: "Transliterate",
        why: null,
        answer: null,
      },
    ],
    get: async () => ({
      executionId: "run-1",
      intentId: SESSION,
      status: "WAITING",
      workflow: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
      scopeId: "bugfix",
      spaceId: SPACE,
      settings: defaultRuntimeSettings,
    }),
    gates: async () => gates,
    setStatus: async () => undefined,
    appendEvent: async () => ({}),
    events: async () => [{ type: "workflow-pinned", payload: { engineVersion: ENGINE_VERSION } }],
  },
  memory: { learningCandidates: async () => [] },
  session: { create: async () => SESSION },
  space: {
    ensureDefault: async () => ({ id: SPACE }),
    bindRepository: async (_spaceId, binding) => binding,
    repository: async () => undefined,
  },
};

const server = createControlServer({ deps, token: TOKEN });
let base = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("health needs no token", async () => {
  const response = await fetch(`${base}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("every other route needs the bearer token", async () => {
  const missing = await fetch(`${base}/intents/run-1`);
  assert.equal(missing.status, 401);
  const wrong = await fetch(`${base}/intents/run-1`, { headers: { authorization: `Bearer ${"x".repeat(40)}` } });
  assert.equal(wrong.status, 401);
});

test("a token shorter than 32 characters is refused at construction", () => {
  assert.throws(() => createControlServer({ deps, token: "short" }), /at least 32/);
});

test("the client starts, describes, answers, and cancels through the API", async () => {
  const client = new ControlClient(base, TOKEN);
  assert.deepEqual(await client.start("fix the login 500"), { sessionId: SESSION, runId: "run-1" });

  gates = [{ executionId: "run-1", gateId: "human-gate", stageInstanceId: "run-1:end", status: "PENDING", answer: null }];
  const view = await client.describe("run-1");
  assert.equal(view.status, "paused");
  assert.equal(view.pause?.gateId, "human-gate");
  assert.equal(view.pause?.kind, "human-gate");
  assert.deepEqual(view.pause?.options, ["approve"]);

  await client.answer("run-1", "ship it");
  assert.deepEqual(triggered, ["gate-answered"]);

  await client.cancel("run-1");
});

test("a question gate is described with its questions and answered over HTTP in a question mode", async () => {
  const client = new ControlClient(base, TOKEN);
  triggered.length = 0;
  gates = [
    {
      executionId: "run-1",
      gateId: "question:requirements-analysis@1",
      stageInstanceId: "run-1:requirements-analysis",
      status: "PENDING",
      answer: null,
    },
  ];
  const view = await client.describe("run-1");
  assert.equal(view.pause?.kind, "question");
  assert.equal(view.pause?.stageId, "requirements-analysis");
  assert.equal((view.pause as { round?: number }).round, 1);
  assert.deepEqual(
    (view.pause as { questions?: { questionId: string }[] }).questions?.map((question) => question.questionId),
    ["Q1"],
  );
  const raw = await fetch(`${base}/intents/run-1/answer`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ questions: { mode: "guide", answers: [{ questionId: "Q1", answer: "Transliterate" }] } }),
  });
  assert.equal(raw.status, 202);
  assert.deepEqual(triggered, ["question-answered:requirements-analysis@1"]);
  const empty = await fetch(`${base}/intents/run-1/answer`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ questions: { mode: "chat" } }),
  });
  assert.equal(empty.status, 400);
  gates = [];
});

test("operation refusals carry their status and message", async () => {
  const client = new ControlClient(base, TOKEN);
  gates = [];
  await assert.rejects(client.answer("run-1", "yes"), /No pause is open/);
  await assert.rejects(client.describe("run-9"), /was not found/);
  const raw = await fetch(`${base}/intents/run-1/answer`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ text: "yes" }),
  });
  assert.equal(raw.status, 409);
});

test("bodies must be JSON objects, and unknown routes are 404", async () => {
  const headers = { authorization: `Bearer ${TOKEN}` };
  const notJsonType = await fetch(`${base}/intents`, { method: "POST", headers, body: "text=hi" });
  assert.equal(notJsonType.status, 415);
  const notJson = await fetch(`${base}/intents`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: "{nope",
  });
  assert.equal(notJson.status, 400);
  const array = await fetch(`${base}/intents`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: "[]",
  });
  assert.equal(array.status, 400);
  const unknown = await fetch(`${base}/elsewhere`, { headers });
  assert.equal(unknown.status, 404);
  const badId = await fetch(`${base}/intents/..%2F..`, { headers });
  assert.equal(badId.status, 404);
});
