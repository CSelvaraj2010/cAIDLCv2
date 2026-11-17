import { pool } from "@/lib/db"
import { artifactsOf, type Artifact } from "@/lib/session"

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
  attempt: number
  start: number
  end: number | null
  waits: Wait[]
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  costUsd: number | null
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
  totals: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number | null; agentMs: number; waitMs: number }
}

type EventRow = { at: Date; type: string; payload: Record<string, unknown> }

const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : 0)

/** Stage spans, human waits, usage, and sensor verdicts for one run, from its event log. */
export async function observabilityOf(runId: string): Promise<Observability> {
  const [events, sensorRows] = await Promise.all([
    pool().query<EventRow>(
      `select at, type, payload from execution_events
       where execution_id = $1 and type in (
         'stage-started', 'stage-completed', 'stage-failed', 'stage-usage',
         'pause-opened', 'pause-answered', 'gate-opened', 'gate-answered', 'workflow-completed'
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
  let end: number | null = null
  for (const event of events.rows) {
    const at = event.at.getTime()
    const id = typeof event.payload.stageInstanceId === "string" ? event.payload.stageInstanceId : undefined
    const stage = id ? stages.get(id) : undefined
    switch (event.type) {
      case "stage-started": {
        if (!id) break
        const stageId = String(event.payload.stageId ?? id.split(":").pop())
        // A retry restarts the span but keeps the earlier waits and usage.
        const previous = stages.get(id)
        stages.set(id, {
          stageId,
          stageInstanceId: id,
          attempt: num(event.payload.attempt) || 1,
          start: previous?.start ?? at,
          end: null,
          waits: previous?.waits ?? [],
          inputTokens: previous?.inputTokens ?? 0,
          outputTokens: previous?.outputTokens ?? 0,
          cacheReadTokens: previous?.cacheReadTokens ?? 0,
          costUsd: previous?.costUsd ?? null,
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
      case "stage-usage": {
        if (!stage) break
        const usage = (event.payload.usage ?? {}) as Record<string, unknown>
        stage.inputTokens += num(usage.inputTokens)
        stage.outputTokens += num(usage.outputTokens)
        stage.cacheReadTokens += num(usage.cacheReadTokens)
        if (typeof usage.costUsd === "number") stage.costUsd = (stage.costUsd ?? 0) + usage.costUsd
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
      agentMs: traces.reduce((sum, trace) => sum + (trace.durationMs ?? 0), 0),
      waitMs: traces.flatMap((trace) => trace.waits).reduce((sum, wait) => sum + ((wait.to ?? now) - wait.from), 0),
    },
  }
}
