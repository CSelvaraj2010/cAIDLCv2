import { signScopeToken } from "@caidlc/core"
import { NextResponse } from "next/server"
import { AccessDenied, authorize } from "@/lib/auth"
import { loadEnvFile, pool } from "@/lib/db"

export const dynamic = "force-dynamic"

/**
 * A ten-minute scope token for one intent's live channel. Issued only to a member of the space
 * the run belongs to; the realtime server verifies it with the shared CAIDLC_REALTIME_SECRET.
 */
export async function POST(_request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(runId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  loadEnvFile()
  const secret = process.env.CAIDLC_REALTIME_SECRET
  if (!secret || secret.length < 32) {
    return NextResponse.json({ error: "The live channel is not configured" }, { status: 503 })
  }
  const run = await pool().query<{ space_id: string | null }>("select space_id from executions where id = $1", [runId])
  const spaceId = run.rows[0]?.space_id
  if (!spaceId) {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  try {
    const { person } = await authorize(spaceId, "read")
    const token = signScopeToken({ sub: person.id, name: person.name ?? person.email.split("@")[0], channel: `intent:${runId}` }, secret)
    return NextResponse.json({ token, channel: `intent:${runId}` }, { headers: { "cache-control": "no-store" } })
  } catch (error) {
    if (error instanceof AccessDenied) {
      // A non-member learns nothing about the run, not even that it exists.
      return NextResponse.json({ error: "Not found" }, { status: error.status === 401 ? 401 : 404 })
    }
    throw error
  }
}
