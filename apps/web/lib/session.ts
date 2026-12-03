import "server-only"
import type { PhaseCheckView } from "@/components/session/phase-check-card"
import type { ReviewView } from "@/components/session/review-card"

import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { promisify } from "node:util"
import { SYSTEM_WORKFLOW_ID, catalogOwnerSchema, phaseName, stageCheckbox, upstreamEvent, type StageStatus } from "@caidlc/core"
import { catalog } from "@/lib/catalog"
import { pool } from "@/lib/db"
import { gateLabel, titleOf, type IntentStatus } from "@/lib/runs"

const exec = promisify(execFile)

export type SessionHeader = {
  runId: string
  spaceId: string
  title: string
  text: string
  status: IntentStatus
  rawStatus: string
  scopeId: string | null
  cli: string | null
  model: string | null
  startedAt: string
}

export type StageRow = {
  stageInstanceId: string
  stageId: string
  /** The instance without the run prefix: the stage id, or `<stage>--<lane>` for a lane stage. Selects it in the URL. */
  key: string
  phaseId: string
  status: StageStatus
  checkbox: string
  attempt: number
  /** The unit a construction lane ran this stage for (slice 32), shown beside the stage id. */
  unit: string | null
  /** Turned off at plan approval (Reshape) and not reached yet: shown skipped before the run records it. */
  reshaped: boolean
}

export type PhaseChip = { phaseId: string; label: string; done: number; total: number; state: "done" | "active" | "pending" | "skipped" }

export type StreamItem =
  | { kind: "text"; text: string }
  | { kind: "tool"; name: string; summary: string }
  | { kind: "result"; text: string; ok: boolean }
  | { kind: "raw"; text: string }

export type Artifact = {
  id: string
  key: string
  title: string
  type: string | null
  producer: string | null
  phaseId: string | null
  version: number
  superseded: boolean
  body: string
}

export type TimelineEntry = { seq: number; at: string; type: string; upstream: string | null; detail: string }

export type StageDetail = {
  stageId: string
  status: StageStatus | null
  attempt: number | null
  durationMs: number | null
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; costUsd: number | null } | null
  sensors: { sensorId: string; verdict: string; severity: string }[]
  gates: { gateId: string; kind: string; status: string; answer: string | null }[]
  commit: { commit: string | null; changes: { status: string; path: string }[] } | null
}

const phaseLabels: Record<string, string> = {
  initialization: "Initialization",
  ideation: "Ideation",
  inception: "Inception",
  construction: "Construction",
  operation: "Operation",
}

function intentStatus(status: string, pendingGate: boolean): IntentStatus {
  if (status === "DRAFT" || status === "CREATED") return "Draft"
  if (status === "SUCCEEDED") return "Completed"
  if (status === "FAILED") return "Failed"
  if (status === "CANCELLED") return "Cancelled"
  if (status === "WAITING" || pendingGate) return "Waiting for input"
  return "Running"
}

export async function sessionHeader(runId: string): Promise<SessionHeader | undefined> {
  const result = await pool().query<{
    id: string
    space_id: string | null
    status: string
    scope_id: string | null
    cli: string | null
    model: string | null
    started_at: Date
    text: string | null
    pending: boolean
  }>(
    `select x.id, x.space_id, x.status, x.scope_id, x.cli, x.model, x.started_at,
       (select payload->>'text' from events e where e.session_id = x.intent_id and e.type = 'user' order by seq limit 1) as text,
       exists (select 1 from execution_gates g where g.execution_id = x.id and g.status = 'PENDING' and x.status <> 'CANCELLED') as pending
     from executions x where x.id = $1`,
    [runId],
  )
  const row = result.rows[0]
  if (!row || !row.space_id) return undefined
  return {
    runId: row.id,
    spaceId: row.space_id,
    title: titleOf(row.text ?? ""),
    text: row.text ?? "",
    status: intentStatus(row.status, row.pending),
    rawStatus: row.status,
    scopeId: row.scope_id,
    cli: row.cli,
    model: row.model,
    startedAt: row.started_at.toISOString(),
  }
}

/**
 * The lane of a stage instance (slice 32): `<run>:<stage>--u1-base-module` gives `u1-base-module`, the name the
 * Lanes tab shows. Null for a stage that ran once for the whole intent.
 */
export function laneUnit(stageInstanceId: string, stageId: string): string | null {
  const marker = `:${stageId}--`
  const at = stageInstanceId.indexOf(marker)
  if (at < 0) return null
  return stageInstanceId.slice(at + marker.length) || null
}

