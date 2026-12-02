import "server-only"

import { upstreamEvent, upstreamEvents, type UpstreamCategory } from "@caidlc/core"
import { pool } from "@/lib/db"
import { discussions, personNames } from "@/lib/discussions"
import { graphOf, type GraphNode } from "@/lib/observe"
import { eventDetail, phaseChecksOf } from "@/lib/session"

/** One recorded event as the Audit tab shows it: its upstream name and a short, redacted detail. */
export type AuditEvent = {
  seq: number
  at: string
  type: string
  upstream: string | null
  category: UpstreamCategory | "Platform" | "Discussion"
  detail: string
}

export type ToolUse = { tool: string; calls: number; failed: number; ms: number; writes: boolean }

export type StageReads = {
  stageId: string
  /** Reviewer calls are kept apart from the stage's own. */
  reviewer: boolean
  calls: number
  tools: ToolUse[]
  /** What the stage read, by target, most read first. */
  targets: { target: string; calls: number }[]
}

export type ContractRow = { stageId: string; sensorId: string; verdict: string; severity: string; detail: string }

export type Audit = {
  runtime: {
    engineVersion: number | null
    workflow: string | null
    scopeId: string | null
    settings: Record<string, unknown> | null
    branch: string | null
    startedBy: string | null
    restartOf: string | null
  }
  events: AuditEvent[]
  categories: { category: AuditEvent["category"]; count: number }[]
  reads: StageReads[]
  readTotals: { calls: number; reads: number; writes: number; failed: number }
  derivation: { nodes: GraphNode[]; empty: GraphNode[]; edges: number }
  contract: ContractRow[]
  coverage: Awaited<ReturnType<typeof phaseChecksOf>>
}

/** Tools that change the record. Everything else an agent calls only reads. */
const WRITING = /^(create|update|link|record|stage|ask|propose)_/

/** Payload keys never shown on the Audit tab: bodies, prompts, answers, and anything that could hold a key. */
const SECRET_KEYS = new Set(["body", "content", "prompt", "answer", "answers", "token", "value", "text", "feedback", "guidance"])

function shortStage(stageInstanceId: string, runId: string): { stageId: string; reviewer: boolean } {
  const local = stageInstanceId.startsWith(`${runId}:`) ? stageInstanceId.slice(runId.length + 1) : stageInstanceId
  const [stageId, review] = local.split("~review")
  return { stageId: stageId ?? local, reviewer: review !== undefined }
}

/**
 * A short line for an event with no curated detail: its scalar fields, with bodies and anything secret-shaped
 * left out, so the audit never repeats what an agent or a person wrote.
 */
export function redactedDetail(type: string, payload: Record<string, unknown>): string {
  const curated = eventDetail(type, payload)
  if (curated) return curated
  return Object.entries(payload)
    .filter(([key, value]) => !SECRET_KEYS.has(key) && (typeof value === "string" || typeof value === "number" || typeof value === "boolean"))
    .slice(0, 4)
    .map(([key, value]) => `${key}=${String(value).slice(0, 60)}`)
    .join(" ")
}

