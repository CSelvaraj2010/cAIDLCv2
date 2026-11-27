import { pool } from "@/lib/db"
import { artifactsOf, laneUnit, type Artifact } from "@/lib/session"

/* ------------------------------------------------------------------ Graph */

export type GraphNode = Artifact & { sections: number; items: number }
export type GraphEdge = { source: string; target: string; label: string }

/** Edge labels drawn on the Graph view; HAS_SECTION and HAS_ITEM are counted on the node instead. */
export const DRAWN_EDGES = ["DERIVED_FROM", "CONSUMES", "PRODUCES", "RELATES_TO", "CITES", "COVERS"] as const

/** The intent's current artifacts and the relations between them, from @caidlc/graph's tables. */
export async function graphOf(runId: string, stagePhase: Map<string, string>): Promise<{ nodes: GraphNode[]; edges: GraphEdge[] }> {
  const artifacts = (await artifactsOf(runId, stagePhase)).filter((artifact) => !artifact.superseded)
  const ids = new Set(artifacts.map((artifact) => artifact.id))
  const result = await pool().query<{ source_kind: string; source_slug: string; label: string; target_kind: string; target_slug: string }>(
    `select e.source_kind, e.source_slug, e.label, e.target_kind, e.target_slug
     from graph_edges e join executions x on x.intent_id = e.intent_id
     where x.id = $1 and e.superseded_at is null`,
    [runId],
  )
  const sections = new Map<string, number>()
  const items = new Map<string, number>()
  const edges: GraphEdge[] = []
  const seen = new Set<string>()
  for (const row of result.rows) {
    if (row.label === "HAS_SECTION") sections.set(row.source_slug, (sections.get(row.source_slug) ?? 0) + 1)
    else if (row.label === "HAS_ITEM") items.set(row.source_slug, (items.get(row.source_slug) ?? 0) + 1)
    else if (row.source_kind === "artifact" && row.target_kind === "artifact" && ids.has(row.source_slug) && ids.has(row.target_slug)) {
      const key = `${row.source_slug}>${row.label}>${row.target_slug}`
      if (!seen.has(key)) {
        seen.add(key)
        edges.push({ source: row.source_slug, target: row.target_slug, label: row.label })
      }
    }
  }
  const nodes = artifacts.map((artifact) => ({
    ...artifact,
    sections: sections.get(artifact.id) ?? 0,
    items: items.get(artifact.id) ?? 0,
  }))
  return { nodes, edges }
}

/* ---------------------------------------------------------- Observability */

export type Wait = { gateId: string; kind: string; from: number; to: number | null }

export type StageTrace = {
  stageId: string
  stageInstanceId: string
  /** The unit a construction lane ran this stage for, or null (slice 32). */
  unit: string | null
  attempt: number
  start: number
  end: number | null
  waits: Wait[]
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  costUsd: number | null
  /** What the stage's reviewers spent, also counted in costUsd and the tokens. */
  reviewCostUsd: number | null
  reviewTokens: number
  /** Agent calls (stage, answer rounds, reviews) whose cost the CLI did not report. */
  unknownCostCalls: number
  /** Attempts that failed and were held (stage-failed gates). */
  failedAttempts: number
  durationMs: number | null
  cli: string | null
  model: string | null
}

export type SensorCell = { verdict: "passed" | "failed" | "could_not_run"; severity: "advisory" | "blocking"; detail: string }

export type Observability = {
  start: number | null
  end: number | null
  stages: StageTrace[]
  sensors: string[]
  matrix: Map<string, Map<string, SensorCell>>
  totals: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    costUsd: number | null
    reviewCostUsd: number | null
    unknownCostCalls: number
    usageCalls: number
    agentMs: number
    waitMs: number
  }
}

type EventRow = { at: Date; type: string; payload: Record<string, unknown> }

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0)