/** Stages in workflow order with their phase, and the phase chips for the pipeline bar. */
export async function stagesOf(runId: string): Promise<{ stages: StageRow[]; phases: PhaseChip[] }> {
  const store = catalog()
  // The run's own pinned version (a saved default version may move stages between phases), else the baseline.
  const pinned = await pool().query<{ workflow_owner: string; workflow_id: string; workflow_version: number }>(
    "select workflow_owner, workflow_id, workflow_version from executions where id = $1",
    [runId],
  )
  const row = pinned.rows[0]
  const pin =
    row && catalogOwnerSchema.safeParse(row.workflow_owner).success
      ? { owner: row.workflow_owner, workflowId: row.workflow_id, version: Number(row.workflow_version) }
      : await store.latestPin("SYSTEM", SYSTEM_WORKFLOW_ID)
  const composition = pin ? await store.getComposition(pin) : undefined
  const phaseOrder = new Map((composition?.phases ?? []).map((phase) => [phase.phaseId, phase.position]))
  // Names given in the Composer (slice 50) win over the default labels.
  const phaseNames = new Map((composition?.phases ?? []).filter((phase) => phase.name).map((phase) => [phase.phaseId, phase.name as string]))
  const placement = new Map((composition?.placements ?? []).map((item) => [item.stageId, item]))
  const result = await pool().query<{ stage_instance_id: string; stage_id: string; status: StageStatus; attempt: number }>(
    "select stage_instance_id, stage_id, status, attempt from execution_stages where execution_id = $1",
    [runId],
  )
  // Reshape (slice 21): the engine records a turned-off stage as skipped only when the run reaches it, so read the
  // plan-approval answer too, or those stages look pending until then (verification S3).
  const plan = await pool().query<{ skip: string[] | null }>(
    `select array(select jsonb_array_elements_text(payload->'skipStages')) as skip from execution_events
      where execution_id = $1 and type = 'pause-answered' and payload->>'gateId' = 'plan-approval'
      order by seq desc limit 1`,
    [runId],
  )
  const turnedOff = new Set(plan.rows[0]?.skip ?? [])
  // A stage holding at an open gate is waiting on a person, not running: the lane gates (slice 33) open on the
  // construction stage while its row stays RUNNING (verification S8).
  const open = await pool().query<{ stage_instance_id: string }>(
    `select g.stage_instance_id from execution_gates g join executions x on x.id = g.execution_id
      where g.execution_id = $1 and g.status = 'PENDING' and x.status = 'WAITING'`,
    [runId],
  )
  const holding = new Set(open.rows.map((row) => row.stage_instance_id))
  const stages = result.rows
    .map((row) => {
      const reshaped = row.status === "PENDING" && turnedOff.has(row.stage_id)
      const status: StageStatus = reshaped
        ? "SKIPPED"
        : row.status === "RUNNING" && holding.has(row.stage_instance_id)
          ? "AWAITING_APPROVAL"
          : row.status
      return {
        stageInstanceId: row.stage_instance_id,
        stageId: row.stage_id,
        key: row.stage_instance_id.startsWith(`${runId}:`) ? row.stage_instance_id.slice(runId.length + 1) : row.stage_id,
        phaseId: placement.get(row.stage_id)?.phaseId ?? "initialization",
        status,
        checkbox: stageCheckbox(status),
        attempt: row.attempt,
        unit: laneUnit(row.stage_instance_id, row.stage_id),
        reshaped,
      }
    })
    .sort((a, b) => {
      const phase = (phaseOrder.get(a.phaseId) ?? 0) - (phaseOrder.get(b.phaseId) ?? 0)
      return phase || (placement.get(a.stageId)?.position ?? 0) - (placement.get(b.stageId)?.position ?? 0)
    })
  const phases: PhaseChip[] = [...phaseOrder.keys()]
    .sort((a, b) => (phaseOrder.get(a) ?? 0) - (phaseOrder.get(b) ?? 0))
    .map((phaseId) => {
      const inPhase = stages.filter((stage) => stage.phaseId === phaseId && stage.status !== "SKIPPED")
      const done = inPhase.filter((stage) => stage.status === "SUCCEEDED").length
      const busy = inPhase.some((stage) => ["RUNNING", "AWAITING_APPROVAL", "REVISING", "FAILED"].includes(stage.status))
      const state: PhaseChip["state"] =
        inPhase.length === 0 ? "skipped" : done === inPhase.length ? "done" : busy || done > 0 ? "active" : "pending"
      return { phaseId, label: phaseNames.get(phaseId) ?? phaseLabels[phaseId] ?? phaseName(phaseId), done, total: inPhase.length, state }
    })
  return { stages, phases }
}

