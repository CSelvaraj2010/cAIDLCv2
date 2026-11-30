"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { AccessDenied, authorize } from "@/lib/auth"
import { sessionHeader, untilRecorded } from "@/lib/session"
import { isHarness, parseQuestionsFile } from "@caidlc/core"
import { signedExportPath } from "@/lib/export"
import { answerGate, answerQuestions, cancelRun, deleteIntent, openGate, repairRun, restartRun, WorkerUnavailable, type GateAnswer, type QuestionsAnswer } from "@/lib/worker"

export type GateFormState = { error?: string; answered?: string }

const decisions = new Set(["approve", "request-changes", "accept-as-is", "skip-to", "retry", "skip", "autonomous", "gated", "abort"])

/** Answers a run's open gate. Any member who may answer in the run's space can; the worker checks the rest. */
export async function answerGateAction(runId: string, _previous: GateFormState, form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  let person: { id: string; name: string | null; email: string }
  try {
    person = (await authorize(header.spaceId, "answer")).person
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot answer gates." }
    throw error
  }
  const decision = String(form.get("decision") ?? "")
  if (!decisions.has(decision)) return { error: "Pick a decision." }
  const feedback = String(form.get("feedback") ?? "").trim()
  const skipTo = String(form.get("skipTo") ?? "")
  if (decision === "request-changes" && feedback.length === 0) {
    return { error: "Say what should change, so the agent knows what to revise." }
  }
  if (decision === "skip-to" && skipTo.length === 0) return { error: "Pick the stage to continue from." }
  const answer: GateAnswer = {
    decision: decision as GateAnswer["decision"],
    ...(feedback ? { feedback } : {}),
    ...(decision === "skip-to" ? { skipTo } : {}),
    ...(decision === "approve" && form.getAll("skipStages").length > 0
      ? { skipStages: form.getAll("skipStages").map(String).slice(0, 50) }
      : {}),
    by: { id: person.id, name: person.name ?? person.email },
  }
  try {
    await answerGate(runId, answer)
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The worker refused the answer." }
  }
  revalidatePath(`/intents/${runId}`)
  revalidatePath("/")
  return { answered: decision }
}

/**
 * Answers a stage's open questions in the mode the person chose: Guide me (one field per question),
 * Edit file (the questions document with [Answer]: lines), or Chat (a free reply to the agent).
 */
export async function answerQuestionsAction(runId: string, _previous: GateFormState, form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "answer")
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot answer questions." }
    throw error
  }
  const mode = String(form.get("mode") ?? "")
  let answer: QuestionsAnswer
  try {
    const gate = await openGate(runId)
    if (!gate || gate.kind !== "question") return { error: "These questions were already answered." }
    const questions = gate.questions ?? []
    if (mode === "chat") {
      const message = String(form.get("message") ?? "").trim()
      if (!message) return { error: "Write a reply." }
      answer = { mode: "chat", answers: [], message }
    } else if (mode === "file") {
      const answers = parseQuestionsFile(String(form.get("file") ?? ""), questions)
      if (answers.every((item) => item.answer.length === 0)) return { error: "Fill in at least one [Answer]: line." }
      answer = { mode: "file", answers }
    } else if (mode === "guide") {
      const answers = questions.map((question) => {
        const typed = String(form.get(`other:${question.questionId}`) ?? "").trim()
        const picked = String(form.get(`answer:${question.questionId}`) ?? "").trim()
        return { questionId: question.questionId, answer: typed || (picked === "__other" ? "" : picked) }
      })
      if (answers.every((item) => item.answer.length === 0)) return { error: "Answer at least one question." }
      answer = { mode: "guide", answers }
    } else {
      return { error: "Pick how to answer." }
    }
    await answerQuestions(runId, answer)
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The worker refused the answer." }
  }
  revalidatePath(`/intents/${runId}`)
  revalidatePath("/")
  return { answered: mode }
}

