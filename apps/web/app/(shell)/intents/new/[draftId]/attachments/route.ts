import { NextResponse } from "next/server"
import { MAX_ATTACHMENT_BYTES } from "@caidlc/core"
import { AttachmentRefused, PostgresAttachments, extractAttachment } from "@caidlc/space"
import { AccessDenied, authorize } from "@/lib/auth"
import { pool } from "@/lib/db"
import { drafts } from "@/lib/drafts"

export const runtime = "nodejs"

/**
 * Attach files to a draft (slice 45, as the sample): up to 50 files, 5 MB each and 25 MB together. Text files are
 * kept as they are; PDF, Word and Excel files are extracted to text here, and the text is stored once for the space,
 * so the draft and the run carry only a reference. Each file is answered on its own: added, or refused and why.
 */
export async function POST(request: Request, context: { params: Promise<{ draftId: string }> }): Promise<Response> {
  const { draftId } = await context.params
  const store = await drafts()
  const draft = await store.get(draftId)
  try {
    if (!draft) throw new AccessDenied(403)
    await authorize(draft.spaceId, "start-intent")
  } catch (error) {
    const status = error instanceof AccessDenied ? 403 : 500
    return NextResponse.json({ error: "Your role in this space cannot compose intents." }, { status })
  }
  if (draft.status !== "DRAFT") return NextResponse.json({ error: "This draft has already started or was discarded." }, { status: 409 })

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: "Send the files as a form upload." }, { status: 400 })
  }
  const files = form.getAll("file").filter((entry): entry is File => typeof entry !== "string")
  if (files.length === 0) return NextResponse.json({ error: "No file was sent." }, { status: 400 })

  const attachments = new PostgresAttachments(pool())
  await attachments.migrate()
  const refused: string[] = []
  const ready = []
  for (const file of files) {
    if (file.size > MAX_ATTACHMENT_BYTES) {
      refused.push(`${file.name} is larger than 5 MB.`)
      continue
    }
    try {
      const extracted = await extractAttachment(file.name, new Uint8Array(await file.arrayBuffer()))
      const digest = await attachments.put(draft.spaceId, extracted.body)
      ready.push({ name: extracted.name, digest, size: extracted.size, ...(extracted.from ? { from: extracted.from } : {}) })
    } catch (error) {
      refused.push(error instanceof AttachmentRefused ? error.message : `${file.name} could not be read.`)
    }
  }
  if (ready.length === 0) return NextResponse.json({ added: [], refused }, { status: 422 })
  try {
    const { added } = await store.addAttachments(draftId, ready)
    return NextResponse.json({ added, refused })
  } catch (error) {
    const reason = error instanceof Error ? error.message.split("\n")[0] : "The files were not attached."
    return NextResponse.json({ added: [], refused: [...refused, reason] }, { status: 422 })
  }
}