/** Turns one CLI's JSON event lines into what the stream shows. Unknown lines show raw. */
export function streamItems(lines: string[]): StreamItem[] {
  const items: StreamItem[] = []
  for (const line of lines) {
    let event: Record<string, unknown>
    try {
      event = JSON.parse(line) as Record<string, unknown>
    } catch {
      if (line.trim()) items.push({ kind: "raw", text: line })
      continue
    }
    if (event.type === "assistant") {
      const content = (event.message as { content?: unknown[] } | undefined)?.content ?? []
      for (const block of content as Record<string, unknown>[]) {
        if (block.type === "text" && typeof block.text === "string" && block.text.trim()) {
          items.push({ kind: "text", text: block.text })
        }
        if (block.type === "tool_use") {
          const input = block.input as Record<string, unknown> | undefined
          const summary =
            typeof input?.command === "string"
              ? input.command
              : typeof input?.file_path === "string"
                ? input.file_path
                : JSON.stringify(input ?? {}).slice(0, 160)
          items.push({ kind: "tool", name: String(block.name ?? "tool").replace(/^mcp__caidlc__/, ""), summary })
        }
      }
    } else if (event.type === "result") {
      items.push({ kind: "result", text: String(event.result ?? ""), ok: event.is_error !== true })
    } else if (event.type === "item.completed") {
      const item = event.item as Record<string, unknown> | undefined
      if (item?.type === "agent_message" && typeof item.text === "string") items.push({ kind: "text", text: item.text })
      if (item?.type === "command_execution") items.push({ kind: "tool", name: "shell", summary: String(item.command ?? "") })
    } else if (event.type === "text") {
      const part = event.part as { text?: unknown } | undefined
      if (typeof part?.text === "string") items.push({ kind: "text", text: part.text })
    } else if (event.type === "tool_use") {
      const part = event.part as { tool?: unknown } | undefined
      items.push({ kind: "tool", name: String(part?.tool ?? "tool"), summary: "" })
    }
  }
  return items
}

/** The stream for one stage: its recorded output lines, parsed. */
export async function streamOf(runId: string, stageInstanceId: string): Promise<StreamItem[]> {
  const result = await pool().query<{ body: string }>(
    "select body from execution_outputs where execution_id = $1 and stage_instance_id = $2 order by seq",
    [runId, stageInstanceId],
  )
  return streamItems(result.rows.map((row) => row.body))
}

export async function artifactsOf(runId: string, stagePhase: Map<string, string>): Promise<Artifact[]> {
  const result = await pool().query<{
    id: string
    artifact_type: string | null
    stage: string
    title: string | null
    version: number
    superseded_at: Date | null
    stage_instance_id: string | null
    body: string
  }>(
    `select id, artifact_type, stage, title, version, superseded_at, stage_instance_id, body
     from artifacts where execution_id = $1 order by created_at`,
    [runId],
  )
  return result.rows.map((row) => {
    const producer = row.stage_instance_id?.split(":").pop() ?? null
    return {
      id: String(row.id),
      /** Stable across versions: the artifact's key. Discussions anchor to it. */
      key: row.stage,
      title: row.title ?? (row.artifact_type ? row.stage : `${row.stage} summary`),
      type: row.artifact_type,
      producer,
      // A lane's producer is `<stage>--<lane>` (slice 32): its phase is its stage's.
      phaseId: producer ? (stagePhase.get(producer) ?? stagePhase.get(producer.split("--")[0] ?? producer) ?? null) : null,
      version: row.version,
      superseded: row.superseded_at !== null,
      body: row.body,
    }
  })
}

export async function itemsOf(runId: string): Promise<{ type: string; title: string; slug: string }[]> {
  const result = await pool().query<{ item_type: string; title: string | null; label: string | null; slug: string }>(
    `select gi.item_type, gi.title, gi.label, gi.slug from graph_items gi
     join artifacts a on a.id::text = gi.artifact_id::text
     where a.execution_id = $1 and gi.superseded_at is null order by gi.item_type, gi.ordinal`,
    [runId],
  )
  return result.rows.map((row) => ({ type: row.item_type, title: row.title ?? row.label ?? row.slug, slug: row.slug }))
}

