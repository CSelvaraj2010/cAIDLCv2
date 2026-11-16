import assert from "node:assert/strict";
import test from "node:test";
import {
  artifactEventPayloadSchema,
  artifactWriteSchema,
  eventSchema,
  gateAnswerSchema,
  sandboxPolicySchema,
  toolCallPayloadSchema,
} from "./index.js";

test("event schema accepts a tool result", () => {
  const parsed = eventSchema.parse({
    sessionId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
    seq: 1,
    at: "2026-11-11T00:00:00.000Z",
    type: "tool_result",
    payload: { output: "ok" },
  });
  assert.equal(parsed.seq, 1);
});

test("gate answer requires text", () => {
  assert.equal(gateAnswerSchema.safeParse({ text: "" }).success, false);
  assert.equal(gateAnswerSchema.safeParse({ text: "yes" }).success, true);
});

test("tool call names the sandbox and the command", () => {
  const call = toolCallPayloadSchema.parse({
    name: "shell",
    sandboxId: "caidlc-8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
    command: "printf 'stage ok\\n'",
  });
  assert.equal(call.name, "shell");
});

test("artifact write keeps the body out of the event pointer", () => {
  const write = artifactWriteSchema.parse({
    sessionId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
    stage: "shell",
    body: "stage ok\n",
    executionId: "run_1",
    stageInstanceId: "run_1:shell",
  });
  const pointer = artifactEventPayloadSchema.parse({
    artifactId: "11111111-1111-4111-8111-111111111111",
    stage: write.stage,
    version: 1,
  });
  assert.equal("body" in pointer, false);
  assert.equal(write.body, "stage ok\n");
});

test("sandbox policy is three lists", () => {
  const policy = sandboxPolicySchema.parse({
    allowWrite: ["/workspace"],
    denyRead: ["/home/node/.ssh"],
    allowedDomains: [],
  });
  assert.deepEqual(policy.denyRead, ["/home/node/.ssh"]);
});
