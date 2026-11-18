"use server"

import { revalidatePath } from "next/cache"
import { AccessDenied, authorize } from "@/lib/auth"
import { sessionHeader } from "@/lib/session"
import { parseQuestionsFile } from "@caidlc/core"
import { answerGate, answerQuestions, cancelRun, openGate, WorkerUnavailable, type GateAnswer, type QuestionsAnswer } from "@/lib/worker"

export type GateFormState = { error?: string; answered?: string }

const decisions = new Set(["approve", "request-changes", "accept-as-is", "skip-to", "retry", "skip"])

/** Answers a run's open gate. Any member who may answer in the run's space can; the worker checks the rest. */
export async function answerGateAction(runId: string, _previous: GateFormState, form: FormData): Promise<GateFormState> {
  const header = await sessionHeader(runId)
  if (!header) return { error: "This run no longer exists." }
  try {
    await authorize(header.spaceId, "answer")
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
