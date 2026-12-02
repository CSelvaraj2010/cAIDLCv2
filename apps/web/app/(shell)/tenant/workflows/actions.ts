"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { CatalogConflict, CatalogError, blockTemplate, blockTypeSchema, stageFieldsSchema, workflowDraftSchema, writeStageFields, type WorkflowPin } from "@caidlc/core"
import { catalog, publicDatabaseError } from "@/lib/catalog"
import { pool } from "@/lib/db"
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

/**
 * Starts a tenant workflow (slice 48, as the sample): blank, or forked from a workflow version the tenant can see.
 * Opens it in the Composer.
 */
export async function createWorkflowAction(_previous: BlockState, form: FormData): Promise<BlockState> {
  let target: string
  try {
    const { tenantId, by } = await editor()
    const workflowId = String(form.get("workflowId") ?? "").trim()
    const start = String(form.get("from") ?? "blank")
    let from: WorkflowPin | null = null
    if (start !== "blank") {
      const match = /^(SYSTEM|saved):([a-z0-9]+(?:-[a-z0-9]+)*):([1-9]\d*)$/.exec(start)
      if (!match) return { error: "Choose blank or a workflow to fork." }
      from = { owner: match[1] === "SYSTEM" ? "SYSTEM" : tenantId, workflowId: match[2] as string, version: Number(match[3]) }
    }
    const pin = await catalog().createWorkflow!({ tenantId, workflowId, from, by })
    target = `${WORKFLOWS_PATH}?workflow=${encodeURIComponent(pin.workflowId)}`
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}

/**
 * Deletes a tenant workflow from the list (slice 48). A space whose new intents follow it must choose another
 * first; runs keep the versions they pinned, and library blocks are never touched.
 */
export async function deleteWorkflowAction(workflowId: string): Promise<BlockState> {
  try {
    const { tenantId } = await editor()
    const using = await pool().query<{ name: string }>(
      `select name from spaces where tenant_id = $1
         and (workflow ->> 'workflowId' = $2 or workflow -> 'pin' ->> 'workflowId' = $2)
       order by name`,
      [tenantId, workflowId]
    )
    if (using.rows.length > 0) {
      const names = using.rows.map((row) => row.name).join(", ")
      return { error: `${using.rows.length === 1 ? "Space" : "Spaces"} ${names} ${using.rows.length === 1 ? "runs" : "run"} ${workflowId}. Choose another workflow there first.` }
    }
    await catalog().deleteWorkflow!({ tenantId, workflowId })
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(WORKFLOWS_PATH)
}

/** Creates a block from scratch (slice 49): a starting body valid for its type, then opens it to edit. */
export async function createBlockAction(_previous: BlockState, form: FormData): Promise<BlockState> {
  let target: string
  try {
    const { tenantId, by } = await editor()
    const type = blockTypeSchema.parse(String(form.get("type") ?? ""))
    const id = String(form.get("id") ?? "").trim()
    const scopes = String(form.get("scopes") ?? "").split(",").filter(Boolean)
    const ref = await catalog().createBlock!({ tenantId, type, id, body: blockTemplate(type, id, { scopes }), by })
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}

/**
 * Saves the stage editor (slice 49): its settings are written into the stage's front matter, keeping every key the
 * editor does not manage, and its prompt replaces the body. A newer head refuses the write, as any block edit.
 */
export async function saveStageAction(input: { id: string; from: number; fields: unknown; prompt: string }): Promise<BlockState> {
  let target: string
  try {
    const { tenantId, by } = await editor()
    const fields = stageFieldsSchema.safeParse(input.fields)
    if (!fields.success) return { error: fields.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ") }
    if (input.prompt.length > 200_000) return { error: "A stage prompt is at most 200,000 characters" }
    const store = catalog()
    const current = await store.getBlock({ owner: tenantId, type: "stage", id: input.id, version: input.from })
    if (current === undefined) return { error: `Stage ${input.id} version ${input.from} is not this tenant's` }
    const body = writeStageFields(current, input.id, fields.data, input.prompt)
    const ref = await store.saveBlock({ tenantId, type: "stage", id: input.id, body, from: input.from, by })
    if (ref.version === input.from) return { saved: "No changes to save." }
    target = blockPath(ref.type, ref.id, ref.owner, ref.version)
  } catch (error) {
    return { error: problem(error) }
  }
  revalidatePath(WORKFLOWS_PATH)
  redirect(target)
}
