"use server"

import { revalidatePath } from "next/cache"
import { AccessDenied, authorize } from "@/lib/auth"
import { sessionHeader } from "@/lib/session"
import { answerGate, checkDelivery, syncTracker, WorkerUnavailable } from "@/lib/worker"

export type ReviewActionState = { error?: string; done?: string }

async function allowed(runId: string): Promise<string | null> {
  const header = await sessionHeader(runId)
  if (!header) return "This run no longer exists."
  try {
    await authorize(header.spaceId, "answer")
    return null
  } catch (error) {
    if (error instanceof AccessDenied) return "Your role in this space cannot do that."
    throw error
  }
}

function refresh(runId: string) {
  revalidatePath("/review")
  revalidatePath(`/intents/${runId}`)
  revalidatePath("/work")
}

/** Check delivery (slice 26): ask the host now instead of waiting for the next check. */
export async function checkDeliveryAction(runId: string): Promise<ReviewActionState> {
  const refused = await allowed(runId)
  if (refused) return { error: refused }
  try {
    const result = await checkDelivery(runId)
    refresh(runId)
    const failed = result.waits.find((wait) => wait.error)
    if (failed) return { error: failed.error }
    if (result.finished) return { done: "Every pull request merged, so the run finished." }
    const merged = result.waits.filter((wait) => wait.status === "MERGED").length
    return { done: `${merged} of ${result.waits.length} merged.` }
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The delivery could not be checked." }
  }
}

/** Retry tracker sync (slice 34): comments on the issue again, or closes it once the work merged. */
export async function syncTrackerAction(runId: string): Promise<ReviewActionState> {
  const refused = await allowed(runId)
  if (refused) return { error: refused }
  try {
    const status = await syncTracker(runId)
    refresh(runId)
    revalidatePath("/intake")
    return { done: status.state === "merged" ? `${status.key} is closed.` : `Commented on ${status.key}.` }
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The tracker sync was not retried." }
  }
}

/** Retry delivery: answers the run's delivery-failed gate with retry. */
export async function retryDeliveryAction(runId: string): Promise<ReviewActionState> {
  const refused = await allowed(runId)
  if (refused) return { error: refused }
  try {
    await answerGate(runId, { decision: "retry" })
    refresh(runId)
    return { done: "Retrying delivery." }
  } catch (error) {
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "Delivery was not retried." }
  }
}
