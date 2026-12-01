import "server-only"

import { trackerStatusOf, type TrackerStatus } from "@caidlc/core"
import { pool } from "@/lib/db"

export type ReviewColumn = "Needs retry" | "Open" | "Merged" | "Closed"

export type ReviewCard = {
  runId: string
  title: string
  column: ReviewColumn
  /** The pull request's number and page on its host; null for a local repository's refs. */
  number: number | null
  url: string | null
  host: string
  head: string
  base: string | null
  /** The repository it is on, for a space with several (slice 42); null for the first. */
  repository: string | null
  units: string[]
  nextCheckAt: string | null
  runStatus: string
  /** The last delivery error, for a run holding at its delivery-failed gate. */
  error: string | null
  /** The tracker issue the intent came from, and whether delivery reached it (slice 34). */
  tracker: TrackerStatus | null
}

type Row = {
  id: string
  status: string
  title: string | null
  body: {
    pullRequests?: { id: string; unitIds: string[]; head: string; url?: string; number?: number; host?: string; repository?: string }[]
    branches?: { repository: string; base: string }[]
    branch?: { base: string } | null
  } | null
  waits: { wait_id: string; status: string; next_check_at: string | null }[] | null
  delivery_gate: boolean
  delivery_error: string | null
  tracker_events: { type: string; payload: unknown }[] | null
}

const columnOf: Record<string, ReviewColumn> = { OPEN: "Open", MERGED: "Merged", CLOSED: "Closed" }

/**
 * The Review board (slice 26): one card per pull request a run in the space opened, by where it stands,
 * plus a card for each run whose delivery failed and is waiting for a retry. Restarted runs are left out.
 */
export async function reviewCards(spaceId: string): Promise<ReviewCard[]> {
  const result = await pool().query<Row>(
    `select x.id, x.status,
       (select payload->>'text' from events e where e.session_id = x.intent_id and e.type = 'user' order by seq limit 1) as title,
       d.body,
       (select json_agg(json_build_object('wait_id', w.wait_id, 'status', w.status, 'next_check_at', w.next_check_at))
          from execution_waits w where w.execution_id = x.id and w.kind = 'PR') as waits,
       exists (select 1 from execution_gates g where g.execution_id = x.id and g.status = 'PENDING' and g.gate_id like 'delivery-failed%') as delivery_gate,
       (select payload->>'message' from execution_events v where v.execution_id = x.id and v.type = 'delivery-failed' order by seq desc limit 1) as delivery_error,
       (select json_agg(json_build_object('type', t.type, 'payload', t.payload) order by t.seq) from execution_events t
          where t.execution_id = x.id
            and t.type in ('tracker-linked', 'tracker-synced', 'tracker-completed', 'tracker-sync-failed', 'delivery-merged')) as tracker_events
     from executions x
     left join execution_delivery d on d.execution_id = x.id
     where x.space_id = $1
       and x.status <> 'CANCELLED'
       and not exists (select 1 from execution_events r where r.execution_id = x.id and r.type = 'run-restarted')
       and (d.execution_id is not null or exists (select 1 from execution_gates g where g.execution_id = x.id and g.status = 'PENDING' and g.gate_id like 'delivery-failed%'))
     order by x.updated_at desc
     limit 200`,
    [spaceId],
  )
  const cards: ReviewCard[] = []
  for (const row of result.rows) {
    const title = (row.title ?? row.id).split(/\r?\n/)[0]?.slice(0, 140) ?? row.id
    const tracker = trackerStatusOf(row.tracker_events ?? [])
    if (row.delivery_gate) {
      cards.push({
        runId: row.id,
        title,
        column: "Needs retry",
        number: null,
        url: null,
        host: "",
        head: "",
        repository: null,
        base: row.body?.branch?.base ?? null,
        units: [],
        nextCheckAt: null,
        runStatus: row.status,
        error: row.delivery_error,
        tracker,
      })
      continue
    }
    for (const request of row.body?.pullRequests ?? []) {
      const wait = (row.waits ?? []).find((item) => item.wait_id === `pr:${request.id}`)
      cards.push({
        runId: row.id,
        title,
        column: columnOf[wait?.status ?? "OPEN"] ?? "Open",
        number: request.number ?? null,
        url: request.url ?? null,
        host: request.host ?? "local",
        head: request.head,
        base: request.repository
          ? ((row.body?.branches ?? []).find((item) => item.repository === request.repository)?.base ?? null)
          : (row.body?.branch?.base ?? null),
        repository: request.repository ?? null,
        units: request.unitIds,
        nextCheckAt: wait?.next_check_at ?? null,
        runStatus: row.status,
        error: null,
        tracker,
      })
    }
  }
  return cards
}

/** How many pull requests in the space are still open, for the sidebar. */
export async function openReviewCount(spaceId: string): Promise<number> {
  const result = await pool().query<{ count: string }>(
    `select count(*) from execution_waits w join executions x on x.id = w.execution_id
     where x.space_id = $1 and w.kind = 'PR' and w.status = 'OPEN' and x.status <> 'CANCELLED'`,
    [spaceId],
  )
  return Number(result.rows[0]?.count ?? 0)
}
