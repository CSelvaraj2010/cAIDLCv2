import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MAX_TURNS = 8;

/** Same pattern as modelIdPattern in @caidlc/core. The image does not import the package. */
export const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function stageModel(env) {
  const model = env.CAIDLC_MODEL;
  if (typeof model !== "string" || !MODEL_ID.test(model)) return undefined;
  return model;
}

export const STAGE_SYSTEM =
  "Perform this methodology stage. Write durable documents only through the MCP tools you are given. When the documents are written, reply with one short stage summary. Do not quote the stage file, do not include credentials, and do not invent tools.";

export function modelRequest(model, messages, tools) {
  return {
    model,
    max_tokens: 2048,
    output_config: { effort: "low" },
    system: STAGE_SYSTEM,
    ...(tools.length > 0 ? { tools } : {}),
    messages,
  };
}

/**
 * One bounded model loop. complete() is one model call. Tools come from MCP.
 * The returned text is the stage summary. Durable documents are tool writes.
 */
export async function runHarness({ complete, callTool, stageText, maxTurns = MAX_TURNS }) {
  const messages = [{ role: "user", content: `Stage file excerpt:\n\n${stageText.slice(0, 4000)}` }];
  for (let turn = 0; turn < maxTurns; turn += 1) {
    const response = await complete({ messages });
    const text = textOf(response);
    if (response.stop_reason === "refusal") {
      throw new Error("model refused the stage");
    }
    if (response.stop_reason === "max_tokens") {
      throw new Error("model stopped at max_tokens");
    }
    const toolUses = (response.content ?? []).filter((block) => block.type === "tool_use");
    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }
    if (response.stop_reason === "end_turn" || toolUses.length === 0) {
      return text;
    }
    messages.push({ role: "assistant", content: response.content });
    const results = [];
    for (const tool of toolUses) {
      const called = await callTool(tool.name, tool.input);
      results.push({
        type: "tool_result",
        tool_use_id: tool.id,
        ...(called.isError ? { is_error: true } : {}),
        content: called.text,
      });
    }
    messages.push({ role: "user", content: results });
  }
  throw new Error("stage harness exceeded its turn cap");
}

export function redact(text, secrets) {
  let safe = text;
  for (const secret of secrets) {
    if (secret) safe = safe.replaceAll(secret, "[redacted]");
  }
  return safe.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]");
}

function textOf(response) {
  return (response.content ?? [])
    .filter((block) => block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

function asArguments(input) {
  if (input !== null && typeof input === "object" && !Array.isArray(input)) return input;
  return undefined;
}

async function main() {
  const proxyUrl = process.env.CAIDLC_HTTPS_PROXY;
  const token = process.env.CAIDLC_MODEL_TOKEN;
  const modelId = stageModel(process.env);
  const mcpUrl = process.env.CAIDLC_MCP_URL;
  const mcpToken = process.env.CAIDLC_MCP_TOKEN;
  const secrets = [token, mcpToken].filter((secret) => typeof secret === "string" && secret.length > 0);
  if (!proxyUrl || !token || !mcpUrl || !mcpToken) {
    process.stderr.write("stage harness is missing its proxy, model token, or MCP endpoint\n");
    process.exit(1);
  }
  if (!modelId) {
    process.stderr.write("stage harness model id is missing or not runnable\n");
    process.exit(1);
  }

  let stage;
  try {
    stage = await readFile("/workspace/stage.md", "utf8");
  } catch {
    process.stderr.write("stage.md is missing\n");
    process.exit(1);
  }
  if (stage.length === 0) {
    process.stderr.write("stage.md is empty\n");
    process.exit(1);
  }

  const { fetch, ProxyAgent } = await import("undici");
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client");
  const dispatcher = new ProxyAgent(proxyUrl);
  const silent = { error() {}, warn() {}, info() {}, debug() {} };
  const model = new Anthropic({
    apiKey: token,
    maxRetries: 1,
    timeout: 90_000,
    logLevel: "error",
    logger: silent,
    fetch: (url, init) => fetch(url, { ...init, dispatcher }),
  });
  const client = new Client({ name: "caidlc-harness", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: { headers: { Authorization: `Bearer ${mcpToken}` } },
  });
  let failed = false;

  try {
    await client.connect(transport);
    const listed = await client.listTools();
    const tools = listed.tools.map((tool) => ({
      name: tool.name,
      description: tool.description ?? tool.name,
      input_schema: tool.inputSchema ?? { type: "object", properties: {} },
    }));
    const summary = await runHarness({
      stageText: stage,
      complete: ({ messages }) => model.messages.create(modelRequest(modelId, messages, tools)),
      callTool: async (name, input) => {
        const args = asArguments(input);
        if (!args) return { text: "tool input must be an object", isError: true };
        const result = await client.callTool({ name, arguments: args });
        const text = (result.content ?? [])
          .filter((block) => block.type === "text" && typeof block.text === "string")
          .map((block) => block.text)
          .join("\n");
        return { text: redact(text, secrets), isError: result.isError === true };
      },
    });
    const safe = redact(summary, secrets).trim().slice(0, 4000);
    if (safe.length === 0) {
      throw new Error("model returned no text");
    }
    process.stdout.write(safe.endsWith("\n") ? safe : `${safe}\n`);
  } catch (error) {
    const status = error && typeof error === "object" && "status" in error ? error.status : "unknown";
    const raw = error instanceof Error ? error.message : "stage harness failed";
    process.stderr.write(`stage harness failed (${status}): ${redact(raw, secrets).slice(0, 500)}\n`);
    failed = true;
  } finally {
    await client.close().catch(() => undefined);
  }
  if (failed) process.exit(1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(path.resolve(entry)).href) {
  await main();
}
