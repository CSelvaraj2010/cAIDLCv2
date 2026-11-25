import { z } from "zod";
import type { AskedQuestion, StageQuestion } from "./question.js";
import { priorFindingSchema, reviewFindingSchema } from "./review.js";
import { workflowPinSchema } from "./catalog.js";
import type { DeliveryRecord } from "./delivery.js";
import type { ConstructionLane, ConstructionLaneInput } from "./lane.js";
import type { ExecutionMetric, ExecutionMetricInput } from "./metric.js";
import type { IntegrationWait, IntegrationWaitInput } from "./wait.js";
import { stageSensorVerdictSchema } from "./sensor.js";
import { runtimeSettingsSchema } from "./space.js";

/** Intent lifecycle from the sample execution model. A start with no draft opens at RUNNING. */
export const executionStatuses = [
  "DRAFT",
  "CREATED",
  "RUNNING",
  "WAITING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
] as const;

export const executionStatusSchema = z.enum(executionStatuses);

export type ExecutionStatus = z.infer<typeof executionStatusSchema>;

/**
 * Stage states. The first six are upstream AI-DLC's checkbox states; FAILED is the platform's halt.
 * PENDING is `[ ]`, RUNNING `[-]`, AWAITING_APPROVAL `[?]`, REVISING `[R]`, SUCCEEDED `[x]`, SKIPPED `[S]`.
 */
export const stageStatuses = [
  "PENDING",
  "RUNNING",
  "AWAITING_APPROVAL",
  "REVISING",
  "SUCCEEDED",
  "SKIPPED",
  "FAILED",
] as const;

export const stageStatusSchema = z.enum(stageStatuses);

export type StageStatus = z.infer<typeof stageStatusSchema>;

const checkboxes: Record<StageStatus, string> = {
  PENDING: "[ ]",
  RUNNING: "[-]",
  AWAITING_APPROVAL: "[?]",
  REVISING: "[R]",
  SUCCEEDED: "[x]",
  SKIPPED: "[S]",
  // Upstream has no failed box: a failure halts the stage where it stood, in progress.
  FAILED: "[-]",
};

/** The aidlc-state.md checkbox for a stage state. */
export function stageCheckbox(status: StageStatus): string {
  return checkboxes[status];
}

export const gateStatuses = ["PENDING", "ANSWERED"] as const;

export const gateStatusSchema = z.enum(gateStatuses);

export type GateStatus = z.infer<typeof gateStatusSchema>;

export { laneStatusValues as laneStatuses } from "./lane.js";

export const waitKinds = ["PR", "TRACKER"] as const;

/** META. The workflow pin lives here, with the run, not on the session transcript. */
const executionHeaderObject = z.object({
  executionId: z.string().min(1),
  intentId: z.string().uuid(),
  status: executionStatusSchema,
  workflow: workflowPinSchema,
  /** Null only for rows opened before a scope was stored. */
  scopeId: z.string().min(1).nullable(),
  /** Null only for a run opened before a space snapshot was stored. */
  spaceId: z.string().uuid().nullable(),
  /** Null only for a run opened before a space snapshot was stored. */
  settings: runtimeSettingsSchema.nullable(),
});

export const executionHeaderSchema = executionHeaderObject.superRefine((value, ctx) => {
  if ((value.spaceId === null) !== (value.settings === null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A snapshot is the space and its settings together",
    });
  }
});

export type ExecutionHeader = z.infer<typeof executionHeaderSchema>;

export const executionOpenSchema = executionHeaderObject
  .omit({ status: true, scopeId: true, spaceId: true, settings: true })
  .extend({
    scopeId: z.string().min(1),
    spaceId: z.string().uuid(),
    settings: runtimeSettingsSchema,
  });

export type ExecutionOpen = z.infer<typeof executionOpenSchema>;

/** STAGE. One concrete stage invocation. */
export const stageStateSchema = z.object({
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  stageId: z.string().min(1),
  status: stageStatusSchema,
  attempt: z.number().int().positive(),
});

export type StageState = z.infer<typeof stageStateSchema>;

/** HUMAN. A suspended gate and its answer. */
export const gateStateSchema = z.object({
  executionId: z.string().min(1),
  gateId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  status: gateStatusSchema,
  answer: z.string().min(1).nullable(),
});

export type GateState = z.infer<typeof gateStateSchema>;

/** OUTPUT. One ordered agent-output chunk. */
export const executionOutputSchema = z.object({
  executionId: z.string().min(1),
  seq: z.number().int().positive(),
  stageInstanceId: z.string().min(1),
  body: z.string(),
});

export type ExecutionOutput = z.infer<typeof executionOutputSchema>;

export const executionEventSchema = z.object({
  executionId: z.string().min(1),
  seq: z.number().int().positive(),
  at: z.string().datetime(),
  type: z.string().min(1),
  payload: z.unknown(),
});

export type ExecutionEvent = z.infer<typeof executionEventSchema>;

/** SENSOR. One deterministic check after a stage. */
export const sensorRunSchema = stageSensorVerdictSchema.extend({
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
});

