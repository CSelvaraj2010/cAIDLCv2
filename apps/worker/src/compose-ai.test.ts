import assert from "node:assert/strict";
import test from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { ComposeError, suggestCompose } from "./compose-ai.js";

const scopes = [
  { id: "bugfix", description: "Fix a specific bug", depth: "Minimal" },
  { id: "feature", description: "Add a feature", depth: "Standard" },
];

function fakeClient(reply: { stop_reason: string; parsed_output: unknown }) {
  const calls: unknown[] = [];
  const client = {
    messages: {
      parse: async (params: unknown) => {
        calls.push(params);
        return reply;
      },
    },
  } as unknown as Pick<Anthropic, "messages">;
  return { client, calls };
}

test("Compose with AI asks the space's model with the listed scopes and returns its suggestion", async () => {
  const { client, calls } = fakeClient({
    stop_reason: "end_turn",
    parsed_output: { scopeId: "bugfix", why: " It fixes one bug. ", text: " Make slugify collapse whitespace. " },
  });
  const result = await suggestCompose(client, "claude-opus-5-5", { text: "slugify is broken", scopes });
  assert.deepEqual(result, { scopeId: "bugfix", why: "It fixes one bug.", text: "Make slugify collapse whitespace." });
  const params = calls[0] as { model: string; messages: { content: string }[]; output_config: { format: unknown } };
  assert.equal(params.model, "claude-opus-5-5");
  assert.match(params.messages[0]?.content ?? "", /- bugfix \(depth Minimal\): Fix a specific bug[\s\S]*slugify is broken/);
  assert.ok(params.output_config.format);
});

test("a refusal, an unreadable reply, or an unlisted scope is a ComposeError", async () => {
  await assert.rejects(
    suggestCompose(fakeClient({ stop_reason: "refusal", parsed_output: null }).client, "m", { text: "x", scopes }),
    (error: unknown) => error instanceof ComposeError && /declined/.test(error.message),
  );
  await assert.rejects(
    suggestCompose(fakeClient({ stop_reason: "end_turn", parsed_output: null }).client, "m", { text: "x", scopes }),
    /could not be read/,
  );
  await assert.rejects(
    suggestCompose(fakeClient({ stop_reason: "end_turn", parsed_output: { scopeId: "enterprise", why: "", text: "" } }).client, "m", { text: "x", scopes }),
    /not listed/,
  );
});
