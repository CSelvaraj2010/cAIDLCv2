import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  intentInputSchema,
  learningAnswerSchema,
  learningEventName,
  learningGateId,
  resumeTarget,
} from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";
import { PostgresCodekb } from "@caidlc/codekb";
import { PostgresDomainKnowledge } from "@caidlc/knowledge";
import { PostgresMemory } from "@caidlc/memory";
import { PostgresExecution } from "@caidlc/execution";
import { serveGraphServer } from "@caidlc/mcp";
import { compose, openRecords, type Worker } from "./compose.js";

const usage = `Usage:
  pnpm --filter @caidlc/worker dev start "the intent" [scopeId]
  pnpm --filter @caidlc/worker dev answer <runId> "the answer"
  pnpm --filter @caidlc/worker dev learn <runId> <stageId> "<selections json>"
  pnpm --filter @caidlc/worker dev mcp

start and answer read DATABASE_URL and CAIDLC_MODEL_TOKEN from the repo root .env.
mcp reads DATABASE_URL, CAIDLC_INTENT_ID, CAIDLC_EXECUTION_ID, and CAIDLC_STAGE_INSTANCE_ID.
CAIDLC_MCP_ROLE is reader or author.`;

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
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is required");
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  const command = process.argv[2];
  if (command === "mcp") {
    await serveMcp(databaseUrl);
    return;
  }
  const worker = await compose(databaseUrl);
  try {
    if (command === "start") {
      await start(worker, process.argv[3], process.argv[4]);
      return;
    }
    if (command === "answer") {
      await answer(worker, process.argv[3], process.argv[4]);
      return;
    }
    if (command === "learn") {
      await learn(worker, process.argv[3], process.argv[4], process.argv[5]);
      return;
    }
    console.error(usage);
    process.exitCode = 1;
  } finally {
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

async function start(worker: Worker, text: string | undefined, scopeId: string | undefined): Promise<void> {
  if (!text) {
    throw new Error("start requires the intent text");
  }
  const space = await worker.space.ensureDefault();
  const sessionId = await worker.session.create();
  const input = intentInputSchema.parse({
    sessionId,
    text,
    spaceId: space.id,
    ...(scopeId ? { scopeId } : {}),
  });
  const run = await worker.engine.startWorkflow({
    workflowId: worker.workflowId,
    input,
  });
  const paused = await waitForStatus(worker, run.id, ["paused", "failed"], 20 * 60 * 1000);
  if (paused.status === "failed") {
    throw new Error(paused.error ?? `Intent run ${run.id} failed before the gate`);
  }
  const execution = await worker.execution.get(run.id);
  const learning = await learningPause(worker, run.id);
  const pause = await pendingPause(worker, run.id);
  console.log(
    JSON.stringify({
      sessionId,
      runId: run.id,
      status: paused.status,
      execution,
      ...(learning ? { learning } : {}),
      ...(pause ? { pause } : {}),
    }),
  );
}

async function answer(
  worker: Worker,
  runId: string | undefined,
  text: string | undefined,
): Promise<void> {
  if (!runId || !text) {
    throw new Error("answer requires a run id and the answer text");
  }
  const gates = await worker.execution.gates(runId);
  const learning = gates.find((item) => item.status === "PENDING" && item.gateId.startsWith("learning:"));
  if (learning) {
    throw new Error(`Learning question ${learning.gateId} is open`);
  }
  const gate = gates.find((item) => item.status === "PENDING");
  if (!gate) {
    throw new Error("No pause is open");
  }
  const target = resumeTarget(gate.gateId);
  await worker.engine.triggerEvent({
    runId,
    eventName: target.eventName,
    data: { text },
  });
  const done = await waitForStatus(worker, runId, ["paused", "completed", "failed"]);
  const execution = await worker.execution.get(runId);
  const nextLearning = await learningPause(worker, runId);
  const pause = await pendingPause(worker, runId);
  console.log(
    JSON.stringify({
      runId,
      status: done.status,
      output: done.output,
      execution,
      ...(nextLearning ? { learning: nextLearning } : {}),
      ...(pause ? { pause } : {}),
    }),
  );
}

async function learn(
  worker: Worker,
  runId: string | undefined,
  stageId: string | undefined,
  text: string | undefined,
): Promise<void> {
  if (!runId || !stageId || !text) {
    throw new Error("learn requires a run id, a stage id, and the selections JSON");
  }
  const gateId = learningGateId(stageId);
  const gates = await worker.execution.gates(runId);
  const open = gates.find((gate) => gate.gateId === gateId && gate.status === "PENDING");
  if (!open) {
    throw new Error(`Learning question ${gateId} is not open`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("Learning selections are not JSON");
  }
  const selections = learningAnswerSchema.parse(parsed);
  await worker.engine.triggerEvent({
    runId,
    eventName: learningEventName(stageId),
    data: selections,
  });
  const done = await waitForStatus(worker, runId, ["paused", "completed", "failed"]);
  const execution = await worker.execution.get(runId);
  const learning = await learningPause(worker, runId);
  console.log(
    JSON.stringify({
      runId,
      status: done.status,
      output: done.output,
      execution,
      ...(learning ? { learning } : {}),
    }),
  );
}

async function pendingPause(
  worker: Worker,
  runId: string,
): Promise<{ gateId: string; kind: string } | undefined> {
  const gates = await worker.execution.gates(runId);
  const gate = gates.find((item) => item.status === "PENDING" && !item.gateId.startsWith("learning:"));
  if (!gate) return undefined;
  const target = resumeTarget(gate.gateId);
  return { gateId: target.gateId, kind: target.kind };
}

async function learningPause(
  worker: Worker,
  runId: string,
): Promise<
  | {
      gateId: string;
      stageId: string;
      choices: ["project", "team", "no"];
      questions: { candidateId: string; heading: string; text: string }[];
    }
  | undefined
> {
  const gates = await worker.execution.gates(runId);
  const gate = gates.find((item) => item.status === "PENDING" && item.gateId.startsWith("learning:"));
  if (!gate) return undefined;
  const candidates = await worker.memory.learningCandidates(runId, gate.stageInstanceId);
  return {
    gateId: gate.gateId,
    stageId: gate.gateId.slice("learning:".length),
    choices: ["project", "team", "no"],
    questions: candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      heading: candidate.heading,
      text: candidate.text,
    })),
  };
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
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
