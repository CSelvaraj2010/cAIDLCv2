import Link from "next/link"
import { mentionRuns, type Mentionable, type Thread } from "@caidlc/core"
import { cn } from "@workspace/ui/lib/utils"
import { discussions } from "@/lib/discussions"
import {
  MarkRead,
  MessageComposer,
  NewThreadForm,
  RedactButton,
  ThreadStatusButton,
} from "./discussion-client"

type LinkTo = (next: Record<string, string | undefined>) => string

function anchorLabel(thread: Thread, titles: Map<string, string>): string {
  if (thread.anchor.kind === "intent") return "the intent"
  const ref = thread.anchor.ref ?? ""
  if (thread.anchor.kind === "artifact") return titles.get(ref) ?? ref
  if (thread.anchor.kind === "question") return `question ${ref}`
  return `stage ${ref}`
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
    return (
      <article className="space-y-3">
        <MarkRead
          runId={props.runId}
          threadId={thread.id}
          latest={messages.at(-1)?.seq ?? 0}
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
            {props.canPost ? (
              <ThreadStatusButton
                runId={props.runId}
                threadId={thread.id}
                status={thread.status}
              />
            ) : null}
          </div>
        </header>
        <ol className="space-y-2">
          {messages.map((message) => (
            <li key={message.id} className="rounded-md border bg-card p-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium">{message.authorName}</span>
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
                  This message was redacted.
                </p>
              ) : (
                <p className="mt-1 text-sm whitespace-pre-wrap">
                  {mentionRuns(message.body, props.members).map((run, index) =>
                    run.mention ? (
                      <span
                        key={index}
                        title={run.mention.name}
                        className={cn(
                          "rounded px-0.5 font-medium",
                          run.mention.personId === props.viewer
                            ? "bg-gate/30"
                            : "bg-brand/10 text-brand"
                        )}
                      >
                        {run.text}
                      </span>
                    ) : (
                      <span key={index}>{run.text}</span>
                    )
                  )}
                </p>
              )}
            </li>
          ))}
        </ol>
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
