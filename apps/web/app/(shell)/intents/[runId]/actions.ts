"use server"

import { revalidatePath } from "next/cache"
import { AccessDenied, authorize } from "@/lib/auth"
import { sessionHeader } from "@/lib/session"
import { answerGate, WorkerUnavailable, type GateAnswer } from "@/lib/worker"

export type GateFormState = { error?: string; answered?: string }

const decisions = new Set(["approve", "request-changes", "accept-as-is", "skip-to"])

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
