import "server-only"

import { pool } from "@/lib/db"

/** One construction lane as the lane board shows it (ADR 0005, slice 33). */
export type LaneCard = {
  laneId: string
  status: "READY" | "RUNNING" | "BLOCKED" | "COMPLETE" | "MERGED" | "FAILED" | "SKIPPED"
  dependsOn: string[]
  branch: string | null
  wave: number | null
  runId: string | null
  /** The latest reason the lane failed, when it has failed. */
  failure: string | null
}

export type LaneBoard = {
  lanes: LaneCard[]
  /** The autonomy choice made at the walking-skeleton gate, and who made it. */
  mode: { choice: "autonomous" | "gated"; by: string | null } | null
  parallelism: number | null
  /** The run is parked on its lane poll or holding at a lane gate: Repair execution applies. */
  repairable: boolean
}

/** The lanes of one run and what was decided about them. Empty when the run had no lanes. */
export async function laneBoardOf(runId: string): Promise<LaneBoard> {
  const rows = await pool().query<{
    lane_id: string
    status: LaneCard["status"]
    depends_on: string[] | null
    branch: string | null
    wave: number | null
    run_id: string | null
  }>(
    `select lane_id, status, depends_on, branch, wave, run_id from execution_lanes where execution_id = $1
     order by coalesce(wave, 1000), lane_id`,
    [runId],
  )
  const events = await pool().query<{ type: string; payload: Record<string, unknown> | null }>(
    `select type, payload from execution_events
     where execution_id = $1 and type in ('lane-failed', 'lanes-retried', 'pause-answered', 'lanes-planned')
     order by seq`,
    [runId],
  )
  const failures = new Map<string, string>()
  let mode: LaneBoard["mode"] = null
  let parallelism: number | null = null
  for (const event of events.rows) {
    const payload = event.payload ?? {}
    if (event.type === "lanes-planned" && typeof payload.parallelism === "number") parallelism = payload.parallelism
    if (event.type === "lane-failed" && typeof payload.laneId === "string") failures.set(payload.laneId, String(payload.reason ?? "The lane failed."))
    if (event.type === "lanes-retried" && Array.isArray(payload.lanes)) for (const lane of payload.lanes) failures.delete(String(lane))
    if (event.type === "pause-answered" && typeof payload.gateId === "string" && /^lanes:skeleton(@\d+)?$/.test(payload.gateId) && (payload.decision === "autonomous" || payload.decision === "gated")) {
      const by = payload.by as { name?: unknown } | undefined
      mode = { choice: payload.decision, by: typeof by?.name === "string" ? by.name : null }
    }
  }
  const header = await pool().query<{ status: string }>("select status from executions where id = $1", [runId])
  const lanes = rows.rows.map((row) => ({
    laneId: row.lane_id,
    status: row.status,
    dependsOn: row.depends_on ?? [],
    branch: row.branch,
    wave: row.wave,
    runId: row.run_id,
    failure: row.status === "FAILED" ? (failures.get(row.lane_id) ?? null) : null,
  }))
  const open = header.rows[0]?.status === "RUNNING" || header.rows[0]?.status === "WAITING"
  return { lanes, mode, parallelism, repairable: open && lanes.some((lane) => lane.status === "RUNNING" || lane.status === "FAILED") }
}