export function eventDetail(type: string, payload: Record<string, unknown>): string {
  if (type === "plan-approval-skipped") {
    const setBy = payload.setBy as { name?: string } | null | undefined
    return setBy?.name ? `plan approved by Auto-approve plans (set by ${setBy.name})` : "plan approved by Auto-approve plans"
  }
  if (type === "auto-started") return "started by Auto-start runs"
  if (type === "stage-carried") return `${String(payload.stageId)} carried from ${String(payload.from ?? "the earlier run")}`
  if (type === "restarted-from") return `restart of ${String(payload.of)} from ${String(payload.fromStage)}`
  if (type === "run-restarted") return `restarted as ${String(payload.as)} from ${String(payload.fromStage)}`
  if (type === "restart-prepared") {
    const retired = Array.isArray(payload.retired) ? payload.retired.length : 0
    return `${retired} later result(s) set aside`
  }
  if (payload.stageId) return String(payload.stageId)
  if (payload.phase) return String(payload.phase)
  if (payload.gateId) return gateLabel(String(payload.gateId)).kind
  if (payload.branch) return String(payload.branch)
  if (type === "sensor-verdict") return `${String(payload.sensorId)} ${String(payload.verdict)}`
  return ""
}

export async function timelineOf(runId: string): Promise<TimelineEntry[]> {
  const result = await pool().query<{ seq: number; at: Date; type: string; payload: Record<string, unknown> }>(
    "select seq, at, type, payload from execution_events where execution_id = $1 order by seq",
    [runId],
  )
  return result.rows.map((row) => ({
    seq: Number(row.seq),
    at: row.at.toISOString(),
    type: row.type,
    upstream: upstreamEvent(row.type, row.payload)?.name ?? null,
    detail: eventDetail(row.type, row.payload ?? {}),
  }))
}

/** One stage instance's detail, by its key: the stage id, or `<stage>--<lane>` for a construction lane's stage. */
export async function stageDetail(runId: string, key: string): Promise<StageDetail> {
  const stageInstanceId = `${runId}:${key}`
  const stageId = key.split("--")[0] ?? key
  const [stage, metric, events, sensors, gates] = await Promise.all([
    pool().query<{ status: StageStatus; attempt: number }>(
      "select status, attempt from execution_stages where execution_id = $1 and stage_instance_id = $2",
      [runId, stageInstanceId],
    ),
    pool().query<{ value: number }>(
      "select value from execution_metrics where execution_id = $1 and metric_id = $2",
      [runId, `duration:${key}`],
    ),
    pool().query<{ type: string; payload: Record<string, unknown> }>(
      // By instance, so a lane's detail is its own; older events without an instance id match by stage.
      `select type, payload from execution_events where execution_id = $1 and type in ('stage-usage', 'stage-committed')
         and (payload->>'stageInstanceId' = $3 or (payload->>'stageInstanceId' is null and payload->>'stageId' = $2)) order by seq`,
      [runId, stageId, stageInstanceId],
    ),
    pool().query<{ sensor_id: string; verdict: string; severity: string }>(
      "select sensor_id, verdict, severity from execution_sensors where execution_id = $1 and stage_instance_id = $2 order by sensor_id",
      [runId, stageInstanceId],
    ),
    pool().query<{ gate_id: string; status: string; answer: string | null }>(
      "select gate_id, status, answer from execution_gates where execution_id = $1 and stage_instance_id = $2",
      [runId, stageInstanceId],
    ),
  ])
  const usage = events.rows.find((row) => row.type === "stage-usage")?.payload.usage as StageDetail["usage"] | undefined
  const committed = events.rows.find((row) => row.type === "stage-committed")?.payload
  return {
    stageId,
    status: stage.rows[0]?.status ?? null,
    attempt: stage.rows[0]?.attempt ?? null,
    durationMs: metric.rows[0] ? Number(metric.rows[0].value) : null,
    usage: usage ?? null,
    sensors: sensors.rows.map((row) => ({ sensorId: row.sensor_id, verdict: row.verdict, severity: row.severity })),
    gates: gates.rows.map((row) => ({ gateId: row.gate_id, kind: gateLabel(row.gate_id).kind, status: row.status, answer: row.answer })),
    commit: committed
      ? { commit: (committed.commit as string | null) ?? null, changes: (committed.changes as { status: string; path: string }[]) ?? [] }
      : null,
  }
}

