import "server-only"

import { QUORUM_AUTHOR, QUORUM_BUSY_MS, type Message, type Thread } from "@caidlc/core"
import { discussions } from "@/lib/discussions"
import { notifications } from "@/lib/notifications"
import { artifactsOf, sessionHeader } from "@/lib/session"
import { askQuorum, WorkerUnavailable } from "@/lib/worker"

/**
 * `@quorum` asks (slice 47, as the sample). The ask is saved to the thread first, so teammates and later asks see
 * it; then Quorum answers here, after the response, one ask at a time per thread. An ask that cannot start within
 * about two and a half minutes fails as busy; a failed ask can be retried, and a retry keeps its request id.
 */

const chains = new Map<string, Promise<void>>()

export type QueuedAsk = { runId: string; spaceId: string; threadId: string; messageId: string; personId: string; submittedAt: number }

/** Queues an ask behind the thread's earlier ones and returns when it is answered or failed. */
export function queueQuorum(ask: QueuedAsk): Promise<void> {
  const previous = chains.get(ask.threadId) ?? Promise.resolve()
  const next = previous.then(() => answer(ask)).catch(() => undefined)
  chains.set(ask.threadId, next)
  void next.finally(() => {
    if (chains.get(ask.threadId) === next) chains.delete(ask.threadId)
  })
  return next
}

function about(thread: Thread, titles: Map<string, string>): string {
  if (thread.anchor.kind === "intent") return "the intent as a whole"
  const ref = thread.anchor.ref ?? ""
  if (thread.anchor.kind === "artifact") return `the work product "${titles.get(ref) ?? ref}"`
  if (thread.anchor.kind === "question") return `the agent's question ${ref}`
  return `the stage ${ref}`
}

/** The thread up to and including the ask; redacted messages are left out. */
export function transcriptTo(messages: readonly Message[], askId: string): { author: string; body: string }[] {
  const ask = messages.find((message) => message.id === askId)
  if (!ask) return []
  return messages
    .filter((message) => message.seq <= ask.seq && !message.redactedAt && message.body)
    .slice(-60)
    .map((message) => ({ author: message.authorName, body: message.body }))
}

async function answer(ask: QueuedAsk): Promise<void> {
  const store = await discussions()
  const messages = await store.messages(ask.threadId)
  const message = messages.find((item) => item.id === ask.messageId)
  // Redacted, answered or retried elsewhere since it was queued: nothing to do.
  if (!message || message.redactedAt || message.assist?.status !== "pending") return
  if (Date.now() - ask.submittedAt > QUORUM_BUSY_MS) {
    await store.setAssist?.(ask.messageId, "failed", "Quorum was busy and did not start in time. Retry the ask.")
    return
  }
  try {
    const thread = await store.thread(ask.threadId, ask.personId)
    const header = await sessionHeader(ask.runId)
    if (!thread || !header) throw new Error("The thread or its run is gone")
    const current = (await artifactsOf(ask.runId, new Map())).filter((artifact) => !artifact.superseded)
    const titles = new Map(current.map((artifact) => [artifact.key, artifact.title]))
    const anchored = thread.anchor.kind === "artifact" ? current.find((artifact) => artifact.key === thread.anchor.ref) : undefined
    const { answer: text } = await askQuorum({
      spaceId: ask.spaceId,
      personId: ask.personId,
      context: {
        intent: header.text,
        about: about(thread, titles),
        anchored: anchored ? { title: anchored.title, body: anchored.body } : null,
        artifacts: current.filter((artifact) => artifact !== anchored).map((artifact) => ({ title: artifact.title, body: artifact.body })),
        transcript: transcriptTo(messages, ask.messageId),
      },
    })
    await store.post({ threadId: ask.threadId, author: QUORUM_AUTHOR, body: text, mentions: [], answers: ask.messageId })
    await store.setAssist?.(ask.messageId, "answered")
    await tellAsker(ask, thread.title, text)
  } catch (error) {
    const reason =
      error instanceof WorkerUnavailable
        ? "The worker is not reachable."
        : error instanceof Error
          ? (error.message.split("\n")[0] ?? "Quorum did not answer.")
          : "Quorum did not answer."
    await store.setAssist?.(ask.messageId, "failed", reason).catch(() => undefined)
  }
}

async function tellAsker(ask: QueuedAsk, threadTitle: string, text: string): Promise<void> {
  try {
    const line = text.trim().split(/\r?\n/)[0] ?? ""
    await (await notifications()).notify({
      personId: ask.personId,
      spaceId: ask.spaceId,
      runId: ask.runId,
      kind: "reply",
      title: `Quorum answered in "${threadTitle}"`,
      body: line.length > 160 ? `${line.slice(0, 157)}…` : line,
      href: `/intents/${ask.runId}?tab=discussion&thread=${ask.threadId}`,
      key: `quorum:${ask.messageId}:${Date.now()}`,
    })
  } catch {
    // The answer is in the thread even when the notification cannot be written.
  }
}
