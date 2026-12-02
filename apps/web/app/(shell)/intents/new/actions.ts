"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENTS_TOTAL_BYTES,
  attachmentBytes,
  cliIdSchema,
  depthSchema,
  intentRepositorySchema,
  draftProblems,
  testStrategySchema,
  type Attachment,
  type Draft,
  type DraftUpdate,
} from "@caidlc/core"
import { AccessDenied, authorize } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { composeCatalog, drafts } from "@/lib/drafts"
import { untilRecorded } from "@/lib/session"
import { spaceStore } from "@/lib/settings"
import { startRun, suggestCompose, trackerIssueIntent, WorkerUnavailable, type ComposeSuggestion } from "@/lib/worker"
import { pool } from "@/lib/db"

export type DraftActionState = { error?: string; saved?: string; suggestion?: ComposeSuggestion }

/** Opens a new draft in the space the shell is showing, and goes to its Compose screen. */
export async function createDraftAction(): Promise<void> {
  const { space } = await shellContext()
  if (!space) redirect("/")
  const { person } = await authorize(space.id, "start-intent")
  const store = await drafts()
  // An empty draft of yours is reused, so clicking New intent and leaving does not pile drafts up (slice 37).
  const draft = (await store.emptyDraftOf?.(space.id, person.id)) ?? (await store.create(space.id, person.id))
  redirect(`/intents/new/${draft.id}`)
}

async function ownDraft(draftId: string): Promise<Draft> {
  return (await ownDraftWithPerson(draftId)).draft
}

/** The draft and the member acting on it: their personal keys come first when the run needs one. */
async function ownDraftWithPerson(draftId: string): Promise<{ draft: Draft; personId: string }> {
  const draft = await (await drafts()).get(draftId)
  if (!draft) throw new AccessDenied(403)
  const { person } = await authorize(draft.spaceId, "start-intent")
  return { draft, personId: person.id }
}

/**
 * Saves one change to a draft. Fields not in the change keep their saved values, so two members editing
 * different fields do not undo each other (live co-editing of the same field is slice 17).
 */
export async function saveDraftAction(draftId: string, change: DraftUpdate): Promise<DraftActionState> {
  try {
    await ownDraft(draftId)
    const parsed: DraftUpdate = {}
    if (change.text !== undefined) parsed.text = String(change.text).slice(0, 20_000)
    if (change.scopeId !== undefined) parsed.scopeId = change.scopeId ? String(change.scopeId) : null
    if (change.depth !== undefined) parsed.depth = change.depth === null ? null : depthSchema.parse(change.depth)
    if (change.testStrategy !== undefined) parsed.testStrategy = change.testStrategy === null ? null : testStrategySchema.parse(change.testStrategy)
    if (change.skipStages !== undefined) parsed.skipStages = change.skipStages.map(String)
    // Attachments are added by upload and removed by name (slice 45); a client never sends their text.
    if (change.attachments !== undefined) return { error: "Attach files with the Attach button." }
    // The agent CLI (slice 39) and per-repository choices (slice 41) save here when the draft is not shared live.
    if (change.cli !== undefined) parsed.cli = change.cli === null ? null : cliIdSchema.parse(change.cli)
    if (change.repositories !== undefined) {
      const chosen = intentRepositorySchema.array().max(20).safeParse(change.repositories)
      if (!chosen.success) return { error: chosen.error.issues.map((issue) => issue.message).join(" ") }
      parsed.repositories = chosen.data
    }
    await (await drafts()).update(draftId, parsed)
    return { saved: new Date().toISOString() }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot compose intents." }
    return { error: error instanceof Error ? error.message.split("\n")[0] : "The draft could not be saved." }
  }
}

/** Removes one attachment from a draft (slice 45). Its stored text goes when nothing else refers to it. */
export async function removeAttachmentAction(draftId: string, name: string): Promise<DraftActionState> {
  try {
    const draft = await ownDraft(draftId)
    const next = draft.attachments.filter((attachment) => attachment.name !== name)
    if (next.length === draft.attachments.length) return { error: `${name} is not attached.` }
    await (await drafts()).update(draftId, { attachments: next })
    return { saved: new Date().toISOString() }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot compose intents." }
    return { error: error instanceof Error ? error.message.split("\n")[0] : "The attachment was not removed." }
  }
}

/** The files that still fit beside the draft's attachments: new names only, within 50 files and 25 MB. */
function fitting(current: readonly Attachment[], more: readonly Attachment[]): Attachment[] {
  const taken = new Set(current.map((attachment) => attachment.name))
  let total = current.reduce((sum, attachment) => sum + attachmentBytes(attachment), 0)
  const added: Attachment[] = []
  for (const file of more) {
    if (taken.has(file.name) || current.length + added.length >= MAX_ATTACHMENTS) continue
    if (total + attachmentBytes(file) > MAX_ATTACHMENTS_TOTAL_BYTES) continue
    taken.add(file.name)
    total += attachmentBytes(file)
    added.push(file)
  }
  return added
}

/** Compose with AI: suggests the scope and a clearer statement. Nothing changes until the person applies it. */
export async function composeWithAiAction(draftId: string, text: string): Promise<DraftActionState> {
  try {
    const { draft, personId } = await ownDraftWithPerson(draftId)
    if (text.trim().length === 0) return { error: "Describe the intent first." }
    const { scopes } = await composeCatalog(draft.spaceId)
    const suggestion = await suggestCompose({
      spaceId: draft.spaceId,
      personId,
      text,
      scopes: scopes.map((scope) => ({ id: scope.id, description: scope.description, depth: scope.depth })),
    })
    return { suggestion }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot compose intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "Compose with AI failed." }
  }
}

