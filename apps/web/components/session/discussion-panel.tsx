import Link from "next/link"
import { QUORUM_AUTHOR, QUORUM_BUSY_MS, type Mentionable, type Message, type Thread } from "@caidlc/core"
import { cn } from "@workspace/ui/lib/utils"
import { discussions, personNames } from "@/lib/discussions"
import {
  MarkRead,
  MessageComposer,
  NewThreadForm,
  QuorumRetry,
  RedactButton,
  ThreadStatusButton,
} from "./discussion-client"
import { MessageBody } from "./message-body"

type LinkTo = (next: Record<string, string | undefined>) => string

function anchorLabel(thread: Thread, titles: Map<string, string>): string {
  if (thread.anchor.kind === "intent") return "the intent"
  const ref = thread.anchor.ref ?? ""
  if (thread.anchor.kind === "artifact") return titles.get(ref) ?? ref
  if (thread.anchor.kind === "question") return `question ${ref}`
  return `stage ${ref}`
}

/** A person's name by id from the looked-up names; Quorum by its own. */
function nameOf(names: Map<string, string>, id: string | null): string {
  if (!id) return "a member"
  if (id === QUORUM_AUTHOR.id) return QUORUM_AUTHOR.name
  return names.get(id) ?? "a member"
}

/** A message's first words as plain text, for labels: Markdown markers are dropped. */
function firstWords(body: string): string {
  const line =
    body
      .trim()
      .split(/\r?\n/)
      .find((text) => text.trim() !== "" && !/^\s*(```|~~~)/.test(text)) ?? ""
  const plain = line
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d{1,9}[.)])\s+/, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`|\*)/g, "")
    .trim()
  return plain.length > 60 ? `${plain.slice(0, 57)}…` : plain
}

/** How a `@quorum` ask stands, under the ask. A pending ask left far past the busy limit can be retried. */
function AskStatus(props: { message: Message; runId: string; threadId: string; canPost: boolean }) {
  const assist = props.message.assist
  if (!assist || props.message.redactedAt) return null
  const stale = assist.status === "pending" && Date.now() - Date.parse(assist.at) > QUORUM_BUSY_MS + 150_000
  if (assist.status === "answered") return null
  return (
    <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
      {assist.status === "pending" && !stale ? (
        <span className="text-muted-foreground">Quorum is answering…</span>
      ) : (
        <span className="text-destructive">
          Quorum did not answer{assist.error ? `: ${assist.error}` : stale ? ": the ask did not finish." : "."}
        </span>
      )}
      {props.canPost && (assist.status === "failed" || stale) ? (
        <QuorumRetry runId={props.runId} threadId={props.threadId} messageId={props.message.id} />
      ) : null}
    </div>
  )
}

function when(iso: string): string {
  const date = new Date(iso)
  return `${date.toISOString().slice(0, 10)} ${date.toISOString().slice(11, 16)}`
}

/**
 * The Discussion tab: a run's threads, filtered and searched, or one thread with its messages.
 * Threads attach to the intent, a work product, a stage, or a question (ADR 0002).
 */