/** Stage spans, human waits, usage, and sensor verdicts for one run, from its event log. */
export async function observabilityOf(runId: string): Promise<Observability> {
  const [events, sensorRows] = await Promise.all([
    pool().query<EventRow>(
      `select at, type, payload from execution_events
       where execution_id = $1 and type in (
         'stage-started', 'stage-completed', 'stage-failed', 'stage-usage', 'stage-attempt-failed',
         'pause-opened', 'pause-answered', 'gate-opened', 'gate-answered', 'workflow-completed', 'run-cancelled'
       ) order by seq`,
      [runId],
    ),
    pool().query<{ stage_instance_id: string; sensor_id: string; verdict: SensorCell["verdict"]; severity: SensorCell["severity"]; detail: string }>(
      `select stage_instance_id, sensor_id, verdict, severity, detail from execution_sensors where execution_id = $1`,
      [runId],
    ),
  ])
  const durations = await pool().query<{ stage_instance_id: string; value: number }>(
    `select stage_instance_id, value from execution_metrics where execution_id = $1 and name = 'duration_ms'`,
    [runId],
  )
  const durationOf = new Map(durations.rows.map((row) => [row.stage_instance_id, row.value]))

  const stages = new Map<string, StageTrace>()
  const openWaits = new Map<string, Wait>()
  let usageCalls = 0
  let end: number | null = null
  for (const event of events.rows) {
    const at = event.at.getTime()
    const id = typeof event.payload.stageInstanceId === "string" ? event.payload.stageInstanceId : undefined
    // A reviewer's usage is recorded as <stage>~reviewN; it belongs to its stage.
    const stage = id ? stages.get(id.split("~review")[0] ?? id) : undefined
    switch (event.type) {
      case "stage-started": {
        if (!id) break
        const stageId = String(event.payload.stageId ?? id.split(":").pop())
        // A retry restarts the span but keeps the earlier waits and usage.
        const previous = stages.get(id)
        stages.set(id, {
          stageId,
          stageInstanceId: id,
          unit: laneUnit(id, stageId),
          attempt: num(event.payload.attempt) || 1,
          start: previous?.start ?? at,
          end: null,
          waits: previous?.waits ?? [],
          inputTokens: previous?.inputTokens ?? 0,
          outputTokens: previous?.outputTokens ?? 0,
          cacheReadTokens: previous?.cacheReadTokens ?? 0,
          costUsd: previous?.costUsd ?? null,
          reviewCostUsd: previous?.reviewCostUsd ?? null,
          reviewTokens: previous?.reviewTokens ?? 0,
          unknownCostCalls: previous?.unknownCostCalls ?? 0,
          failedAttempts: previous?.failedAttempts ?? 0,
          durationMs: durationOf.get(id) ?? null,
          cli: previous?.cli ?? null,
          model: previous?.model ?? null,
        })
        break
      }
      case "stage-completed":
      case "stage-failed":
        if (stage) stage.end = at
        break
      case "stage-attempt-failed":
        if (stage) stage.failedAttempts += 1
        break
      case "stage-usage": {
        if (!stage) break
        usageCalls += 1
        const usage = (event.payload.usage ?? {}) as Record<string, unknown>
        stage.inputTokens += num(usage.inputTokens)
        stage.outputTokens += num(usage.outputTokens)
        stage.cacheReadTokens += num(usage.cacheReadTokens)
        if (typeof usage.costUsd === "number") stage.costUsd = (stage.costUsd ?? 0) + usage.costUsd
        else stage.unknownCostCalls += 1
        if (event.payload.review === true) {
          stage.reviewTokens += num(usage.inputTokens) + num(usage.outputTokens)
          if (typeof usage.costUsd === "number") stage.reviewCostUsd = (stage.reviewCostUsd ?? 0) + usage.costUsd
          break
        }
        stage.cli = typeof event.payload.cli === "string" ? event.payload.cli : stage.cli
        stage.model = typeof event.payload.model === "string" ? event.payload.model : stage.model
        break
      }
      case "pause-opened":
      case "gate-opened": {
        const gateId = String(event.payload.gateId ?? "")
        const wait: Wait = { gateId, kind: String(event.payload.kind ?? gateId.split(":")[0] ?? "gate"), from: at, to: null }
        openWaits.set(gateId, wait)
        const owner = stage ?? [...stages.values()].at(-1)
        owner?.waits.push(wait)
        break
      }
      case "pause-answered":
      case "gate-answered": {
        const wait = openWaits.get(String(event.payload.gateId ?? ""))
        if (wait) wait.to = at
        break
      }
      case "workflow-completed":
        end = at
        break
      case "run-cancelled":
        // A cancelled run stops the clock: its open wait and any running stage end here.
        end = at
        for (const wait of openWaits.values()) if (wait.to === null) wait.to = at
        for (const trace of stages.values()) if (trace.end === null) trace.end = at
        break
    }
  }

  const traces = [...stages.values()]
  const start = traces.length > 0 ? Math.min(...traces.map((trace) => trace.start)) : null
  if (end === null && traces.every((trace) => trace.end !== null) && traces.length > 0) {
    end = Math.max(...traces.map((trace) => trace.end ?? 0))
  }

  const matrix = new Map<string, Map<string, SensorCell>>()
  const sensorIds = new Set<string>()
  for (const row of sensorRows.rows) {
    sensorIds.add(row.sensor_id)
    const cells = matrix.get(row.stage_instance_id) ?? new Map<string, SensorCell>()
    cells.set(row.sensor_id, { verdict: row.verdict, severity: row.severity, detail: row.detail })
    matrix.set(row.stage_instance_id, cells)
  }

  const now = Date.now()
  const costs = traces.map((trace) => trace.costUsd).filter((cost): cost is number => cost !== null)
  const reviewCosts = traces.map((trace) => trace.reviewCostUsd).filter((cost): cost is number => cost !== null)
  return {
    start,
    end,
    stages: traces,
    sensors: [...sensorIds].sort(),
    matrix,
    totals: {
      inputTokens: traces.reduce((sum, trace) => sum + trace.inputTokens, 0),
      outputTokens: traces.reduce((sum, trace) => sum + trace.outputTokens, 0),
      cacheReadTokens: traces.reduce((sum, trace) => sum + trace.cacheReadTokens, 0),
      costUsd: costs.length > 0 ? costs.reduce((sum, cost) => sum + cost, 0) : null,
      reviewCostUsd: reviewCosts.length > 0 ? reviewCosts.reduce((sum, cost) => sum + cost, 0) : null,
      unknownCostCalls: traces.reduce((sum, trace) => sum + trace.unknownCostCalls, 0),
      usageCalls,
      // Recorded durations arrive when the run ends; until then a stage's agent time is its span less its waits.
      agentMs: traces.reduce((sum, trace) => {
        if (trace.durationMs !== null) return sum + trace.durationMs
        const waited = trace.waits.reduce((total, wait) => total + ((wait.to ?? now) - wait.from), 0)
        return sum + Math.max(0, (trace.end ?? now) - trace.start - waited)
      }, 0),
      waitMs: traces.flatMap((trace) => trace.waits).reduce((sum, wait) => sum + ((wait.to ?? now) - wait.from), 0),
    },
  }
}

