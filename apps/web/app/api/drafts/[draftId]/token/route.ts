import { signScopeToken } from "@caidlc/core"
import { NextResponse } from "next/server"
import { AccessDenied, authorize } from "@/lib/auth"
import { loadEnvFile } from "@/lib/db"
import { drafts } from "@/lib/drafts"

export const dynamic = "force-dynamic"

/**
 * A ten-minute scope token for one draft's shared document (slice 17). Issued only to a member of the
 * draft's space who may compose; the realtime server verifies it with CAIDLC_REALTIME_SECRET.
 */
export async function POST(
  _request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
  const { draftId } = await context.params
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      draftId
    )
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  loadEnvFile()
  const secret = process.env.CAIDLC_REALTIME_SECRET
  if (!secret || secret.length < 32) {
    return NextResponse.json(
      { error: "Co-editing is not configured" },
      { status: 503 }
    )
  }
  const draft = await (await drafts()).get(draftId)
  if (!draft || draft.status !== "DRAFT") {
    return NextResponse.json({ error: "Not found" }, { status: 404 })
  }
  try {
    const { person } = await authorize(draft.spaceId, "start-intent")
    const channel = `draft:${draftId}`
    const name = person.name ?? person.email.split("@")[0] ?? "member"
    const token = signScopeToken({ sub: person.id, name, channel }, secret)
    return NextResponse.json(
      { token, channel, name },
      { headers: { "cache-control": "no-store" } }
    )
  } catch (error) {
    if (error instanceof AccessDenied) {
      // A non-member learns nothing about the draft.
      return NextResponse.json(
        { error: "Not found" },
        { status: error.status === 401 ? 401 : 404 }
      )
    }
    throw error
  }
}