/** Files the run changed, and the diff, read from the bound repository on the server. */
export type PullRequestLink = { id: string; url: string; number: number | null; head: string }

export type Changes = {
  branch: string
  base: string
  files: string[]
  diff: string
  /** Pull requests a host opened at delivery (slice 24). */
  pullRequests: PullRequestLink[]
  /** For a hosted repository, the host's own view of the branch, since the web app keeps no clone. */
  compareUrl: string | null
}

/** Pull requests the delivery recorded with a link, with the repository each was opened on (slice 42). */
async function pullRequestLinks(runId: string): Promise<(PullRequestLink & { repository: string | null })[]> {
  const result = await pool().query<{
    body: { pullRequests?: { id: string; url?: string; number?: number; head: string; repository?: string }[] }
  }>("select body from execution_delivery where execution_id = $1", [runId])
  return (result.rows[0]?.body.pullRequests ?? [])
    .filter((request) => typeof request.url === "string")
    .map((request) => ({
      id: request.id,
      url: request.url as string,
      number: request.number ?? null,
      head: request.head,
      repository: request.repository ?? null,
    }))
}

/**
 * The run's changes in each repository it opened a branch in (slice 42), the first one first; null with none.
 * A hosted repository links to the host's compare view, since the web app keeps no clone.
 */
export async function changesOf(runId: string): Promise<(Changes & { repository: string | null })[] | null> {
  const opened = await pool().query<{ payload: { branch: string; base: string; repository?: string } }>(
    "select payload from execution_events where execution_id = $1 and type = 'branch-opened' order by seq",
    [runId],
  )
  if (opened.rows.length === 0) return null
  const bound = await pool().query<{ name: string; url: string; host: string }>(
    `select r.name, r.url, r.host from executions x join space_repositories r on r.space_id = x.space_id
      where x.id = $1 order by r.position, r.name`,
    [runId],
  )
  const links = await pullRequestLinks(runId)
  const lead = opened.rows[0]?.payload.repository ?? null
  const seen = new Set<string>()
  const all: (Changes & { repository: string | null })[] = []
  for (const row of opened.rows) {
    const branch = row.payload
    const key = branch.repository ?? ""
    if (seen.has(key)) continue
    seen.add(key)
    // A branch opened before slice 42 names no repository on its pull requests: they are the first one's.
    const pullRequests = links.filter((request) => (request.repository ?? lead) === (branch.repository ?? lead))
    const binding = bound.rows.find((item) => item.name === branch.repository) ?? (opened.rows.length === 1 ? bound.rows[0] : undefined)
    all.push({ repository: branch.repository ?? null, ...(await branchChanges(branch, binding, pullRequests)) })
  }
  return all
}

async function branchChanges(
  branch: { branch: string; base: string },
  binding: { url: string; host: string } | undefined,
  pullRequests: PullRequestLink[],
): Promise<Changes> {
  const empty = { branch: branch.branch, base: branch.base, files: [], diff: "", pullRequests, compareUrl: null }
  const url = binding?.url
  if (!url) return empty
  if (binding.host === "github") {
    const repository = url.replace(/\.git$/, "").replace(/\/+$/, "")
    return { ...empty, compareUrl: `${repository}/compare/${encodeURI(branch.base)}...${encodeURI(branch.branch)}` }
  }
  if (binding.host === "azure-devops") {
    const repository = url.replace(/\/+$/, "")
    const query = new URLSearchParams({ baseVersion: `GB${branch.base}`, targetVersion: `GB${branch.branch}` })
    return { ...empty, compareUrl: `${repository}/branchCompare?${query.toString()}` }
  }
  // A bound repository may be bare or a working copy.
  const remote = existsSync(join(url, ".git")) ? join(url, ".git") : url
  const git = async (args: string[]) =>
    (await exec("git", ["-c", "safe.directory=*", "--git-dir", remote, ...args], { maxBuffer: 8 * 1024 * 1024, windowsHide: true })).stdout
  try {
    const range = `${branch.base}...${branch.branch}`
    const files = (await git(["diff", "--name-status", range])).split(/\r?\n/).filter(Boolean)
    const diff = await git(["diff", "--no-color", range])
    return { ...empty, files, diff: diff.length > 200_000 ? `${diff.slice(0, 200_000)}\n… diff truncated` : diff }
  } catch {
    return empty
  }
}