/* ---------------------------------------------------------- Restart chain */

export type ChainRun = { runId: string; fromStage: string | null; status: string; costUsd: number | null; unknownCostCalls: number; current: boolean }

/**
 * Every run of this intent's restart chain (ADR 0008), oldest first, with what each spent. The intent's
 * cost is their sum: a restart does not make the earlier run's spend disappear.
 */
export async function restartChainOf(runId: string): Promise<{ runs: ChainRun[]; costUsd: number | null; unknownCostCalls: number }> {
  const result = await pool().query<{ id: string; status: string; of: string | null; from_stage: string | null }>(
    `with recursive back(id) as (
       select $1::text
       union
       select e.payload->>'of' from execution_events e join back b on e.execution_id = b.id where e.type = 'restarted-from'
     ), forward(id) as (
       select $1::text
       union
       select e.payload->>'as' from execution_events e join forward f on e.execution_id = f.id where e.type = 'run-restarted'
     )
     select x.id, x.status,
       (select payload->>'of' from execution_events where execution_id = x.id and type = 'restarted-from' limit 1) as of,
       (select payload->>'fromStage' from execution_events where execution_id = x.id and type = 'restarted-from' limit 1) as from_stage
     from executions x
     where x.id in (select id from back union select id from forward)
     order by x.started_at`,
    [runId],
  )
  if (result.rows.length <= 1) return { runs: [], costUsd: null, unknownCostCalls: 0 }
  const usage = await pool().query<{ execution_id: string; cost: number | null; unknown: number }>(
    `select execution_id,
       sum((payload->'usage'->>'costUsd')::float) as cost,
       count(*) filter (where jsonb_typeof(payload->'usage'->'costUsd') is distinct from 'number')::int as unknown
     from execution_events
     where type = 'stage-usage' and execution_id = any($1::text[])
     group by execution_id`,
    [result.rows.map((row) => row.id)],
  )
  const spent = new Map(usage.rows.map((row) => [row.execution_id, row]))
  const runs = result.rows.map((row) => ({
    runId: row.id,
    fromStage: row.from_stage,
    status: row.status,
    costUsd: spent.get(row.id)?.cost ?? null,
    unknownCostCalls: spent.get(row.id)?.unknown ?? 0,
    current: row.id === runId,
  }))
  const known = runs.map((run) => run.costUsd).filter((cost): cost is number => cost !== null)
  return {
    runs,
    costUsd: known.length > 0 ? known.reduce((sum, cost) => sum + cost, 0) : null,
    unknownCostCalls: runs.reduce((sum, run) => sum + run.unknownCostCalls, 0),
  }
}
