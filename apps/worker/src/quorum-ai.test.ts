import assert from "node:assert/strict";
import test from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { QUORUM_CONTEXT_CHARS, QuorumError, answerQuorum, quorumPrompt } from "./quorum-ai.js";

// Slice 47: @quorum asks are answered by the space's model from the run's context.

const context = {
  intent: "Add refunds within 30 days",
  about: "Requirements",
  anchored: { title: "Requirements", body: "FR-2: a refund is allowed within 30 days of purchase." },
  artifacts: [{ title: "Stories", body: "As a buyer I can ask for a refund." }],
  transcript: [
    { author: "Ada", body: "Is FR-2 measured from purchase or delivery?" },
    { author: "Bo", body: "@quorum what does FR-2 say?" },
  ],
};

function fakeClient(reply: { stop_reason: string; content: { type: string; text?: string }[] }) {
  const calls: { model: string; system: string; messages: { content: string }[] }[] = [];
  const client = {
    messages: {
      create: async (params: (typeof calls)[number]) => {
        calls.push(params);
        return reply;
      },
    },
  } as unknown as Pick<Anthropic, "messages">;
  return { client, calls };
}

test("an ask sends the intent, the anchored work product and the thread, and returns the answer", async () => {
  const { client, calls } = fakeClient({ stop_reason: "end_turn", content: [{ type: "text", text: " From purchase (FR-2). " }] });
  assert.equal(await answerQuorum(client, "claude-opus-5-5", context), "From purchase (FR-2).");
  const prompt = calls[0]?.messages[0]?.content ?? "";
  assert.match(prompt, /<intent>\nAdd refunds within 30 days/);
  assert.match(prompt, /<work-product title="Requirements">\nFR-2: a refund/);
  assert.match(prompt, /<thread>\nAda: Is FR-2[\s\S]*Bo: @quorum what does FR-2 say\?\n<\/thread>/);
  assert.match(calls[0]?.system ?? "", /cannot approve or reject a gate/);
});

test("context is held to the budget, and the thread is always kept", () => {
  const big = { ...context, artifacts: Array.from({ length: 60 }, (_, index) => ({ title: `A${index}`, body: "x".repeat(10_000) })) };
  const prompt = quorumPrompt(big);
  assert.ok(prompt.length < QUORUM_CONTEXT_CHARS + 5_000);
  assert.match(prompt, /<thread>[\s\S]*@quorum what does FR-2 say/);
});

test("a refusal or an empty answer is a QuorumError", async () => {
  await assert.rejects(answerQuorum(fakeClient({ stop_reason: "refusal", content: [] }).client, "m", context), QuorumError);
  await assert.rejects(answerQuorum(fakeClient({ stop_reason: "end_turn", content: [{ type: "text", text: "  " }] }).client, "m", context), /empty/);
});
