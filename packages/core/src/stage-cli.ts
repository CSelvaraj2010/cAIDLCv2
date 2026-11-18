import type { CliId } from "./space.js";

/**
 * The real headless CLIs a stage runs, and how their output is read.
 * Files go under STAGE_DIR in the sandbox workspace. No file holds a credential:
 * each config names an environment variable that exists only for the stage command.
 */
export const STAGE_DIR = ".caidlc";
export const PROMPT_FILE = `${STAGE_DIR}/prompt.md`;
/**
 * Claude Code's config and session files, kept in the workspace (outside the repository checkout) so the
 * engine can save a parked stage's conversation and restore it into a fresh sandbox to resume it.
 */
export const CLAUDE_CONFIG_DIR = `${STAGE_DIR}/claude`;

/** CLIs whose conversation the engine can resume after a park. Only Claude Code has been checked. */
export const resumableClis: readonly RunnableCli[] = ["claude"];

const sessionIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const workspace = "/workspace";
/** Where the host checks out the intent branch. A stage with no bound repository runs in the workspace. */
export const REPO_DIR = "repo";
const enterWorkdir = `{ cd ${workspace}/${REPO_DIR} 2>/dev/null || cd ${workspace}; } &&`;

export type RunnableCli = Exclude<CliId, "kiro">;

/** The model API host each CLI calls. The egress proxy allows exactly these. */
export const cliEgress: Record<RunnableCli, readonly string[]> = {
  claude: ["api.anthropic.com"],
  codex: ["api.openai.com"],
  opencode: ["api.anthropic.com"],
};

/** Which model credential a CLI needs. codex calls OpenAI; the other two call Anthropic. */
export const cliProvider: Record<RunnableCli, "anthropic" | "openai"> = {
  claude: "anthropic",
  codex: "openai",
  opencode: "anthropic",
};

/** Config files for one stage. The MCP url is not a secret; the token stays in CAIDLC_MCP_TOKEN. */
export function stageCliFiles(cli: RunnableCli, mcpUrl: string): { path: string; body: string }[] {
  const url = new URL(mcpUrl).toString();
  if (cli === "claude") {
    return [
      {
        path: `${STAGE_DIR}/mcp.json`,
        body: `${JSON.stringify(
          {
            mcpServers: {
              caidlc: { type: "http", url, headers: { Authorization: "Bearer ${CAIDLC_MCP_TOKEN}" } },
            },
          },
          null,
          2,
        )}\n`,
      },
    ];
  }
  if (cli === "codex") {
    return [
      {
        path: `${STAGE_DIR}/codex/config.toml`,
        body: `[mcp_servers.caidlc]\nurl = ${JSON.stringify(url)}\nbearer_token_env_var = "CAIDLC_MCP_TOKEN"\n`,
      },
    ];
  }
  return [
    {
      path: `${STAGE_DIR}/opencode.json`,
      body: `${JSON.stringify(
        {
          $schema: "https://opencode.ai/config.json",
          autoupdate: false,
          share: "disabled",
          mcp: {
            caidlc: {
              type: "remote",
              url,
              enabled: true,
              headers: { Authorization: "Bearer {env:CAIDLC_MCP_TOKEN}" },
            },
          },
        },
        null,
        2,
      )}\n`,
    },
  ];
}

/**
 * The shell command for one stage. It reads CAIDLC_MODEL_TOKEN, CAIDLC_MODEL, CAIDLC_MCP_TOKEN,
 * CAIDLC_MCP_HOST, and CAIDLC_HTTPS_PROXY. Only the model API goes through the proxy; MCP is plain http on the stage network.
 */
export function stageCommand(cli: RunnableCli, resume?: string): string {
  if (resume !== undefined && (cli !== "claude" || !sessionIdPattern.test(resume))) {
    throw new Error(`The ${cli} CLI cannot resume session ${resume}`);
  }
  const prompt = `${workspace}/${PROMPT_FILE}`;
  // NO_PROXY keeps the MCP call on the stage network: the proxy allows only the model API.
  const proxy = 'HTTPS_PROXY="$CAIDLC_HTTPS_PROXY" NO_PROXY="$CAIDLC_MCP_HOST" no_proxy="$CAIDLC_MCP_HOST"';
  if (cli === "claude") {
    return [
      enterWorkdir,
      'ANTHROPIC_API_KEY="$CAIDLC_MODEL_TOKEN"',
      `CLAUDE_CONFIG_DIR=${workspace}/${CLAUDE_CONFIG_DIR}`,
      proxy,
      "claude -p --output-format stream-json --verbose",
      ...(resume ? [`--resume ${resume}`] : []),
      '--model "$CAIDLC_MODEL"',
      `--mcp-config ${workspace}/${STAGE_DIR}/mcp.json --strict-mcp-config`,
      "--dangerously-skip-permissions",
      `< ${prompt}`,
    ].join(" ");
  }
  if (cli === "codex") {
    return [
      enterWorkdir,
      `CODEX_HOME=${workspace}/${STAGE_DIR}/codex`,
      'OPENAI_API_KEY="$CAIDLC_MODEL_TOKEN"',
      proxy,
      "codex exec --json --skip-git-repo-check --dangerously-bypass-approvals-and-sandbox",
      '-m "$CAIDLC_MODEL"',
      `< ${prompt}`,
    ].join(" ");
  }
  return [
    enterWorkdir,
    `OPENCODE_CONFIG=${workspace}/${STAGE_DIR}/opencode.json`,
    'ANTHROPIC_API_KEY="$CAIDLC_MODEL_TOKEN"',
    proxy,
    'opencode run --format json --auto -m "anthropic/$CAIDLC_MODEL"',
    `"$(cat ${prompt})"`,
  ].join(" ");
}

