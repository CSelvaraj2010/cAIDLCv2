"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { CatalogConflict, CatalogError, blockTypeSchema, workflowDraftSchema, type WorkflowPin } from "@caidlc/core"
import { catalog, publicDatabaseError } from "@/lib/catalog"
import { WORKFLOWS_PATH } from "@/lib/query"
import { tenantContext } from "@/lib/tenant"

/**
 * The tenant whose workflows the viewer edits: the current space's (ADR 0010). Only its admins (and operators)
 * edit. The tenant comes from the server's view of the current space, never from the browser.
 */
async function editor(): Promise<{ tenantId: string; by: string }> {
  const context = await tenantContext()
  if (!context?.isAdmin) throw new CatalogError("Only this tenant's admins edit its workflows")
  return { tenantId: context.tenant.id, by: context.person.name ?? context.person.email }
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

/** Saves the editor's composition as the tenant's next version, from the version it started at. */
export async function saveWorkflowAction(draft: unknown): Promise<SaveWorkflowResult> {
  try {
    const { tenantId, by } = await editor()
    const parsed = workflowDraftSchema.safeParse(draft)
    if (!parsed.success) return { ok: false, conflict: false, error: parsed.error.issues.map((issue) => issue.message).join("; ") }
    const pin = await catalog().saveWorkflow(tenantId, parsed.data, by)
    revalidatePath(WORKFLOWS_PATH)
    return { ok: true, pin }
  } catch (error) {
    return { ok: false, conflict: error instanceof CatalogConflict, error: problem(error) }
  }
}

/** Forks a SYSTEM block into the tenant and opens the fork. */
export async function forkBlockAction(type: string, id: string): Promise<BlockState> {
  let target: string
  try {
    const { tenantId, by } = await editor()
    const ref = await catalog().forkBlock({ tenantId, type: blockTypeSchema.parse(type), id, by })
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
    const { tenantId, by } = await editor()
    const type = blockTypeSchema.parse(String(form.get("type") ?? ""))
    const id = String(form.get("id") ?? "")
    const from = Number(form.get("from"))
    const body = String(form.get("body") ?? "").replace(/\r\n/g, "\n")
    if (body.length > 200_000) return { error: "A block body is at most 200,000 characters" }
    const ref = await catalog().saveBlock({ tenantId, type, id, body, from: Number.isInteger(from) && from > 0 ? from : undefined, by })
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
    const { tenantId, by } = await editor()
    const ref = await catalog().revertBlock({ tenantId, type: blockTypeSchema.parse(type), id, by })
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}
