import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkflowRun } from "pg-workflows";
import { PostgresCodekb } from "@caidlc/codekb";
import { PostgresDomainKnowledge } from "@caidlc/knowledge";
import { PostgresMemory } from "@caidlc/memory";
import { PostgresExecution } from "@caidlc/execution";
import { serveGraphServer } from "@caidlc/mcp";
import { ControlClient } from "./client.js";
import { compose, openRecords, type Worker } from "./compose.js";
import { answerLearning, answerPause, bindRepository, cancelRun, describeRun, startIntent } from "./operations.js";
import { startArgs } from "./cli-args.js";
import { createControlServer } from "./server.js";
import { startDeliveryPoll, type WatchDeps } from "./delivery-watch.js";
import { startRunWatch } from "./run-watch.js";

const usage = `Usage:
  pnpm --filter @caidlc/worker dev serve
  pnpm --filter @caidlc/worker dev start "the intent" [scopeId]
  pnpm --filter @caidlc/worker dev status <runId>
  pnpm --filter @caidlc/worker dev answer <runId> "the answer"            (approves)
  pnpm --filter @caidlc/worker dev answer <runId> --changes "what to change"
  pnpm --filter @caidlc/worker dev answer <runId> --accept-as-is ["note"]
  pnpm --filter @caidlc/worker dev answer <runId> --skip-to <stageId> ["note"]
  pnpm --filter @caidlc/worker dev learn <runId> <stageId> "<selections json>"
  pnpm --filter @caidlc/worker dev cancel <runId>
  pnpm --filter @caidlc/worker dev repo <absolute path to a local git repository> [baseBranch] [name]
  pnpm --filter @caidlc/worker dev mcp

serve keeps one engine running and opens the control API on CAIDLC_WORKER_HOST:CAIDLC_WORKER_PORT
(default 127.0.0.1:4100). It needs DATABASE_URL, CAIDLC_MODEL_TOKEN, and CAIDLC_WORKER_TOKEN (32+ chars).
With CAIDLC_WORKER_URL and CAIDLC_WORKER_TOKEN set, start, status, answer, learn, and cancel call
that running worker. Without them they run in this process and read DATABASE_URL and CAIDLC_MODEL_TOKEN.
mcp reads DATABASE_URL, CAIDLC_INTENT_ID, CAIDLC_EXECUTION_ID, and CAIDLC_STAGE_INSTANCE_ID.
CAIDLC_MCP_ROLE is reader or author.`;

const clientCommands = new Set(["start", "status", "answer", "learn", "cancel", "repo"]);

