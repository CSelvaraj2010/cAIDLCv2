"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { CatalogConflict, CatalogError, blockTypeSchema, workflowDraftSchema, type WorkflowPin } from "@caidlc/core"
import { requireViewer } from "@/lib/auth"
import { catalog, publicDatabaseError } from "@/lib/catalog"
import { WORKFLOWS_PATH } from "@/lib/query"

/** Only an operator edits workflows and blocks until the catalog belongs to tenants (ADR 0004, ADR 0010). Members read the Composer. */
async function platformAdmin(): Promise<string> {
  const person = await requireViewer()
  if (!person.platformAdmin) throw new CatalogError("Only an operator edits workflows until they belong to tenants")
  return person.name ?? person.email
}

export type BlockState = { error?: string; saved?: string }

export type SaveWorkflowResult =
  | { ok: true; pin: WorkflowPin }
  | { ok: false; error: string; conflict: boolean }

function problem(error: unknown): string {
  if (error instanceof CatalogConflict || error instanceof CatalogError) return error.message
  return publicDatabaseError(error)
}

function blockPath(type: string, id: string, owner: string, version: number): string {
  const query = new URLSearchParams({ view: "library", type, id, owner, version: String(version) })
  return `${WORKFLOWS_PATH}?${query.toString()}`
}

/** Saves the editor's composition as a new default version, from the version it started at. */
export async function saveWorkflowAction(draft: unknown): Promise<SaveWorkflowResult> {
  try {
    const by = await platformAdmin()
    const parsed = workflowDraftSchema.safeParse(draft)
    if (!parsed.success) return { ok: false, conflict: false, error: parsed.error.issues.map((issue) => issue.message).join("; ") }
    const pin = await catalog().saveWorkflow(parsed.data, by)
    revalidatePath(WORKFLOWS_PATH)
    return { ok: true, pin }
  } catch (error) {
    return { ok: false, conflict: error instanceof CatalogConflict, error: problem(error) }
  }
}

/** Forks a SYSTEM block into the default owner and opens the fork. */
export async function forkBlockAction(type: string, id: string): Promise<BlockState> {
  let target: string
  try {
    const by = await platformAdmin()
    const ref = await catalog().forkBlock({ type: blockTypeSchema.parse(type), id, by })
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}

/** Writes a new version of a fork from the editor's text. */
export async function saveBlockAction(_previous: BlockState, form: FormData): Promise<BlockState> {
  let target: string
  try {
    const by = await platformAdmin()
    const type = blockTypeSchema.parse(String(form.get("type") ?? ""))
    const id = String(form.get("id") ?? "")
    const from = Number(form.get("from"))
    const body = String(form.get("body") ?? "").replace(/\r\n/g, "\n")
    if (body.length > 200_000) return { error: "A block body is at most 200,000 characters" }
    const ref = await catalog().saveBlock({ type, id, body, from: Number.isInteger(from) && from > 0 ? from : undefined, by })
    if (ref.version === from) return { saved: "No changes to save." }
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}

/** Writes the latest SYSTEM body as a new version of the fork. */
export async function revertBlockAction(type: string, id: string): Promise<BlockState> {
  let target: string
  try {
    const by = await platformAdmin()
    const ref = await catalog().revertBlock({ type: blockTypeSchema.parse(type), id, by })
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}
