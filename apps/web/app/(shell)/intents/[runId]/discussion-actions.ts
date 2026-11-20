"use server"

import { revalidatePath } from "next/cache"
import {
  anchorKinds,
  discussionRecipients,
  mentionsIn,
  threadAnchorSchema,
  threadTitle,
  type AnchorKind,
} from "@caidlc/core"
import { AccessDenied, authorize } from "@/lib/auth"
import { discussions, mentionables } from "@/lib/discussions"
import { notifications } from "@/lib/notifications"
import { sessionHeader } from "@/lib/session"

export type DiscussionState = {
  error?: string
  done?: string
  threadId?: string
}

async function runSpace(runId: string): Promise<string> {
  const header = await sessionHeader(runId)
  if (!header) throw new AccessDenied(403)
  return header.spaceId
}

function displayName(person: { name: string | null; email: string }): string {
  return person.name ?? person.email.split("@")[0] ?? "member"
}

function failure(error: unknown, fallback: string): DiscussionState {
  if (error instanceof AccessDenied)
    return { error: "Your role in this space cannot do that." }
  return {
    error: error instanceof Error ? error.message.split("\n")[0] : fallback,
  }
}

/** Starts a thread on the intent, an artifact, a stage, or a question, with its first message. */
export async function openThreadAction(
  runId: string,
  _previous: DiscussionState,
  form: FormData
): Promise<DiscussionState> {
  try {
    const spaceId = await runSpace(runId)
    const { person } = await authorize(spaceId, "post")
    const kind = String(form.get("anchorKind") ?? "intent")
    if (!(anchorKinds as readonly string[]).includes(kind))
      return { error: "Pick what this thread is about." }
    const ref = String(form.get("anchorRef") ?? "").trim()
    const anchor = threadAnchorSchema.parse({
      kind: kind as AnchorKind,
      ref: kind === "intent" ? null : ref || null,
    })
    const body = String(form.get("body") ?? "").trim()
    if (!body) return { error: "Write the first message." }
    const members = await mentionables(spaceId)
    const mentions = mentionsIn(body, members)
    const thread = await (
      await discussions()
    ).open({
      spaceId,
      executionId: runId,
      anchor,
      title: threadTitle(String(form.get("title") ?? ""), body),
      author: { id: person.id, name: displayName(person) },
      body,
      mentions,
    })
    await tell({ spaceId, runId, threadId: thread.id, threadTitle: thread.title, author: person.id, authorName: displayName(person), body, mentions, participants: [], key: `thread:${thread.id}` })
    revalidatePath(`/intents/${runId}`)
    return { done: "opened", threadId: thread.id }
  } catch (error) {
    return failure(error, "The thread was not started.")
  }
}

export async function postMessageAction(
  runId: string,
  threadId: string,
  _previous: DiscussionState,
  form: FormData
): Promise<DiscussionState> {
  try {
    const spaceId = await runSpace(runId)
    const { person } = await authorize(spaceId, "post")
    const store = await discussions()
    const thread = await store.thread(threadId, person.id)
    if (!thread || thread.executionId !== runId)
      return { error: "This thread does not exist." }
    const body = String(form.get("body") ?? "")
    const mentions = mentionsIn(body, await mentionables(spaceId))
    const participants = (await store.messages(threadId)).map((message) => message.authorId)
    const message = await store.post({
      threadId,
      author: { id: person.id, name: displayName(person) },
      body,
      mentions,
    })
    await tell({ spaceId, runId, threadId, threadTitle: thread.title, author: person.id, authorName: displayName(person), body, mentions, participants, key: `message:${message.id}` })
    revalidatePath(`/intents/${runId}`)
    return { done: "posted" }
  } catch (error) {
    return failure(error, "The message was not sent.")
  }
}

export async function setThreadStatusAction(
  runId: string,
  threadId: string,
  status: "OPEN" | "RESOLVED"
): Promise<DiscussionState> {
  try {
    const spaceId = await runSpace(runId)
    const { person } = await authorize(spaceId, "post")
    const store = await discussions()
    const thread = await store.thread(threadId, person.id)
    if (!thread || thread.executionId !== runId)
      return { error: "This thread does not exist." }
    await store.setStatus(threadId, status, person.id)
    revalidatePath(`/intents/${runId}`)
    return { done: status }
  } catch (error) {
    return failure(error, "The thread did not change.")
  }
}

/** Owner and Admin only: removes a message's words from the record. */
export async function redactMessageAction(
  runId: string,
  threadId: string,
  messageId: string
): Promise<DiscussionState> {
  try {
    const spaceId = await runSpace(runId)
    const { person } = await authorize(spaceId, "redact")
    const store = await discussions()
    const messages = await store.messages(threadId)
    const thread = await store.thread(threadId, person.id)
    if (
      !thread ||
      thread.executionId !== runId ||
      !messages.some((message) => message.id === messageId)
    ) {
      return { error: "This message does not exist." }
    }
    await store.redact(messageId, person.id)
    revalidatePath(`/intents/${runId}`)
    return { done: "redacted" }
  } catch (error) {
    return failure(error, "The message was not redacted.")
  }
}

/** Marks a thread read for the viewer, when they open it. */
export async function markReadAction(
  runId: string,
  threadId: string
): Promise<void> {
  try {
    const spaceId = await runSpace(runId)
    const { person } = await authorize(spaceId, "read")
    const store = await discussions()
    const thread = await store.thread(threadId, person.id)
    if (!thread || thread.executionId !== runId) return
    await store.markRead(threadId, person.id)
  } catch {
    // Reading is best effort; the next open marks it again.
  }
}

/** Mentioned members, then earlier participants, hear about a message; never its author. Best effort. */
async function tell(input: {
  spaceId: string
  runId: string
  threadId: string
  threadTitle: string
  author: string
  authorName: string
  body: string
  mentions: readonly string[]
  participants: readonly string[]
  key: string
}): Promise<void> {
  try {
    const store = await notifications()
    const line = input.body.trim().split(/\r?\n/)[0] ?? ""
    for (const recipient of discussionRecipients({ author: input.author, mentions: input.mentions, participants: input.participants })) {
      await store.notify({
        personId: recipient.personId,
        spaceId: input.spaceId,
        runId: input.runId,
        kind: recipient.kind,
        title:
          recipient.kind === "mention"
            ? `${input.authorName} mentioned you in "${input.threadTitle}"`
            : `${input.authorName} replied in "${input.threadTitle}"`,
        body: line.length > 160 ? `${line.slice(0, 157)}…` : line,
        href: `/intents/${input.runId}?tab=discussion&thread=${input.threadId}`,
        key: input.key,
      })
    }
  } catch {
    // A message is sent even when a notification cannot be written.
  }
}