export async function DiscussionPanel(props: {
  runId: string
  viewer: string
  canPost: boolean
  canRedact: boolean
  members: Mentionable[]
  artifacts: { key: string; title: string }[]
  stages: string[]
  search: { thread?: string; status?: string; q?: string; anchor?: string }
  link: LinkTo
}) {
  const store = await discussions()
  const titles = new Map(
    props.artifacts.map((artifact) => [artifact.key, artifact.title])
  )
  const mentionOptions = props.members.map((member) => ({
    handle: member.handle,
    name: member.name,
  }))

  if (props.search.thread) {
    const thread = await store.thread(props.search.thread, props.viewer)
    if (!thread || thread.executionId !== props.runId) {
      return (
        <p className="text-muted-foreground">This thread does not exist.</p>
      )
    }
    const messages = await store.messages(thread.id)
    // Read before this view marks anything: the New divider sits above the first message the viewer has not seen.
    const lastRead = (await store.lastRead?.(thread.id, props.viewer)) ?? 0
    const firstNew = messages.find(
      (message) => message.seq > lastRead && message.authorId !== props.viewer && !message.redactedAt
    )
    const accepted = messages.find((message) => message.id === thread.acceptedMessageId)
    const names = await personNames([thread.resolvedBy, ...messages.map((message) => message.redactedBy)])
    for (const message of messages) if (!names.has(message.authorId)) names.set(message.authorId, message.authorName)
    const candidates = messages
      .filter((message) => !message.redactedAt)
      .map((message) => ({
        id: message.id,
        label: `#${messages.indexOf(message) + 1} ${message.authorName}: ${firstWords(message.body)}`,
      }))
    return (
      <article className="space-y-3">
        <MarkRead
          runId={props.runId}
          threadId={thread.id}
          latest={messages.at(-1)?.seq ?? 0}
          divider={firstNew ? "thread-new" : undefined}
          end="thread-end"
        />
        <Link
          href={props.link({ thread: undefined })}
          className="text-xs text-muted-foreground hover:underline"
        >
          ← Discussion
        </Link>
        <header className="space-y-1">
          <h2 className="font-medium">{thread.title}</h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span
              className={cn(
                "rounded-full px-2 py-0.5 font-semibold",
                thread.status === "OPEN"
                  ? "bg-brand/15 text-brand"
                  : "bg-muted text-muted-foreground"
              )}
            >
              {thread.status === "OPEN" ? "Open" : "Resolved"}
            </span>
            <span>about {anchorLabel(thread, titles)}</span>
            {thread.status === "RESOLVED" && thread.resolvedAt ? (
              <span>
                · resolved by {nameOf(names, thread.resolvedBy)} {when(thread.resolvedAt)}
              </span>
            ) : null}
            {props.canPost ? (
              <ThreadStatusButton
                runId={props.runId}
                threadId={thread.id}
                status={thread.status}
                candidates={candidates}
              />
            ) : null}
          </div>
          {thread.status === "RESOLVED" && (thread.resolution || accepted) ? (
            <section aria-label="Resolution" className="space-y-1 rounded-md border-l-4 border-l-brand bg-muted/30 p-2">
              <p className="text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Resolution</p>
              {thread.resolution ? (
                <MessageBody body={thread.resolution} members={props.members} viewer={props.viewer} />
              ) : null}
              {accepted ? (
                <p className="text-xs">
                  <a href={`#message-${accepted.id}`} className="text-brand hover:underline">
                    Accepted: {accepted.authorName}, {firstWords(accepted.body)}
                  </a>
                </p>
              ) : null}
            </section>
          ) : null}
        </header>
        <ol className="space-y-2">
          {messages.map((message) => (
            <li key={message.id} className="space-y-2">
              {message === firstNew ? (
                <div id="thread-new" role="separator" className="flex items-center gap-2 text-[11px] font-semibold text-brand">
                  <span className="h-px flex-1 bg-brand/40" />
                  New
                  <span className="h-px flex-1 bg-brand/40" />
                </div>
              ) : null}
              <div
                id={`message-${message.id}`}
                className={cn(
                  "rounded-md border bg-card p-2",
                  message.authorId === QUORUM_AUTHOR.id && "border-dashed bg-muted/30",
                  message.id === thread.acceptedMessageId && "border-brand ring-1 ring-brand/40"
                )}
              >
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium">{message.authorName}</span>
                {message.authorId === QUORUM_AUTHOR.id ? (
                  <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">assistant</span>
                ) : null}
                {message.id === thread.acceptedMessageId ? (
                  <span className="rounded bg-brand/15 px-1 text-[10px] font-semibold text-brand">Accepted</span>
                ) : null}
                <span className="text-muted-foreground">
                  {when(message.createdAt)}
                </span>
                {props.canRedact && !message.redactedAt ? (
                  <span className="ml-auto">
                    <RedactButton
                      runId={props.runId}
                      threadId={thread.id}
                      messageId={message.id}
                    />
                  </span>
                ) : null}
              </div>
              {message.redactedAt ? (
                <p className="mt-1 text-xs text-muted-foreground italic">
                  [redacted by {nameOf(names, message.redactedBy)}]
                </p>
              ) : (
                <div className="mt-1">
                  <MessageBody body={message.body} members={props.members} viewer={props.viewer} />
                </div>
              )}
              <AskStatus message={message} runId={props.runId} threadId={thread.id} canPost={props.canPost} />
              </div>
            </li>
          ))}
        </ol>
        <div id="thread-end" aria-hidden className="h-px" />
        {props.canPost ? (
          <MessageComposer
            runId={props.runId}
            threadId={thread.id}
            members={mentionOptions}
          />
        ) : null}
      </article>
    )
  }

  const status =
    props.search.status === "resolved"
      ? "RESOLVED"
      : props.search.status === "all"
        ? undefined
        : "OPEN"
  const threads = await store.threads(props.runId, props.viewer, {
    ...(status ? { status } : {}),
    ...(props.search.q ? { q: props.search.q } : {}),
  })
  const anchors = [
    { value: "intent", label: "The intent" },
    ...props.artifacts.map((artifact) => ({
      value: `artifact:${artifact.key}`,
      label: `Work product: ${artifact.title}`,
    })),
    ...props.stages.map((stage) => ({
      value: `stage:${stage}`,
      label: `Stage: ${stage}`,
    })),
  ]
  const initial =
    props.search.anchor &&
    anchors.some((item) => item.value === props.search.anchor)
      ? props.search.anchor
      : "intent"
  const filters = [
    { id: "open", label: "Open" },
    { id: "resolved", label: "Resolved" },
    { id: "all", label: "All" },
  ]
  const current =
    props.search.status === "resolved" || props.search.status === "all"
      ? props.search.status
      : "open"

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div
          className="inline-flex rounded-md border p-0.5 text-xs"
          role="group"
          aria-label="Show"
        >
          {filters.map((filter) => (
            <Link
              key={filter.id}
              href={props.link({
                status: filter.id === "open" ? undefined : filter.id,
              })}
              className={
                current === filter.id
                  ? "rounded bg-muted px-2 py-0.5 font-medium"
                  : "px-2 py-0.5 text-muted-foreground"
              }
            >
              {filter.label}
            </Link>
          ))}
        </div>
        <form className="ml-auto flex" action="" method="get">
          <input type="hidden" name="tab" value="discussion" />
          {props.search.status ? (
            <input type="hidden" name="status" value={props.search.status} />
          ) : null}
          <input
            name="q"
            defaultValue={props.search.q ?? ""}
            placeholder="Search discussion"
            aria-label="Search discussion"
            className="h-7 w-40 rounded-md border bg-background px-2 text-xs"
          />
        </form>
      </div>
      {threads.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {props.search.q
            ? `No thread mentions "${props.search.q}".`
            : current === "open"
              ? "No open threads."
              : "No threads."}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Link
                href={props.link({ thread: thread.id })}
                className={cn(
                  "block rounded-md border p-2 hover:bg-muted/40",
                  thread.unread > 0 && "border-l-4 border-l-brand"
                )}
              >
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "truncate text-sm",
                      thread.unread > 0 && "font-semibold"
                    )}
                  >
                    {thread.title}
                  </span>
                  {thread.unread > 0 ? (
                    <span className="ml-auto rounded-full bg-brand px-1.5 text-[10px] font-semibold text-white">
                      {thread.unread} new
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 flex gap-2 text-[11px] text-muted-foreground">
                  <span>{thread.status === "OPEN" ? "Open" : "Resolved"}</span>
                  <span>· {anchorLabel(thread, titles)}</span>
                  <span>
                    · {thread.messages} message
                    {thread.messages === 1 ? "" : "s"}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {props.canPost ? (
        <NewThreadForm
          runId={props.runId}
          members={mentionOptions}
          anchors={anchors}
          initial={initial}
          threadLink={props
            .link({ thread: "__THREAD__", anchor: undefined })
            .replace("__THREAD__", "")}
        />
      ) : null}
    </div>
  )
}
