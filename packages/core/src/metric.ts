import { z } from "zod";

const stageIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const startedSchema = z.object({
  stageInstanceId: z.string().min(1),
  stageId: stageIdSchema,
  /** A revision starts the stage again as the next attempt. Older events carry 1 or nothing. */
  attempt: z.number().int().positive().optional(),
});
const finishedSchema = z.object({
  stageInstanceId: z.string().min(1),
});

/** Metric names. Durations and token counts are integers; cost is US dollars. */
export const metricNames = ["duration_ms", "input_tokens", "output_tokens", "cache_read_tokens", "cost_usd"] as const;

const metricPrefix: Record<(typeof metricNames)[number], string> = {
  duration_ms: "duration",
  input_tokens: "input-tokens",
  output_tokens: "output-tokens",
  cache_read_tokens: "cache-read-tokens",
  cost_usd: "cost",
};

const executionMetricObject = z.object({
  executionId: z.string().min(1),
  metricId: z
    .string()
    // A lane stage's metrics name its unit: `duration:code-generation--billing-api` (ADR 0005).
    .regex(/^(?:duration|input-tokens|output-tokens|cache-read-tokens|cost)(?::[a-z0-9]+(?:-[a-z0-9]+)*(?:--[a-z0-9]+(?:-[a-z0-9]+)*)?)?$/),
  name: z.enum(metricNames),
  value: z.number().nonnegative(),
  at: z.string().datetime(),
  stageInstanceId: z.string().min(1).nullable(),
});

export const executionMetricSchema = executionMetricObject.superRefine((value, ctx) => {
  if (!value.metricId.startsWith(metricPrefix[value.name])) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "A metric id starts with its name" });
  }
  if (value.name !== "cost_usd" && !Number.isInteger(value.value)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Only cost may be fractional" });
  }
  const namesStage = value.metricId.includes(":");
  if (namesStage === (value.stageInstanceId === null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "A stage duration names its stage",
    });
  }
});

export type ExecutionMetric = z.infer<typeof executionMetricSchema>;

export type ExecutionMetricInput = Omit<ExecutionMetric, "executionId">;

type CollectedEvent = { type: string; at: string; payload?: unknown };

const usageSchema = z.object({
  stageInstanceId: z.string().min(1),
  stageId: stageIdSchema,
  usage: z
    .object({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      cacheReadTokens: z.number().int().nonnegative(),
      costUsd: z.number().nonnegative().nullable(),
    })
    .nullable(),
});

/**
 * One duration for each finished stage, then the total of those durations.
 * A start or finish that does not pair is refused. A revision starts the stage again as a later
 * attempt; its duration and usage add to the stage's. Starting the same attempt twice is refused.
 * Each stage-usage event adds that stage's tokens and, when the CLI reports it, its cost, then their totals.
 * A stage that reported no usage adds nothing, so a total covers only the stages that reported.
 */
