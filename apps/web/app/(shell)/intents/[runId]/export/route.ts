import { NextResponse } from "next/server"
import { isHarness } from "@caidlc/core"
import { AccessDenied, authorize } from "@/lib/auth"
import { buildWorkspaceExport, verifyExportLink } from "@/lib/export"
import { sessionHeader } from "@/lib/session"

export const dynamic = "force-dynamic"

/**
 * Downloads a run's workspace export (slice 23). The link is short-lived and signed, and the viewer must
 * still be a member of the run's space: a link passed to someone else does not open it.
 */
export async function GET(request: Request, context: { params: Promise<{ runId: string }> }) {
  const { runId } = await context.params
  const url = new URL(request.url)
  const harness = url.searchParams.get("harness")
  const expires = Number(url.searchParams.get("expires"))
  const sig = url.searchParams.get("sig") ?? ""
  if (!isHarness(harness) || !verifyExportLink(runId, harness, expires, sig)) {
    return new NextResponse("This export link is not valid or has expired. Create a new one from the run.", { status: 410 })
  }
  const header = await sessionHeader(runId)
  if (!header) return new NextResponse("This run no longer exists.", { status: 404 })
  try {
    await authorize(header.spaceId, "read")
  } catch (error) {
    if (error instanceof AccessDenied) return new NextResponse("You are not a member of this run's space.", { status: 403 })
    throw error
  }
  const { zip, fileName } = await buildWorkspaceExport(runId, harness)
  return new NextResponse(new Uint8Array(zip), {
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${fileName}"`,
      "cache-control": "no-store",
    },
  })
}
