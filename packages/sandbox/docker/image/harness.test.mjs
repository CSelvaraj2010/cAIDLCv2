import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import net from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MODEL_ID, modelRequest, redact, runHarness, STAGE_SYSTEM, stageModel } from "./harness.mjs";

test("a finished turn returns its summary and does not call a tool", async () => {
  let calls = 0;
  const summary = await runHarness({
    stageText: "Analyze the login requirements.",
    complete: async () => {
      calls += 1;
      return { stop_reason: "end_turn", content: [{ type: "text", text: "Requirements recorded." }] };
    },
    callTool: async () => {
      throw new Error("tool called");
    },
  });
  assert.equal(summary, "Requirements recorded.");
  assert.equal(calls, 1);
});

test("a tool call is answered and the next turn is the summary", async () => {
  const seen = [];
  let turn = 0;
  const summary = await runHarness({
    stageText: "Write the requirements.",
    complete: async ({ messages }) => {
      turn += 1;
      if (turn === 1) {
        return {
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "tool_1", name: "create_artifact", input: { id: "requirements" } }],
        };
      }
      seen.push(messages.at(-1));
      return { stop_reason: "end_turn", content: [{ type: "text", text: "Wrote the requirements." }] };
    },
    callTool: async (name, input) => {
      seen.push({ name, input });
      return { text: '{"id":"requirements"}', isError: false };
    },
  });
  assert.equal(summary, "Wrote the requirements.");
  assert.deepEqual(seen[0], { name: "create_artifact", input: { id: "requirements" } });
  assert.equal(seen[1].role, "user");
  assert.equal(seen[1].content[0].tool_use_id, "tool_1");
  assert.equal(seen[1].content[0].content, '{"id":"requirements"}');
  assert.equal(seen[1].content[0].is_error, undefined);
});

test("a tool error is returned to the model and the loop continues", async () => {
  let turn = 0;
  const seen = [];
  const summary = await runHarness({
    stageText: "Update the note.",
    complete: async ({ messages }) => {
      turn += 1;
      if (turn === 1) {
        return {
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: "tool_err", name: "update_artifact", input: { id: "missing" } }],
        };
      }
      seen.push(messages.at(-1).content[0]);
      return { stop_reason: "end_turn", content: [{ type: "text", text: "The update was refused." }] };
    },
    callTool: async () => ({ text: "graph write rejected: Unknown artifact missing", isError: true }),
  });
  assert.equal(summary, "The update was refused.");
  assert.equal(seen[0].is_error, true);
  assert.match(seen[0].content, /Unknown artifact missing/);
});

test("max_tokens does not run the tool", async () => {
  await assert.rejects(
    runHarness({
      stageText: "Write a long document.",
      complete: async () => ({
        stop_reason: "max_tokens",
        content: [{ type: "tool_use", id: "tool_cut", name: "create_artifact", input: { content: "partial" } }],
      }),
      callTool: async () => {
        throw new Error("tool called");
      },
    }),
    /max_tokens/,
  );
});

test("the turn cap stops a tool loop", async () => {
  let calls = 0;
  await assert.rejects(
    runHarness({
      stageText: "Keep going.",
      maxTurns: 3,
      complete: async () => {
        calls += 1;
        return {
          stop_reason: "tool_use",
          content: [{ type: "tool_use", id: `tool_${calls}`, name: "get_intent_graph", input: {} }],
        };
      },
      callTool: async () => ({ text: "[]", isError: false }),
    }),
    /turn cap/,
  );
  assert.equal(calls, 3);
});

test("the stage command uses the snapshotted model id", () => {
  assert.equal(stageModel({ CAIDLC_MODEL: "claude-sonnet-4-5" }), "claude-sonnet-4-5");
  assert.equal(stageModel({}), undefined);
  assert.equal(stageModel({ CAIDLC_MODEL: "claude opus" }), undefined);
  assert.equal(stageModel({ CAIDLC_MODEL: "claude\nopus" }), undefined);
  assert.equal(MODEL_ID.test("claude-opus-5-5"), true);
  const request = modelRequest("claude-sonnet-4-5", [{ role: "user", content: "stage" }], []);
  assert.equal(request.model, "claude-sonnet-4-5");
  assert.equal(request.max_tokens, 2048);
  assert.deepEqual(request.output_config, { effort: "low" });
  assert.equal(request.system, STAGE_SYSTEM);
  assert.equal("tools" in request, false);
});

test("redact hides the stage secrets and a model key", () => {
  const safe = redact("token sk-ant-abc_123 and mcp-secret stay out", ["token", "mcp-secret"]);
  assert.equal(safe.includes("token"), false);
  assert.equal(safe.includes("mcp-secret"), false);
  assert.equal(safe.includes("sk-ant-"), false);
  assert.match(safe, /\[redacted\]/);
});

test("tcp forward copies bytes and exits without a target", { timeout: 10_000 }, async () => {
  const script = fileURLToPath(new URL("./tcp-forward.mjs", import.meta.url));
  const missing = spawn(process.execPath, [script], { stdio: ["ignore", "ignore", "pipe"] });
  const missingCode = await new Promise((resolve) => missing.on("exit", resolve));
  assert.equal(missingCode, 1);

  const target = await listen();
  const listenPort = await freePort();
  const child = spawn(process.execPath, [script], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...process.env,
      CAIDLC_FORWARD_TARGET: `127.0.0.1:${target.port}`,
      CAIDLC_FORWARD_PORT: String(listenPort),
    },
  });
  try {
    const received = new Promise((resolve) => {
      target.server.once("connection", (socket) => {
        const chunks = [];
        socket.on("data", (chunk) => chunks.push(chunk));
        socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      });
    });
    const client = await connectWhenReady(listenPort);
    client.end("ping");
    assert.equal(await received, "ping");
    client.destroy();
  } finally {
    child.kill();
    target.server.close();
    await new Promise((resolve) => child.on("exit", resolve));
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = address && typeof address === "object" ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function listen() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = address && typeof address === "object" ? address.port : 0;
      resolve({ server, port });
    });
  });
}

async function connectWhenReady(port) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      return await new Promise((resolve, reject) => {
        const socket = net.connect(port, "127.0.0.1");
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
      });
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  throw new Error("tcp forward did not listen");
}