/** Every stage review of a run, oldest first per stage (see components/session/review-card). */
export async function reviewsOf(runId: string): Promise<(ReviewView & { stageInstanceId: string })[]> {
  const result = await pool().query<{
    stage_instance_id: string
    iteration: number
    reviewer: string
    review_class: ReviewView["reviewClass"]
    artifact_type: string
    artifact_version: number
    verdict: ReviewView["verdict"]
    rule_verdict: ReviewView["ruleVerdict"]
    findings: ReviewView["findings"]
    prior: ReviewView["prior"]
    summary: string
  }>(
    `select stage_instance_id, iteration, reviewer, review_class, artifact_type, artifact_version, verdict, rule_verdict,
            findings, prior, summary
     from execution_reviews where execution_id = $1 order by stage_instance_id, iteration`,
    [runId],
  ).catch(() => ({ rows: [] }))
  return result.rows.map((row) => ({
    stageInstanceId: row.stage_instance_id,
    iteration: row.iteration,
    reviewer: row.reviewer,
    reviewClass: row.review_class,
    artifactType: row.artifact_type,
    artifactVersion: row.artifact_version,
    verdict: row.verdict,
    ruleVerdict: row.rule_verdict,
    findings: row.findings,
    prior: row.prior,
    summary: row.summary,
  }))
}

/** Every phase-boundary check of a run, oldest first, with the stage that closed the phase. */
export async function phaseChecksOf(runId: string): Promise<(PhaseCheckView & { stageInstanceId: string })[]> {
  const result = await pool()
    .query<{ payload: PhaseCheckView & { stageInstanceId: string } }>(
      "select payload from execution_events where execution_id = $1 and type = 'phase-verified' order by seq",
      [runId],
    )
    .catch(() => ({ rows: [] }))
  return result.rows.map(({ payload }) => ({
    stageInstanceId: payload.stageInstanceId,
    phase: payload.phase,
    nextPhase: payload.nextPhase ?? null,
    verdict: payload.verdict,
    revision: payload.revision ?? 0,
    coverage: payload.coverage ?? [],
    findings: payload.findings ?? [],
  }))
}

export type RestartLinks = {
  /** This run was restarted: the run that took its place, and from which stage. */
  restartedAs: { runId: string; fromStage: string } | null
  /** This run is a restart of an earlier run (ADR 0008). */
  restartOf: { runId: string; fromStage: string; guidance: string } | null
  /** On a restart: the stages it carried from the earlier run. */
  carried: string[]
}

/** How a run links to its restarts, both ways. */
export async function restartLinks(runId: string): Promise<RestartLinks> {
  const result = await pool().query<{ type: string; payload: Record<string, unknown> }>(
    "select type, payload from execution_events where execution_id = $1 and type in ('run-restarted', 'restarted-from', 'restart-prepared') order by seq",
    [runId],
  )
  const as = result.rows.find((row) => row.type === "run-restarted")?.payload
  const of = result.rows.find((row) => row.type === "restarted-from")?.payload
  return {
    restartedAs: as ? { runId: String(as.as), fromStage: String(as.fromStage) } : null,
    restartOf: of ? { runId: String(of.of), fromStage: String(of.fromStage), guidance: String(of.guidance ?? "") } : null,
    carried: ((result.rows.find((row) => row.type === "restart-prepared")?.payload.carried as unknown[] | undefined) ?? []).map(String),
  }
}

/** The questions a stage asked in this run that a person answered, oldest first. */
export async function answeredQuestionsOf(runId: string, stageInstanceId: string): Promise<{ text: string; answer: string }[]> {
  const result = await pool().query<{ text: string; answer: string }>(
    `select text, answer from execution_questions
     where execution_id = $1 and stage_instance_id = $2 and answer is not null
     order by revision, round, question_id`,
    [runId, stageInstanceId],
  )
  return result.rows
}

/**
 * The worker opens a run's record in the run's first step, a moment after it accepts the start; redirecting
 * before then shows a 404 (verification S2). Waits up to 15 seconds for the record, then lets the page load anyway.
 */
export async function untilRecorded(runId: string): Promise<void> {
  for (let tries = 0; tries < 60 && !(await sessionHeader(runId)); tries++) {
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

/** How many runs the run's intent has (a restart chain shares one intent): Delete intent removes them all (slice 38). */
export async function intentRunCount(runId: string): Promise<number> {
  const result = await pool().query<{ n: number }>(
    "select count(*)::int as n from executions where intent_id = (select intent_id from executions where id = $1)",
    [runId],
  )
  return result.rows[0]?.n ?? 1
}
