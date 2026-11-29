import "server-only"

import { SYSTEM_WORKFLOW_ID, type Person, type Role } from "@caidlc/core"
import { PostgresSpace, PostgresTenants } from "@caidlc/space"
import { authMode, membership } from "@/lib/auth"
import { catalog } from "@/lib/catalog"
import { pool } from "@/lib/db"

export type SpaceSummary = { id: string; name: string; role: Role; tenantId: string; tenantName: string }

/**
 * The spaces the viewer can open (ADR 0010). The local operator and install operators see every space as Owner,
 * a tenant admin every space of their tenants as Owner, and a member the spaces they belong to.
 */
export async function spacesFor(person: Person): Promise<SpaceSummary[]> {
  const spaces = new PostgresSpace(pool())
  await spaces.migrate()
  await spaces.ensureDefault()
  const all = await pool().query<{ id: string; name: string; tenant_id: string; tenant_name: string }>(
    `select s.id, s.name, s.tenant_id, t.name as tenant_name from spaces s join tenants t on t.id = s.tenant_id
     order by t.slug = 'default' desc, t.name, s.name`,
  )
  const summary = (row: (typeof all.rows)[number], role: Role): SpaceSummary => ({
    id: row.id,
    name: row.name,
    role,
    tenantId: row.tenant_id,
    tenantName: row.tenant_name,
  })
  if (authMode() === "off" || person.platformAdmin) return all.rows.map((row) => summary(row, "Owner"))
  const administered = new Set(await new PostgresTenants(pool()).administeredBy(person.email))
  const mine = new Map((await (await membership()).spacesOf(person.id)).map((item) => [item.spaceId, item.role]))
  return all.rows
    .filter((row) => administered.has(row.tenant_id) || mine.has(row.id))
    .map((row) => summary(row, administered.has(row.tenant_id) ? "Owner" : (mine.get(row.id) as Role)))
}

/** The space a page shows: the requested one when the viewer can open it, else their first. */
export function pickSpace(spaces: SpaceSummary[], requested: string | undefined): SpaceSummary | undefined {
  return spaces.find((space) => space.id === requested) ?? spaces[0]
}

/** The board's columns, in order. Failed is a badge in the phase where the run stopped, not a column. */
export const columns = [
  "Draft",
  "Initialization",
  "Ideation",
  "Inception",
  "Construction",
  "Operation",
  "Completed",
  "Cancelled",
] as const

export type Column = (typeof columns)[number]

/** Status words used everywhere: one word per state. */
export type IntentStatus = "Draft" | "Running" | "Waiting for input" | "Completed" | "Failed" | "Cancelled"

export type IntentCard = {
  runId: string
  spaceId: string
  title: string
  text: string
  scopeId: string | null
  cli: string | null
  status: IntentStatus
  column: Column
  currentStage: string | null
  done: number
  total: number
  pendingGate: string | null
  needsApproval: boolean
  updatedAt: string
  /** The tracker issue the intent was accepted from (slice 27). */
  trackerKey: string | null
}

const phaseColumn: Record<string, Column> = {
  initialization: "Initialization",
  ideation: "Ideation",
  inception: "Inception",
  construction: "Construction",
  operation: "Operation",
}

/** Stage id to phase, from the latest SYSTEM composition; covers runs from before phase events existed. */
async function stagePhases(): Promise<Map<string, string>> {
  const store = catalog()
  const pin = await store.latestPin("SYSTEM", SYSTEM_WORKFLOW_ID)
  const composition = pin ? await store.getComposition(pin) : undefined
  return new Map((composition?.placements ?? []).map((placement) => [placement.stageId, placement.phaseId]))
}

type Row = {
  id: string
  space_id: string
  status: string
  scope_id: string | null
  cli: string | null
  updated_at: Date
  text: string | null
  current_stage: string | null
  current_phase: string | null
  done: string
  total: string
  pending_gate: string | null
  tracker_key: string | null
}

function statusOf(status: string, pendingGate: string | null): IntentStatus {
  if (status === "DRAFT" || status === "CREATED") return "Draft"
  if (status === "SUCCEEDED") return "Completed"
  if (status === "FAILED") return "Failed"
  if (status === "CANCELLED") return "Cancelled"
  if (status === "WAITING" || pendingGate) return "Waiting for input"
  return "Running"
}

