import assert from "node:assert/strict";
import { test } from "node:test";
import { LineSplitter, redact, stderrTail, stdoutError } from "./stream.js";

test("lines are emitted whole across chunk boundaries, CRLF is trimmed, and flush emits the tail", () => {
  const lines: string[] = [];
  const splitter = new LineSplitter((line) => lines.push(line));
  splitter.push('{"type":"sys');
  splitter.push('tem"}\r\n{"type":"assistant"}\n\n');
  assert.deepEqual(lines, ['{"type":"system"}', '{"type":"assistant"}']);
  splitter.push('{"type":"result"}');
  assert.equal(lines.length, 2);
  splitter.flush();
  assert.deepEqual(lines.at(-1), '{"type":"result"}');
});

test("redact removes passed secrets and key-shaped strings but leaves short values", () => {
  const text = "auth failed for sk-ant-api03-abcDEF_123 using token mcp-token-0123456789 model opus";
  const safe = redact(text, ["mcp-token-0123456789", "opus"]);
  assert.doesNotMatch(safe, /sk-ant|mcp-token-0123456789/);
  assert.match(safe, /model opus/);
  assert.match(redact("bad key sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX", []), /\[redacted\]/);
});

test("stderr tail keeps the last non-empty lines within a character bound", () => {
  const stderr = Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n");
  const tail = stderrTail(stderr, 3);
  assert.equal(tail, "line 27\nline 28\nline 29");
  assert.equal(stderrTail("x".repeat(5000), 12, 100).length, 100);
});

test("the CLI's own error comes from its JSON stream when a stage command fails", () => {
  const claude = [
    JSON.stringify({ type: "system", subtype: "init" }),
    JSON.stringify({ type: "result", subtype: "success", is_error: true, result: "Invalid API key · Fix external API key" }),
  ].join("\n");
  assert.equal(stdoutError(claude), "Invalid API key · Fix external API key");
  assert.equal(stdoutError(JSON.stringify({ type: "error", message: "stream disconnected" })), "stream disconnected");
  assert.equal(stdoutError(JSON.stringify({ type: "error", error: { name: "APIError", data: { message: "401 Unauthorized" } } })), "401 Unauthorized");
  assert.equal(stdoutError(JSON.stringify({ msg: { type: "error", message: "quota exceeded" } })), "quota exceeded");
  assert.equal(stdoutError(JSON.stringify({ type: "result", is_error: false, result: "done" })), "");
  assert.equal(stdoutError("not json\n"), "");
});