export type StageUsage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  /** Null when the CLI does not report a price. */
  costUsd: number | null;
};

export type StageResult = {
  /** The final text the agent returned. Delivery and the stage artifact read this. */
  summary: string;
  usage: StageUsage | null;
  /** Set when the CLI reported that the stage did not finish. */
  error: string | null;
  /** The CLI's conversation id, when it reports one (Claude Code). */
  sessionId?: string | null;
};

/** Reads one CLI's JSON event stream. Lines that are not JSON objects are ignored. */
export function parseStageStream(cli: RunnableCli, stdout: string): StageResult {
  const events = jsonLines(stdout);
  if (cli === "claude") return parseClaude(events);
  if (cli === "codex") return parseCodex(events);
  return parseOpencode(events);
}

type Json = Record<string, unknown>;

function jsonLines(stdout: string): Json[] {
  const events: Json[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        events.push(parsed as Json);
      }
    } catch {
      // A partial or non-JSON line is not an event.
    }
  }
  return events;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function obj(value: unknown): Json | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Json) : undefined;
}

function parseClaude(events: Json[]): StageResult {
  const result = [...events].reverse().find((event) => event.type === "result");
  if (!result) {
    return { summary: lastClaudeText(events), usage: null, error: "Claude Code ended without a result event" };
  }
  const usage = obj(result.usage);
  const summary = typeof result.result === "string" ? result.result : lastClaudeText(events);
  const failed = result.is_error === true || (typeof result.subtype === "string" && result.subtype !== "success");
  return {
    summary,
    usage: usage
      ? {
          inputTokens: num(usage.input_tokens) + num(usage.cache_creation_input_tokens),
          outputTokens: num(usage.output_tokens),
          cacheReadTokens: num(usage.cache_read_input_tokens),
          costUsd: typeof result.total_cost_usd === "number" ? result.total_cost_usd : null,
        }
      : null,
    error: failed ? `Claude Code ended with ${String(result.subtype ?? "an error")}` : null,
    ...(typeof result.session_id === "string" && sessionIdPattern.test(result.session_id) ? { sessionId: result.session_id } : {}),
  };
}

function lastClaudeText(events: Json[]): string {
  for (const event of [...events].reverse()) {
    if (event.type !== "assistant") continue;
    const content = obj(event.message)?.content;
    if (!Array.isArray(content)) continue;
    const text = content
      .map((block) => obj(block))
      .filter((block): block is Json => block?.type === "text" && typeof block.text === "string")
      .map((block) => block.text as string)
      .join("\n");
    if (text.length > 0) return text;
  }
  return "";
}

function parseCodex(events: Json[]): StageResult {
  let summary = "";
  let input = 0;
  let output = 0;
  let cached = 0;
  let sawUsage = false;
  let error: string | null = null;
  for (const event of events) {
    const item = obj(event.item);
    if (event.type === "item.completed" && item?.type === "agent_message" && typeof item.text === "string") {
      summary = item.text;
    }
    if (event.type === "turn.completed") {
      const usage = obj(event.usage);
      if (usage) {
        sawUsage = true;
        input += num(usage.input_tokens);
        output += num(usage.output_tokens);
        cached += num(usage.cached_input_tokens);
      }
    }
    if (event.type === "turn.failed" || event.type === "error") {
      const message = obj(event.error)?.message ?? event.message;
      error = typeof message === "string" ? message : "Codex reported a failed turn";
    }
  }
  return {
    summary,
    usage: sawUsage ? { inputTokens: input, outputTokens: output, cacheReadTokens: cached, costUsd: null } : null,
    error,
  };
}

function parseOpencode(events: Json[]): StageResult {
  const texts: string[] = [];
  let input = 0;
  let output = 0;
  let cached = 0;
  let cost = 0;
  let sawUsage = false;
  let sawCost = false;
  let error: string | null = null;
  for (const event of events) {
    const part = obj(event.part);
    if (event.type === "text" && typeof part?.text === "string") {
      texts.push(part.text);
    }
    if (event.type === "step_finish" && part) {
      const tokens = obj(part.tokens);
      if (tokens) {
        sawUsage = true;
        input += num(tokens.input);
        output += num(tokens.output) + num(tokens.reasoning);
        cached += num(obj(tokens.cache)?.read);
      }
      if (typeof part.cost === "number") {
        sawCost = true;
        cost += num(part.cost);
      }
    }
    if (event.type === "error") {
      const message = obj(event.error)?.message ?? obj(obj(event.error)?.data)?.message;
      error = typeof message === "string" ? message : "OpenCode reported an error";
    }
  }
  return {
    summary: texts.length > 0 ? (texts[texts.length - 1] as string) : "",
    usage: sawUsage
      ? { inputTokens: input, outputTokens: output, cacheReadTokens: cached, costUsd: sawCost ? cost : null }
      : null,
    error,
  };
}