export function executionMetrics(events: readonly CollectedEvent[]): ExecutionMetricInput[] {
  const open = new Map<string, { stageId: string; at: string; attempt: number }>();
  const finished = new Map<string, string>();
  const attempts = new Map<string, number>();
  const metrics: ExecutionMetricInput[] = [];
  for (const event of events) {
    if (event.type === "stage-started") {
      const started = readStarted(event.payload);
      const attempt = started.attempt ?? 1;
      const previous = attempts.get(started.stageInstanceId);
      if (open.has(started.stageInstanceId) || (previous !== undefined && attempt <= previous)) {
        throw new Error(`Stage ${started.stageId} started twice`);
      }
      attempts.set(started.stageInstanceId, attempt);
      finished.delete(started.stageInstanceId);
      open.set(started.stageInstanceId, { stageId: started.stageId, at: readAt(event.at, started.stageId), attempt });
      continue;
    }
    if (event.type !== "stage-finished") continue;
    const instanceId = readFinished(event.payload);
    const start = open.get(instanceId);
    if (!start) {
      const stageId = finished.get(instanceId);
      if (stageId) throw new Error(`Stage ${stageId} finished twice`);
      throw new Error("Stage finish has no start");
    }
    const at = readAt(event.at, start.stageId);
    const value = elapsed(start.at, at, start.stageId);
    // A construction lane's stage instance is `<run>:<stage>--<unit>` (ADR 0005): each lane stage has its own duration.
    const scoped = instanceId.slice(instanceId.indexOf(":") + 1);
    const metricId = scoped.startsWith(`${start.stageId}--`) ? `duration:${scoped}` : `duration:${start.stageId}`;
    const earlier = metrics.find((metric) => metric.metricId === metricId);
    if (earlier && start.attempt === 1) {
      throw new Error(`Stage ${start.stageId} has two durations`);
    }
    if (earlier) {
      earlier.value += value;
      earlier.at = at;
      open.delete(instanceId);
      finished.set(instanceId, start.stageId);
      continue;
    }
    metrics.push({
      metricId,
      name: "duration_ms",
      value,
      at,
      stageInstanceId: instanceId,
    });
    open.delete(instanceId);
    finished.set(instanceId, start.stageId);
  }
  for (const start of open.values()) {
    throw new Error(`Stage ${start.stageId} has no finish`);
  }
  const durations = [...metrics];
  const last = durations[durations.length - 1];
  if (last) {
    metrics.push({
      metricId: "duration",
      name: "duration_ms",
      value: durations.reduce((sum, metric) => sum + metric.value, 0),
      at: last.at,
      stageInstanceId: null,
    });
  }
  const totals = new Map<(typeof metricNames)[number], { value: number; at: string }>();
  for (const event of events) {
    if (event.type !== "stage-usage") continue;
    const parsed = usageSchema.safeParse(event.payload);
    if (!parsed.success) throw new Error("Stage usage is not readable");
    const { stageId, stageInstanceId, usage } = parsed.data;
    if (!usage) continue;
    const at = readAt(event.at, stageId);
    const values: [(typeof metricNames)[number], number | null][] = [
      ["input_tokens", usage.inputTokens],
      ["output_tokens", usage.outputTokens],
      ["cache_read_tokens", usage.cacheReadTokens],
      ["cost_usd", usage.costUsd],
    ];
    for (const [name, value] of values) {
      if (value === null) continue;
      // A lane's stage usage is its own (ADR 0005), like its duration.
      const scoped = stageInstanceId.slice(stageInstanceId.indexOf(":") + 1);
      const metricId = scoped.startsWith(`${stageId}--`) ? `${metricPrefix[name]}:${scoped}` : `${metricPrefix[name]}:${stageId}`;
      const earlier = metrics.find((metric) => metric.metricId === metricId);
      if (earlier && (attempts.get(stageInstanceId) ?? 1) === 1) {
        throw new Error(`Stage ${stageId} reported usage twice`);
      }
      // A revised stage reports usage once per attempt; the stage's figure is their sum.
      if (earlier) {
        earlier.value += value;
        earlier.at = at;
      } else {
        metrics.push({ metricId, name, value, at, stageInstanceId });
      }
      const total = totals.get(name);
      totals.set(name, { value: (total?.value ?? 0) + value, at });
    }
  }
  for (const [name, total] of totals) {
    metrics.push({ metricId: metricPrefix[name], name, value: total.value, at: total.at, stageInstanceId: null });
  }
  return metrics.map((metric) => {
    const parsed = executionMetricSchema.parse({ ...metric, executionId: "collected" });
    return {
      metricId: parsed.metricId,
      name: parsed.name,
      value: parsed.value,
      at: parsed.at,
      stageInstanceId: parsed.stageInstanceId,
    };
  });
}

function readStarted(payload: unknown): { stageInstanceId: string; stageId: string; attempt?: number } {
  const parsed = startedSchema.safeParse(payload);
  if (!parsed.success) throw new Error("Stage start is not readable");
  return parsed.data;
}

function readFinished(payload: unknown): string {
  const parsed = finishedSchema.safeParse(payload);
  if (!parsed.success) throw new Error("Stage finish is not readable");
  return parsed.data.stageInstanceId;
}

function readAt(at: string, stageId: string): string {
  const parsed = z.string().datetime().safeParse(at);
  if (!parsed.success) throw new Error(`Stage ${stageId} duration is not readable`);
  return parsed.data;
}

function elapsed(startAt: string, finishAt: string, stageId: string): number {
  const start = Date.parse(startAt);
  const finish = Date.parse(finishAt);
  if (!Number.isFinite(start) || !Number.isFinite(finish)) {
    throw new Error(`Stage ${stageId} duration is not readable`);
  }
  if (finish < start) throw new Error(`Stage ${stageId} finished before it started`);
  return finish - start;
}