function loadEnvFile(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env");
  let text: string;
  try {
    text = readFileSync(envPath, "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }
    const splitAt = trimmed.indexOf("=");
    if (splitAt <= 0) {
      continue;
    }
    const key = trimmed.slice(0, splitAt).trim();
    if (process.env[key] === undefined) {
      process.env[key] = trimmed.slice(splitAt + 1).trim();
    }
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const command = process.argv[2];
  const args = process.argv.slice(3);

  const workerUrl = process.env.CAIDLC_WORKER_URL;
  if (command && clientCommands.has(command) && workerUrl) {
    const token = process.env.CAIDLC_WORKER_TOKEN;
    if (!token) {
      console.error("CAIDLC_WORKER_URL needs CAIDLC_WORKER_TOKEN");
      process.exitCode = 1;
      return;
    }
    await runRemote(new ControlClient(workerUrl, token), command, args);
    return;
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (command === "mcp") {
    await serveMcp(databaseUrl);
    return;
  }
  if (command === "serve") {
    await serve(databaseUrl);
    return;
  }
  if (!command || !clientCommands.has(command)) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  const worker = await compose(databaseUrl);
  try {
    await runLocal(worker, command, args);
  } finally {
    await closeWorker(worker);
  }
}

async function closeWorker(worker: Worker): Promise<void> {
  try {
    await worker.engine.stop();
  } finally {
    try {
      await worker.sandbox.closeEgress();
    } finally {
      await worker.pool.end();
    }
  }
}

/** One long-lived engine and the control API. Stops cleanly on SIGINT or SIGTERM. */
async function serve(databaseUrl: string): Promise<void> {
  const token = process.env.CAIDLC_WORKER_TOKEN;
  if (!token || token.length < 32) {
    console.error("serve requires CAIDLC_WORKER_TOKEN with at least 32 characters");
    process.exitCode = 1;
    return;
  }
  const host = process.env.CAIDLC_WORKER_HOST ?? "127.0.0.1";
  const port = Number(process.env.CAIDLC_WORKER_PORT ?? "4100");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    console.error("CAIDLC_WORKER_PORT must be a port number");
    process.exitCode = 1;
    return;
  }
  const worker = await compose(databaseUrl);
  try {
    const server = createControlServer({ deps: worker, token });
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once("error", rejectListen);
      server.listen(port, host, () => resolveListen());
    });
    console.log(JSON.stringify({ serving: `http://${host}:${port}` }));
    // Pull-request waits until merge (slice 26): a pass every CAIDLC_PR_POLL_SECONDS (60 by default).
    const stopPoll = startDeliveryPoll(worker as unknown as WatchDeps);
    process.once("exit", stopPoll);
    // Runs the engine failed without a step of theirs running: recorded once, and their starter told.
    const stopWatch = startRunWatch(worker);
    process.once("exit", stopWatch);
    await new Promise<void>((resolveStop) => {
      const stop = () => resolveStop();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  } finally {
    await closeWorker(worker);
  }
}

async function runLocal(worker: Worker, command: string, args: string[]): Promise<void> {
  if (command === "repo") {
    console.log(JSON.stringify(await bindRepository(worker, { url: args[0], baseBranch: args[1], name: args[2] })));
    return;
  }
  if (command === "start") {
    const { text, scopeId } = startArgs(args);
    const started = await startIntent(worker, { text, scopeId });
    const settled = await waitForStatus(worker, started.runId, ["paused", "failed", "completed"], 20 * 60 * 1000);
    if (settled.status === "failed") {
      throw new Error(settled.error ?? `Intent run ${started.runId} failed before the gate`);
    }
    console.log(JSON.stringify({ sessionId: started.sessionId, ...(await describeRun(worker, started.runId)) }));
    return;
  }
  const runId = args[0];
  if (!runId) {
    throw new Error(`${command} requires a run id`);
  }
  if (command === "status") {
    console.log(JSON.stringify(await describeRun(worker, runId)));
    return;
  }
  if (command === "cancel") {
    await cancelRun(worker, runId);
    console.log(JSON.stringify(await describeRun(worker, runId)));
    return;
  }
  if (command === "answer") {
    await answerPause(worker, runId, answerArgs(args.slice(1)));
  } else {
    await answerLearning(worker, runId, args[1], parseSelections(args[2]));
  }
  await waitForStatus(worker, runId, ["paused", "completed", "failed"]);
  console.log(JSON.stringify(await describeRun(worker, runId)));
}

async function runRemote(client: ControlClient, command: string, args: string[]): Promise<void> {
  if (command === "repo") {
    console.log(JSON.stringify(await client.bindRepository(args[0] ?? "", args[1], args[2])));
    return;
  }
  if (command === "start") {
    const { text, scopeId } = startArgs(args);
    const started = await client.start(text, scopeId);
    const view = await client.waitFor(started.runId, ["paused", "failed", "completed"], 20 * 60 * 1000);
    if (view.status === "failed") {
      throw new Error(view.error ?? `Intent run ${started.runId} failed before the gate`);
    }
    console.log(JSON.stringify({ sessionId: started.sessionId, ...view }));
    return;
  }
  const runId = args[0];
  if (!runId) {
    throw new Error(`${command} requires a run id`);
  }
  if (command === "status") {
    console.log(JSON.stringify(await client.describe(runId)));
    return;
  }
  if (command === "cancel") {
    await client.cancel(runId);
    console.log(JSON.stringify(await client.describe(runId)));
    return;
  }
  if (command === "answer") {
    if (!args[1]) throw new Error("answer requires the answer text");
    await client.answer(runId, answerArgs(args.slice(1)));
  } else {
    if (!args[1]) throw new Error("learn requires a stage id");
    await client.learn(runId, args[1], parseSelections(args[2]));
  }
  // The engine picks the event up asynchronously; give it a moment before polling for a settle.
  await new Promise((resolveWait) => setTimeout(resolveWait, 500));
  console.log(JSON.stringify(await client.waitFor(runId, ["paused", "completed", "failed"], 120_000)));
}

function parseSelections(text: string | undefined): unknown {
  if (!text) {
    throw new Error("learn requires the selections JSON");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("Learning selections are not JSON");
  }
}

async function serveMcp(databaseUrl: string): Promise<void> {
  const intentId = process.env.CAIDLC_INTENT_ID;
  const executionId = process.env.CAIDLC_EXECUTION_ID;
  const stageInstanceId = process.env.CAIDLC_STAGE_INSTANCE_ID;
  if (!intentId || !executionId || !stageInstanceId) {
    console.error("mcp requires CAIDLC_INTENT_ID, CAIDLC_EXECUTION_ID, and CAIDLC_STAGE_INSTANCE_ID");
    console.error(usage);
    process.exitCode = 1;
    return;
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(intentId)) {
    console.error("CAIDLC_INTENT_ID must be a session uuid");
    process.exitCode = 1;
    return;
  }
  const requested = process.env.CAIDLC_MCP_ROLE;
  const role =
    requested === undefined || requested === "" || requested === "author"
      ? "author"
      : requested === "reader"
        ? "reader"
        : undefined;
  if (!role) {
    console.error("CAIDLC_MCP_ROLE must be reader or author");
    process.exitCode = 1;
    return;
  }
  const stageId = stageIdOf(stageInstanceId);
  if (!stageId) {
    console.error("CAIDLC_STAGE_INSTANCE_ID must be <execution>:<stage>");
    process.exitCode = 1;
    return;
  }
  const records = await openRecords(databaseUrl);
  try {
    const execution = new PostgresExecution(records.pool);
    await execution.migrate();
    const codekb = new PostgresCodekb(records.pool);
    await codekb.migrate();
    const knowledge = new PostgresDomainKnowledge(records.pool);
    await knowledge.migrate();
    const memory = new PostgresMemory(records.pool);
    await memory.migrate();
    const header = await execution.get(executionId);
    await serveGraphServer({
      artifacts: records.artifacts,
      graph: records.graph,
      codekb,
      knowledge,
      memory,
      scope: { intentId, executionId, stageInstanceId, stageId, spaceId: header?.spaceId ?? null },
      role,
    });
  } finally {
    await records.pool.end();
  }
}

function stageIdOf(stageInstanceId: string): string | undefined {
  const splitAt = stageInstanceId.indexOf(":");
  if (splitAt <= 0 || splitAt === stageInstanceId.length - 1) return undefined;
  return stageInstanceId.slice(splitAt + 1);
}

async function waitForStatus(
  worker: Worker,
  runId: string,
  targets: WorkflowRun["status"][],
  timeoutMs = 120_000,
): Promise<WorkflowRun> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const run = await worker.engine.getRun({ runId });
    if (targets.includes(run.status)) {
      return run;
    }
    if (Date.now() > deadline) {
      throw new Error(`Run ${runId} stayed ${run.status}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

/** `answer` arguments: free text approves; --changes, --accept-as-is and --skip-to make a decision. */
function answerArgs(rest: string[]): string | { decision: string; feedback?: string; skipTo?: string } {
  const [flag, first, second] = rest;
  if (flag === "--changes") return { decision: "request-changes", feedback: first ?? "" };
  if (flag === "--accept-as-is") return { decision: "accept-as-is", ...(first ? { feedback: first } : {}) };
  if (flag === "--skip-to") return { decision: "skip-to", skipTo: first ?? "", ...(second ? { feedback: second } : {}) };
  return flag ?? "";
}