/** Cancels a waiting or failed run. Any member who may answer its gates may cancel it; the worker refuses a running one. */
/** Repair execution (slice 33): for a run whose lanes are out of step with their runs. */
export async function repairRunAction(runId: string, _previous: GateFormState, _form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "answer")
    const result = await repairRun(runId)
    revalidatePath(`/intents/${runId}`)
    const parts = [
      result.lost.length ? `marked ${result.lost.join(", ")} failed (their runs were lost)` : null,
      result.nudged ? "woke the run to settle finished lanes now" : null,
    ].filter(Boolean)
    return { answered: parts.length ? `Repaired: ${parts.join("; ")}.` : "Nothing needed repair." }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot repair runs." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The repair did not run." }
  }
}

export async function cancelRunAction(runId: string, _previous: GateFormState, _form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "answer")
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot cancel runs." }
    throw error
  }
  try {
    await cancelRun(runId)
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The worker refused to cancel." }
  }
  revalidatePath(`/intents/${runId}`)
  revalidatePath("/")
  return { answered: "cancelled" }
}

/**
 * Delete intent (slice 38, as the sample): a space's Owner or Admin deletes the intent this run belongs to, with
 * all its runs, artifacts, graph, discussions and notifications. A waiting run is cancelled first; a run in
 * progress is refused. Branches already pushed stay in the repository.
 */
export async function deleteIntentAction(runId: string, _previous: GateFormState, _form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "delete-intent")
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Only a space's Owners and Admins can delete intents." }
    throw error
  }
  try {
    await deleteIntent(runId)
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The intent was not deleted." }
  }
  revalidatePath("/work")
  revalidatePath("/review")
  revalidatePath("/")
  redirect("/work")
}

/**
 * Restart from this stage (ADR 0008): a new run of the same intent carries the stages before it and runs
 * the rest with the person's guidance. "Revise answer" uses the same path with the revised answer.
 */
export async function restartAction(runId: string, _previous: GateFormState, form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  let personId: string
  try {
    personId = (await authorize(header.spaceId, "answer")).person.id
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot restart runs." }
    throw error
  }
  const fromStage = String(form.get("fromStage") ?? "")
  const revisedText = String(form.get("revisedText") ?? "")
  const revisedAnswer = String(form.get("revisedAnswer") ?? "").trim()
  let guidance = String(form.get("guidance") ?? "").trim()
  if (revisedText && !revisedAnswer) return { error: "Write the new answer." }
  if (revisedText && !guidance) guidance = `The answer to "${revisedText}" is now: ${revisedAnswer}`
  if (!fromStage) return { error: "Pick the stage to restart from." }
  if (!guidance) return { error: "Say what should go differently, so the restarted stages know." }
  let next: string
  try {
    const started = await restartRun(runId, {
      fromStage,
      guidance,
      skipStages: form.getAll("skipStages").map(String).slice(0, 50),
      ...(revisedText ? { revisedAnswers: [{ stageId: fromStage, text: revisedText, answer: revisedAnswer }] } : {}),
      startedBy: personId,
    })
    next = started.runId
    await untilRecorded(next)
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The run did not restart." }
  }
  revalidatePath(`/intents/${runId}`)
  revalidatePath("/work")
  redirect(`/intents/${next}`)
}

export type ExportLinkState = { error?: string; url?: string; expires?: number; harness?: string }

/** A short-lived download link for the run's workspace export (slice 23). Any member who can read the run may export. */
export async function exportLinkAction(runId: string, _previous: ExportLinkState, form: FormData): Promise<ExportLinkState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "read")
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "You are not a member of this run's space." }
    throw error
  }
  const harness = String(form.get("harness") ?? "")
  if (!isHarness(harness)) return { error: "Pick the CLI to export for." }
  try {
    const link = signedExportPath(runId, harness)
    return { url: link.path, expires: link.expires, harness }
  } catch (error) {
    return { error: error instanceof Error ? error.message : "The export link could not be made." }
  }
}