/** Starts the draft: snapshots it onto a new run and opens the run. */
export async function startDraftAction(draftId: string): Promise<DraftActionState> {
  let runId: string
  try {
    const { draft, personId } = await ownDraftWithPerson(draftId)
    const { stages, workflow } = await composeCatalog(draft.spaceId)
    const scopeStages = draft.scopeId ? (stages[draft.scopeId] ?? []).flatMap((phase) => phase.stageIds) : []
    const skipStages = draft.skipStages.filter((stageId) => scopeStages.includes(stageId))
    const problems = draftProblems(draft, scopeStages.length, skipStages.length)
    if (problems.length > 0) return { error: problems.join(" ") }
    const started = await startRun({
      text: draft.text,
      scopeId: draft.scopeId as string,
      spaceId: draft.spaceId,
      ...(draft.depth ? { depth: draft.depth } : {}),
      ...(draft.testStrategy ? { testStrategy: draft.testStrategy } : {}),
      skipStages,
      attachments: draft.attachments,
      draftId: draft.id,
      startedBy: personId,
      // The CLI chosen in Compose (slice 39); the worker resolves its model for this space.
      ...(draft.cli ? { cli: draft.cli } : {}),
      // Another base branch, or repository directories, for this intent (slice 41).
      ...(draft.repositories.length > 0 ? { repositories: draft.repositories } : {}),
      ...(draft.tracker ? { tracker: draft.tracker } : {}),
      // The run walks the version whose stages this draft was composed against.
      ...(workflow ? { workflow: workflow.pin } : {}),
    })
    await (await drafts()).markStarted(draft.id, started.runId)
    runId = started.runId
    await untilRecorded(runId)
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot start intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The run did not start." }
  }
  revalidatePath("/work")
  revalidatePath("/")
  redirect(`/intents/${runId}`)
}

export async function discardDraftAction(draftId: string): Promise<DraftActionState> {
  try {
    await ownDraft(draftId)
    await (await drafts()).discard(draftId)
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot discard drafts." }
    return { error: error instanceof Error ? error.message : "The draft was not discarded." }
  }
  revalidatePath("/work")
  redirect("/work")
}

/**
 * New intent while the space's Auto-start is on (ADR 0007): the run starts as soon as it is created, with the
 * space's default scope, CLI and the scope's own depth and test strategy. There is no Draft card to wait on.
 */
export async function autoStartAction(_previous: DraftActionState, form: FormData): Promise<DraftActionState> {
  let runId: string
  try {
    const { space } = await shellContext()
    if (!space) return { error: "You are not a member of any space yet." }
    const { person } = await authorize(space.id, "start-intent")
    const current = await (await spaceStore()).get(space.id)
    const automation = current?.settings.automation
    if (!automation?.autoStart.on || !automation.defaultScopeId) {
      return { error: "Auto-start is off in this space. Use New intent to compose a draft." }
    }
    const text = String(form.get("text") ?? "").trim().slice(0, 20_000)
    if (!text) return { error: "Describe the intent first." }
    const started = await startRun({
      text,
      scopeId: automation.defaultScopeId,
      spaceId: space.id,
      startedBy: person.id,
      autoStarted: true,
    })
    runId = started.runId
    await untilRecorded(runId)
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot start intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The run did not start." }
  }
  revalidatePath("/work")
  revalidatePath("/")
  redirect(`/intents/${runId}`)
}

/** The draft's shared document starts again from the row, so an import is not written over by its old text. */
async function restartSharedDocument(draftId: string): Promise<void> {
  await pool().query("delete from draft_doc_updates where draft_id = $1", [draftId]).catch(() => undefined)
}

/**
 * Import from tracker (slice 44, as the sample's New Intent): the issue's title, description and comments become
 * the draft's text, its key the intent's tracker, and its small text files the draft's attachments, with what became
 * of each file recorded for the Files from the source issue panel. The text stays editable in Compose.
 */
export async function importIssueAction(draftId: string, key: string, kind: "linear" | "jira" | undefined): Promise<DraftActionState> {
  try {
    const draft = await ownDraft(draftId)
    const issue = await trackerIssueIntent(draft.spaceId, key, kind)
    const added = fitting(draft.attachments, issue.files ?? [])
    await (await drafts()).update(draftId, {
      text: issue.text.slice(0, 20_000),
      tracker: issue.tracker,
      attachments: [...draft.attachments, ...added],
      trackerFiles: issue.attachments.slice(0, 50),
    })
    await restartSharedDocument(draftId)
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot compose intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The issue was not imported." }
  }
  revalidatePath(`/intents/new/${draftId}`)
  redirect(`/intents/new/${draftId}`)
}

/**
 * Retry import (slice 44): reads the source issue again and attaches the files still missing, by name, without
 * touching the text. Files that still cannot be copied keep their reason.
 */
export async function retryImportAction(draftId: string): Promise<DraftActionState> {
  try {
    const draft = await ownDraft(draftId)
    if (!draft.tracker) return { error: "This draft did not come from a tracker issue." }
    const issue = await trackerIssueIntent(draft.spaceId, draft.tracker.key, draft.tracker.kind)
    const taken = new Set(draft.attachments.map((attachment) => attachment.name))
    const missing = (issue.files ?? []).filter((file) => !taken.has(file.name))
    const added = fitting(draft.attachments, missing)
    await (await drafts()).update(draftId, {
      attachments: [...draft.attachments, ...added],
      trackerFiles: issue.attachments.slice(0, 50),
    })
    revalidatePath(`/intents/new/${draftId}`)
    return {
      saved: missing.length === 0 ? "Nothing was missing." : `Imported ${added.length} more file${added.length === 1 ? "" : "s"}.`,
    }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot compose intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The import was not retried." }
  }
}