/** A title from the intent text: its first line, cut at a word near 80 characters. */
export function titleOf(text: string): string {
  const first = text.split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "Untitled intent"
  if (first.length <= 80) return first
  const cut = first.slice(0, 80)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), 40))}…`
}

/** The space's intents, newest activity first, optionally filtered by text or run id. */
export async function intentsOf(spaceId: string, search?: string): Promise<IntentCard[]> {
  const term = search?.trim()
  const result = await pool().query<Row>(
    `select x.id, x.space_id, x.status, x.scope_id, x.cli, x.updated_at,
       (select payload->>'text' from events e where e.session_id = x.intent_id and e.type = 'user' order by seq limit 1) as text,
       (select payload->>'stageId' from execution_events v where v.execution_id = x.id and v.type = 'stage-started' order by seq desc limit 1) as current_stage,
       (select payload->>'phase' from execution_events v where v.execution_id = x.id and v.type = 'phase-started' order by seq desc limit 1) as current_phase,
       (select count(*) from execution_stages s where s.execution_id = x.id and s.status = 'SUCCEEDED') as done,
       (select count(*) from execution_stages s where s.execution_id = x.id and s.status <> 'SKIPPED') as total,
       (select g.gate_id from execution_gates g where g.execution_id = x.id and g.status = 'PENDING' and x.status <> 'CANCELLED' limit 1) as pending_gate,
       (select payload->>'key' from execution_events t where t.execution_id = x.id and t.type = 'tracker-linked' limit 1) as tracker_key
     from executions x
     where x.space_id = $1
       -- A restarted run leaves the board; its restart takes its place (ADR 0008).
       and not exists (select 1 from execution_events r where r.execution_id = x.id and r.type = 'run-restarted')
     order by x.updated_at desc
     limit 300`,
    [spaceId],
  )
  const phases = await stagePhases()
  const cards = result.rows.map((row): IntentCard => {
    const status = statusOf(row.status, row.pending_gate)
    const phase = row.current_phase ?? (row.current_stage ? phases.get(row.current_stage) : undefined)
    const column: Column =
      status === "Draft"
        ? "Draft"
        : status === "Completed"
          ? "Completed"
          : status === "Cancelled"
            ? "Cancelled"
            : (phase && phaseColumn[phase]) || "Initialization"
    const text = row.text ?? ""
    return {
      runId: row.id,
      spaceId: row.space_id,
      title: titleOf(text),
      text,
      scopeId: row.scope_id,
      cli: row.cli,
      status,
      column,
      currentStage: row.current_stage,
      done: Number(row.done),
      total: Number(row.total),
      pendingGate: row.pending_gate,
      trackerKey: row.tracker_key,
      needsApproval: row.pending_gate !== null && !row.pending_gate.startsWith("learning:"),
      updatedAt: row.updated_at.toISOString(),
    }
  })
  if (!term) return cards
  const lower = term.toLowerCase()
  return cards.filter((card) => card.text.toLowerCase().includes(lower) || card.runId.toLowerCase().includes(lower))
}

export type AttentionItem = {
  runId: string
  spaceId: string
  spaceName: string
  title: string
  gateId: string
  kind: string
  stageId: string | null
  /** 0 for a stage's first run; 1 to 3 after change requests. */
  revision: number
  since: string
}

/** What a gate is asking, in the words the UI uses. */
export function gateLabel(gateId: string): { kind: string; stageId: string | null; revision: number } {
  const revision = Number(/#r(\d+)$/.exec(gateId)?.[1] ?? 0)
  const base = gateId.replace(/#r\d+$/, "")
  if (base === "plan-approval") return { kind: "Plan approval", stageId: null, revision }
  if (base === "human-gate") return { kind: "Final approval", stageId: null, revision }
  if (base === "delivery-failed") return { kind: "Delivery failed", stageId: null, revision }
  // Construction lanes (slice 33): the gates belong to the lanes, not a stage.
  if (base === "lanes:skeleton") return { kind: "Walking skeleton integrated", stageId: null, revision }
  if (base.startsWith("lanes:skeleton@")) return { kind: "Walking skeleton revised", stageId: null, revision }
  if (base.startsWith("lanes:batch@")) return { kind: `Batch ${base.slice("lanes:batch@".length)} integrated`, stageId: null, revision }
  if (base.startsWith("lanes:halt@")) return { kind: "A lane failed", stageId: null, revision }
  const [prefix, named] = base.split(":") as [string, string | undefined]
  // A question gate names its round after the stage: question:<stage>@<round>.
  const stageId = named?.split("@")[0]
  const kinds: Record<string, string> = {
    approve: "Stage review",
    summary: "Summary confirmation",
    learning: "Keep that for next time?",
    phase: "Phase check",
    question: "Questions",
    failed: "Stage failed",
  }
  return { kind: kinds[prefix] ?? "Question", stageId: stageId ?? null, revision }
}

/** Every open gate and failed run across the viewer's spaces, oldest first: Mastra's "Needs attention". */
export async function needsAttention(spaces: SpaceSummary[]): Promise<{ gates: AttentionItem[]; failed: IntentCard[] }> {
  if (spaces.length === 0) return { gates: [], failed: [] }
  const names = new Map(spaces.map((space) => [space.id, space.name]))
  const result = await pool().query<{ id: string; space_id: string; gate_id: string; updated_at: Date; text: string | null }>(
    `select x.id, x.space_id, g.gate_id, x.updated_at,
       (select payload->>'text' from events e where e.session_id = x.intent_id and e.type = 'user' order by seq limit 1) as text
     from execution_gates g join executions x on x.id = g.execution_id
     where g.status = 'PENDING' and x.space_id = any($1::uuid[]) and x.status not in ('SUCCEEDED', 'FAILED', 'CANCELLED')
     order by x.updated_at`,
    [spaces.map((space) => space.id)],
  )
  const gates = result.rows.map((row) => ({
    runId: row.id,
    spaceId: row.space_id,
    spaceName: names.get(row.space_id) ?? "",
    title: titleOf(row.text ?? ""),
    gateId: row.gate_id,
    ...gateLabel(row.gate_id),
    since: row.updated_at.toISOString(),
  }))
  const failed: IntentCard[] = []
  for (const space of spaces) {
    failed.push(...(await intentsOf(space.id)).filter((card) => card.status === "Failed"))
  }
  return { gates, failed }
}