/** Everything the Audit tab shows for one run. Read-only; nothing here changes a record. */
export async function auditOf(runId: string, stagePhase: Map<string, string>): Promise<Audit> {
  const [events, header, calls, sensors, coverage, graph] = await Promise.all([
    pool().query<{ seq: number; at: Date; type: string; payload: Record<string, unknown> }>(
      "select seq, at, type, payload from execution_events where execution_id = $1 order by seq",
      [runId],
    ),
    pool().query<{ scope_id: string | null; cli: string | null; model: string | null; park_release_seconds: number | null; parallelism: number | null; pr_strategy: string | null; automation: unknown }>(
      "select scope_id, cli, model, park_release_seconds, parallelism, pr_strategy, automation from executions where id = $1",
      [runId],
    ),
    pool()
      .query<{ stage_instance_id: string; tool: string; target: string | null; ok: boolean; ms: number }>(
        "select stage_instance_id, tool, target, ok, ms from execution_mcp_calls where execution_id = $1 order by id",
        [runId],
      )
      .catch(() => ({ rows: [] as { stage_instance_id: string; tool: string; target: string | null; ok: boolean; ms: number }[] })),
    pool().query<{ stage_instance_id: string; sensor_id: string; verdict: string; severity: string; detail: string }>(
      "select stage_instance_id, sensor_id, verdict, severity, detail from execution_sensors where execution_id = $1 order by stage_instance_id, sensor_id",
      [runId],
    ),
    phaseChecksOf(runId),
    graphOf(runId, stagePhase),
  ])
  const discussed = await discussionAudit(runId)

  const audited: AuditEvent[] = events.rows.map((row) => {
    const named = upstreamEvent(row.type, row.payload)
    return {
      seq: Number(row.seq),
      at: row.at.toISOString(),
      type: row.type,
      upstream: named?.name ?? null,
      category: named?.category ?? "Platform",
      detail: redactedDetail(row.type, row.payload ?? {}),
    }
  })
  // Discussion changes (slice 47): resolve, reopen, redact and Quorum asks, by time among the run's events.
  audited.push(...discussed)
  audited.sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq)
  const order = [...(Object.keys(upstreamEvents) as UpstreamCategory[]), "Platform" as const, "Discussion" as const]
  const categories = order
    .map((category) => ({ category, count: audited.filter((event) => event.category === category).length }))
    .filter((item) => item.count > 0)

  const pinned = events.rows.find((row) => row.type === "workflow-pinned")?.payload
  const opened = events.rows.find((row) => row.type === "branch-opened")?.payload
  const restarted = events.rows.find((row) => row.type === "restarted-from")?.payload
  const auto = events.rows.find((row) => row.type === "auto-started")?.payload
  const row = header.rows[0]

  const byStage = new Map<string, StageReads>()
  for (const call of calls.rows) {
    const { stageId, reviewer } = shortStage(call.stage_instance_id, runId)
    const key = `${stageId}${reviewer ? "~review" : ""}`
    const entry = byStage.get(key) ?? { stageId, reviewer, calls: 0, tools: [], targets: [] }
    entry.calls += 1
    const tool = entry.tools.find((item) => item.tool === call.tool) ?? { tool: call.tool, calls: 0, failed: 0, ms: 0, writes: WRITING.test(call.tool) }
    if (!entry.tools.includes(tool)) entry.tools.push(tool)
    tool.calls += 1
    tool.ms += call.ms
    if (!call.ok) tool.failed += 1
    if (call.target && !tool.writes) {
      const target = entry.targets.find((item) => item.target === call.target)
      if (target) target.calls += 1
      else entry.targets.push({ target: call.target, calls: 1 })
    }
    byStage.set(key, entry)
  }
  const reads = [...byStage.values()].map((entry) => ({
    ...entry,
    tools: entry.tools.sort((left, right) => right.calls - left.calls),
    targets: entry.targets.sort((left, right) => right.calls - left.calls).slice(0, 12),
  }))
  const writes = calls.rows.filter((call) => WRITING.test(call.tool)).length

  return {
    runtime: {
      engineVersion: typeof pinned?.engineVersion === "number" ? pinned.engineVersion : null,
      workflow: pinned ? `${String(pinned.owner)} ${String(pinned.workflowId)} v${String(pinned.version)}` : null,
      scopeId: row?.scope_id ?? null,
      settings: row
        ? {
            cli: row.cli,
            model: row.model,
            parkReleaseSeconds: row.park_release_seconds,
            parallelism: row.parallelism,
            prStrategy: row.pr_strategy,
            automation: row.automation,
          }
        : null,
      branch: typeof opened?.branch === "string" ? opened.branch : null,
      startedBy: typeof auto?.startedBy === "string" ? `${auto.startedBy} (Auto-start)` : null,
      restartOf: typeof restarted?.of === "string" ? restarted.of : null,
    },
    events: audited,
    categories,
    reads,
    readTotals: {
      calls: calls.rows.length,
      reads: calls.rows.length - writes,
      writes,
      failed: calls.rows.filter((call) => !call.ok).length,
    },
    derivation: {
      nodes: graph.nodes,
      // A stage summary is prose with no headings; only a typed document is expected to split into sections.
      empty: graph.nodes.filter((node) => node.type !== null && node.sections === 0),
      edges: graph.edges.length,
    },
    contract: sensors.rows.map((sensor) => ({
      stageId: shortStage(sensor.stage_instance_id, runId).stageId,
      sensorId: sensor.sensor_id,
      verdict: sensor.verdict,
      severity: sensor.severity,
      detail: sensor.detail,
    })),
    coverage,
  }
}

const discussionVerb: Record<string, string> = {
  resolved: "resolved",
  reopened: "reopened",
  redacted: "redacted a message in",
  "quorum-asked": "asked Quorum in",
  "quorum-answered": "answered in",
  "quorum-failed": "did not answer in",
}

/** The run's discussion trail as audit rows, numbered after its events. Never carries message words. */
async function discussionAudit(runId: string): Promise<AuditEvent[]> {
  try {
    const store = await discussions()
    const events = (await store.events?.(runId)) ?? []
    if (events.length === 0) return []
    const names = await personNames(events.map((event) => event.by))
    // Anyone not on record as a person (the local operator) by the name they posted under.
    const authors = await pool().query<{ author_id: string; author_name: string }>(
      "select distinct on (author_id) author_id, author_name from discussion_messages where execution_id = $1 order by author_id, seq desc",
      [runId],
    )
    for (const row of authors.rows) if (!names.has(row.author_id)) names.set(row.author_id, row.author_name)
    const name = (id: string) => names.get(id) ?? "a member"
    return events.map((event, index) => ({
      seq: 1_000_000 + index,
      at: event.at,
      type: `discussion-${event.kind}`,
      upstream: null,
      category: "Discussion" as const,
      detail: `${name(event.by)} ${discussionVerb[event.kind] ?? event.kind} "${event.threadTitle}"${event.detail ? ` (${event.detail})` : ""}`,
    }))
  } catch {
    return []
  }
}