export type SensorRun = z.infer<typeof sensorRunSchema>;

/** One reviewer pass over a stage's artifact (see review.ts). */
export const stageReviewRecordSchema = z.object({
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  /** 1 for the first review of the stage; each review pass after a revision counts up. */
  iteration: z.number().int().positive(),
  reviewer: z.string().min(1),
  reviewClass: z.enum(["adversarial", "advisory"]),
  artifactType: z.string().min(1),
  artifactVersion: z.number().int().positive(),
  verdict: z.enum(["READY", "NOT-READY"]),
  ruleVerdict: z.enum(["READY", "NOT-READY"]),
  findings: z.array(reviewFindingSchema),
  prior: z.array(priorFindingSchema),
  summary: z.string(),
  body: z.string().max(60_000),
});

export type StageReviewRecord = z.infer<typeof stageReviewRecordSchema>;

export interface ExecutionStore {
  migrate(): Promise<void>;
  open(input: ExecutionOpen): Promise<ExecutionHeader>;
  get(executionId: string): Promise<ExecutionHeader | undefined>;
  setStatus(executionId: string, status: ExecutionStatus): Promise<void>;
  putStage(stage: StageState): Promise<void>;
  openGate(gate: Omit<GateState, "status" | "answer">): Promise<void>;
  answerGate(executionId: string, gateId: string, answer: string): Promise<void>;
  appendOutput(input: Omit<ExecutionOutput, "seq">): Promise<ExecutionOutput>;
  appendEvent(executionId: string, type: string, payload: unknown): Promise<ExecutionEvent>;
  events(executionId: string): Promise<ExecutionEvent[]>;
  /** First record wins. A retry with a different verdict is refused. */
  recordSensor(sensor: SensorRun): Promise<SensorRun>;
  sensors(executionId: string): Promise<SensorRun[]>;
  /** First record per stage and iteration wins. */
  recordReview(review: StageReviewRecord): Promise<StageReviewRecord>;
  reviews(executionId: string): Promise<StageReviewRecord[]>;

  /**
   * Questions a stage asked while it ran. Questions asked before the open round is answered join that
   * round; otherwise they open the next one. Past MAX_QUESTION_ROUNDS this refuses.
   */
  askQuestions(input: { executionId: string; stageInstanceId: string; revision: number; questions: readonly AskedQuestion[] }): Promise<StageQuestion[]>;
  questions(executionId: string): Promise<StageQuestion[]>;
  answerQuestions(input: {
    executionId: string;
    stageInstanceId: string;
    revision: number;
    round: number;
    answers: readonly { questionId: string; answer: string }[];
  }): Promise<void>;
  /** The CLI conversation files a parked stage resumes from. */
  saveCliSession(input: { executionId: string; stageInstanceId: string; cliSessionId: string; files: readonly { path: string; body: string }[] }): Promise<void>;
  cliSession(executionId: string, stageInstanceId: string): Promise<{ cliSessionId: string; files: { path: string; body: string }[] } | undefined>;
  stages(executionId: string): Promise<StageState[]>;
  gates(executionId: string): Promise<GateState[]>;
  /** Replaces the delivery record for this execution. */
  recordDelivery(executionId: string, record: DeliveryRecord): Promise<void>;
  delivery(executionId: string): Promise<DeliveryRecord>;
  /** Replaces the construction lanes for this execution. */
  recordLanes(executionId: string, lanes: readonly ConstructionLaneInput[]): Promise<void>;
  lanes(executionId: string): Promise<ConstructionLane[]>;
  /** Updates one lane (slice 32): its status, and the run, branch, and wave once it starts. */
  setLane(executionId: string, laneId: string, update: { status: ConstructionLane["status"]; runId?: string | null; branch?: string | null; wave?: number | null }): Promise<void>;
  /** Replaces the integration waits for this execution. */
  recordWaits(executionId: string, waits: readonly IntegrationWaitInput[]): Promise<void>;
  waits(executionId: string): Promise<IntegrationWait[]>;
  /** Moves one wait to a new status and schedules its next check (slice 26). */
  setWaitStatus?(input: { executionId: string; waitId: string; status: IntegrationWait["status"]; nextCheckAt: string | null }): Promise<void>;
  /** Open pull-request waits whose next check is due, oldest first, across every run. */
  dueWaits?(now: string, limit: number): Promise<IntegrationWait[]>;
  /** Replaces the execution metrics for this execution. */
  recordMetrics(executionId: string, metrics: readonly ExecutionMetricInput[]): Promise<void>;
  metrics(executionId: string): Promise<ExecutionMetric[]>;
  /** One MCP tool call an agent made in a stage (slice 22's graph-read audit). Never holds written content. */
  recordMcpCall?(input: McpCallInput): Promise<void>;
  mcpCalls?(executionId: string): Promise<McpCallRecord[]>;
}

export type McpCallInput = {
  executionId: string;
  stageInstanceId: string;
  tool: string;
  target: string | null;
  ok: boolean;
  ms: number;
};

export type McpCallRecord = McpCallInput & { at: string };
