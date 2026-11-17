import assert from "node:assert/strict";
import { test } from "node:test";
import { cliEgress, cliProvider, parseStageStream, stageCliFiles, stageCommand } from "./stage-cli.js";

const lines = (...events: unknown[]) => events.map((event) => JSON.stringify(event)).join("\n");

test("no config file or command holds a credential, and each names the MCP token by env", () => {
  for (const cli of ["claude", "codex", "opencode"] as const) {
    const files = stageCliFiles(cli, "http://172.18.0.4:41234/");
    assert.equal(files.length, 1);
    const body = files[0]?.body ?? "";
    assert.match(body, /http:\/\/172\.18\.0\.4:41234\//);
    assert.match(body, /CAIDLC_MCP_TOKEN/);
    const command = stageCommand(cli);
    assert.match(command, /"\$CAIDLC_MODEL_TOKEN"/);
    assert.match(command, /HTTPS_PROXY="\$CAIDLC_HTTPS_PROXY"/);
    assert.match(command, /NO_PROXY="\$CAIDLC_MCP_HOST"/, "the MCP host must bypass the egress proxy");
    assert.doesNotMatch(command, /HTTP_PROXY=/, "MCP is plain http on the stage network and must not be proxied");
  }
});

test("each CLI reads its own config and the assembled prompt", () => {
  assert.match(stageCommand("claude"), /--mcp-config \/workspace\/\.caidlc\/mcp\.json --strict-mcp-config/);
  assert.match(stageCommand("claude"), /< \/workspace\/\.caidlc\/prompt\.md$/);
  assert.match(stageCommand("codex"), /CODEX_HOME=\/workspace\/\.caidlc\/codex/);
  assert.match(stageCommand("codex"), /OPENAI_API_KEY="\$CAIDLC_MODEL_TOKEN"/);
  assert.match(stageCommand("opencode"), /OPENCODE_CONFIG=\/workspace\/\.caidlc\/opencode\.json/);
  assert.match(stageCommand("opencode"), /-m "anthropic\/\$CAIDLC_MODEL"/);
  assert.match(stageCliFiles("codex", "http://10.0.0.2:5000/")[0]?.body ?? "", /bearer_token_env_var = "CAIDLC_MCP_TOKEN"/);
});

test("egress and provider follow the CLI", () => {
  assert.deepEqual(cliEgress.claude, ["api.anthropic.com"]);
  assert.deepEqual(cliEgress.codex, ["api.openai.com"]);
  assert.equal(cliProvider.codex, "openai");
  assert.equal(cliProvider.opencode, "anthropic");
});

test("Claude Code: the result event gives the summary, tokens, and cost", () => {
  const stdout = lines(
    { type: "system", subtype: "init", model: "claude-opus-5-5" },
    { type: "assistant", message: { content: [{ type: "text", text: "Working on it" }] } },
    {
      type: "result",
      subtype: "success",
      is_error: false,
      result: "Wrote requirements.md.\nunit: auth Fix the login",
      total_cost_usd: 0.4213,
      usage: { input_tokens: 1200, cache_creation_input_tokens: 300, cache_read_input_tokens: 9000, output_tokens: 850 },
    },
  );
  assert.deepEqual(parseStageStream("claude", stdout), {
    summary: "Wrote requirements.md.\nunit: auth Fix the login",
    usage: { inputTokens: 1500, outputTokens: 850, cacheReadTokens: 9000, costUsd: 0.4213 },
    error: null,
  });
});

test("Claude Code: an error result and a missing result are both errors", () => {
  const maxTurns = parseStageStream("claude", lines({ type: "result", subtype: "error_max_turns", is_error: true, usage: {} }));
  assert.match(maxTurns.error ?? "", /error_max_turns/);
  const cut = parseStageStream(
    "claude",
    `${lines({ type: "assistant", message: { content: [{ type: "text", text: "partial" }] } })}\n{"type":"res`,
  );
  assert.equal(cut.summary, "partial");
  assert.match(cut.error ?? "", /without a result/);
  assert.equal(cut.usage, null);
});

test("Codex: the last agent message is the summary and turn usage is summed", () => {
  const stdout = lines(
    { type: "thread.started", thread_id: "t1" },
    { type: "item.completed", item: { type: "agent_message", text: "first" } },
    { type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 20 } },
    { type: "item.completed", item: { type: "agent_message", text: "Stage done." } },
    { type: "turn.completed", usage: { input_tokens: 50, cached_input_tokens: 0, output_tokens: 10 } },
  );
  assert.deepEqual(parseStageStream("codex", stdout), {
    summary: "Stage done.",
    usage: { inputTokens: 150, outputTokens: 30, cacheReadTokens: 40, costUsd: null },
    error: null,
  });
  assert.match(parseStageStream("codex", lines({ type: "turn.failed", error: { message: "quota" } })).error ?? "", /quota/);
});

test("OpenCode: the last text part is the summary and step usage and cost are summed", () => {
  const stdout = lines(
    { type: "text", part: { text: "thinking aloud" } },
    { type: "step_finish", part: { tokens: { input: 10, output: 5, reasoning: 2, cache: { read: 3, write: 0 } }, cost: 0.01 } },
    { type: "text", part: { text: "All written." } },
    { type: "step_finish", part: { tokens: { input: 7, output: 1, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.002 } },
  );
  const parsed = parseStageStream("opencode", stdout);
  assert.equal(parsed.summary, "All written.");
  assert.equal(parsed.usage?.inputTokens, 17);
  assert.equal(parsed.usage?.outputTokens, 8);
  assert.equal(parsed.usage?.cacheReadTokens, 3);
  assert.ok(Math.abs((parsed.usage?.costUsd ?? 0) - 0.012) < 1e-9);
});

test("non-JSON lines and arrays in a stream are ignored", () => {
  const parsed = parseStageStream("codex", `npm notice\n[1,2]\n${lines({ type: "item.completed", item: { type: "agent_message", text: "ok" } })}`);
  assert.equal(parsed.summary, "ok");
  assert.equal(parsed.usage, null);
});
