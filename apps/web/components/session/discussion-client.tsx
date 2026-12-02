"use client"

import { useRouter } from "next/navigation"
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react"
import { Button } from "@workspace/ui/components/button"
import {
  markReadAction,
  openThreadAction,
  postMessageAction,
  redactMessageAction,
  retryQuorumAction,
  setThreadStatusAction,
  type DiscussionState,
} from "@/app/(shell)/intents/[runId]/discussion-actions"

export type MentionOption = { handle: string; name: string }

/** A textarea that suggests @mentions from the space's members as you type. */
function MentionTextarea(props: {
  name: string
  members: MentionOption[]
  placeholder: string
  rows?: number
  autoFocus?: boolean
}) {
  const [value, setValue] = useState("")
  const [query, setQuery] = useState<{ start: number; text: string } | null>(
    null
  )
  const ref = useRef<HTMLTextAreaElement | null>(null)
  const matches = query
    ? props.members
        .filter(
          (member) =>
            member.handle.startsWith(query.text.toLowerCase()) ||
            member.name.toLowerCase().includes(query.text.toLowerCase())
        )
        .slice(0, 6)
    : []

  const track = (text: string, caret: number) => {
    const before = text.slice(0, caret)
    const match = /(^|[^A-Za-z0-9_.@-])@([A-Za-z0-9._-]*)$/.exec(before)
    setQuery(
      match
        ? { start: caret - (match[2]?.length ?? 0) - 1, text: match[2] ?? "" }
        : null
    )
  }

  const pick = (member: MentionOption) => {
    if (!query || !ref.current) return
    const caret = ref.current.selectionStart
    const next = `${value.slice(0, query.start)}@${member.handle} ${value.slice(caret)}`
    setValue(next)
    setQuery(null)
    const at = query.start + member.handle.length + 2
    requestAnimationFrame(() => {
      ref.current?.focus()
      ref.current?.setSelectionRange(at, at)
    })
  }

  return (
    <div className="relative">
      <textarea
        ref={ref}
        name={props.name}
        value={value}
        rows={props.rows ?? 3}
        maxLength={8000}
        autoFocus={props.autoFocus}
        placeholder={props.placeholder}
        onChange={(event) => {
          setValue(event.target.value)
          track(event.target.value, event.target.selectionStart)
        }}
        onKeyDown={(event) => {
          if (
            matches.length > 0 &&
            (event.key === "Enter" || event.key === "Tab")
          ) {
            event.preventDefault()
            pick(matches[0] as MentionOption)
          }
          if (event.key === "Escape") setQuery(null)
        }}
        className="w-full rounded-md border bg-background p-2 text-sm"
        aria-label={props.placeholder}
      />
      {matches.length > 0 ? (
        <ul
          role="listbox"
          aria-label="Mention a member"
          className="absolute left-2 z-10 mt-1 w-56 rounded-md border bg-popover p-1 text-xs shadow-md"
        >
          {matches.map((member, index) => (
            <li key={member.handle}>
              <button
                type="button"
                role="option"
                aria-selected={index === 0}
                onMouseDown={(event) => {
                  event.preventDefault()
                  pick(member)
                }}
                className="flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-muted"
              >
                <span className="font-medium">{member.name}</span>
                <span className="text-muted-foreground">@{member.handle}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function Problem({ state }: { state: DiscussionState }) {
  return state.error ? (
    <p className="text-xs font-medium text-destructive" role="alert">
      {state.error}
    </p>
  ) : null
}

/** Starts a thread on the intent, a work product, or a stage. */
export function NewThreadForm(props: {
  runId: string
  members: MentionOption[]
  anchors: { value: string; label: string }[]
  initial: string
  /** The thread's URL without its id; the new thread's id is appended. */
  threadLink: string
}) {
  const router = useRouter()
  const [state, action, pending] = useActionState<DiscussionState, FormData>(
    openThreadAction.bind(null, props.runId),
    {}
  )
  const [anchor, setAnchor] = useState(props.initial)
  const opened = useRef<string | null>(null)
  const { threadLink } = props
  useEffect(() => {
    // Go to the new thread once.
    if (state.threadId && opened.current !== state.threadId) {
      opened.current = state.threadId
      router.push(`${threadLink}${state.threadId}`)
    }
  }, [state.threadId, router, threadLink])
  const [kind, ref] = anchor.includes(":")
    ? [
        anchor.slice(0, anchor.indexOf(":")),
        anchor.slice(anchor.indexOf(":") + 1),
      ]
    : [anchor, ""]
  return (
    <form action={action} className="space-y-2 rounded-md border p-3">
      <input type="hidden" name="anchorKind" value={kind} />
      <input type="hidden" name="anchorRef" value={ref} />
      <label className="block space-y-1 text-xs">
        <span className="font-medium">About</span>
        <select
          value={anchor}
          onChange={(event) => setAnchor(event.target.value)}
          className="h-8 w-full rounded-md border bg-background px-2"
        >
          {props.anchors.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <input
        name="title"
        maxLength={200}
        placeholder="Title (optional)"
        className="h-8 w-full rounded-md border bg-background px-2 text-sm"
        aria-label="Title"
      />
      <MentionTextarea
        name="body"
        members={props.members}
        placeholder="Start the discussion. Markdown works; @ to mention someone, @quorum to ask Quorum."
      />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          Start thread
        </Button>
        <Problem state={state} />
      </div>
    </form>
  )
}

export function MessageComposer(props: {
  runId: string
  threadId: string
  members: MentionOption[]
}) {
  const [state, action, pending] = useActionState<DiscussionState, FormData>(
    postMessageAction.bind(null, props.runId, props.threadId),
    {}
  )
  const [round, setRound] = useState(0)
  useEffect(() => {
    if (state.done) setRound((value) => value + 1)
  }, [state])
  return (
    <form action={action} className="space-y-2">
      {/* A fresh field after each sent message. */}
      <MentionTextarea
        key={round}
        name="body"
        members={props.members}
        placeholder="Reply. Markdown works; @ to mention someone, @quorum to ask Quorum."
        rows={2}
      />
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          Send
        </Button>
        <Problem state={state} />
      </div>
    </form>
  )
}

/**
 * Resolve with a resolution summary (what did we decide) and, optionally, the accepted message; or Reopen, which
 * clears both (slice 47, as the sample).
 */
export function ThreadStatusButton(props: {
  runId: string
  threadId: string
  status: "OPEN" | "RESOLVED"
  /** Messages that can be accepted as the outcome, newest last. */
  candidates?: { id: string; label: string }[]
}) {
  const [pending, start] = useTransition()
  const [state, setState] = useState<DiscussionState>({})
  const [resolving, setResolving] = useState(false)
  const [summary, setSummary] = useState("")
  const [accepted, setAccepted] = useState("")
  if (props.status === "RESOLVED") {
    return (
      <span className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending}
          onClick={() =>
            start(async () =>
              setState(await setThreadStatusAction(props.runId, props.threadId, "OPEN"))
            )
          }
        >
          Reopen
        </Button>
        <Problem state={state} />
      </span>
    )
  }
  if (!resolving) {
    return (
      <Button type="button" size="sm" variant="outline" onClick={() => setResolving(true)}>
        Resolve
      </Button>
    )
  }
  return (
    <form
      className="w-full basis-full space-y-2 rounded-md border bg-muted/30 p-3 text-foreground"
      onSubmit={(event) => {
        event.preventDefault()
        start(async () => {
          const result = await setThreadStatusAction(props.runId, props.threadId, "RESOLVED", {
            summary,
            acceptedMessageId: accepted,
          })
          setState(result)
          if (!result.error) setResolving(false)
        })
      }}
    >
      <label className="block space-y-1 text-xs">
        <span className="font-medium">Resolution summary</span>
        <textarea
          value={summary}
          onChange={(event) => setSummary(event.target.value)}
          maxLength={2000}
          rows={3}
          autoFocus
          placeholder="What did we decide? It stays with the thread."
          className="w-full rounded-md border bg-background p-2 text-sm"
        />
      </label>
      {props.candidates && props.candidates.length > 0 ? (
        <label className="block space-y-1 text-xs">
          <span className="font-medium">Accepted message (optional)</span>
          <select
            value={accepted}
            onChange={(event) => setAccepted(event.target.value)}
            className="h-8 w-full rounded-md border bg-background px-2"
          >
            <option value="">None</option>
            {props.candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Resolving…" : "Resolve thread"}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setResolving(false)}>
          Cancel
        </Button>
        <Problem state={state} />
      </div>
    </form>
  )
}

/** Retries a failed `@quorum` ask; it keeps the original message and request id. */
export function QuorumRetry(props: { runId: string; threadId: string; messageId: string }) {
  const [pending, start] = useTransition()
  const [state, setState] = useState<DiscussionState>({})
  return (
    <span className="flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () => setState(await retryQuorumAction(props.runId, props.threadId, props.messageId)))
        }
        className="font-medium text-brand hover:underline"
      >
        {pending ? "Retrying…" : "Retry"}
      </button>
      <Problem state={state} />
    </span>
  )
}

export function RedactButton(props: {
  runId: string
  threadId: string
  messageId: string
}) {
  const [confirming, setConfirming] = useState(false)
  const [pending, start] = useTransition()
  const [state, setState] = useState<DiscussionState>({})
  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="text-[10px] text-muted-foreground hover:text-destructive"
      >
        Redact
      </button>
    )
  }
  return (
    <span className="flex items-center gap-1 text-[10px]">
      <span className="text-muted-foreground">
        Remove these words for everyone?
      </span>
      <button
        type="button"
        disabled={pending}
        onClick={() =>
          start(async () =>
            setState(
              await redactMessageAction(
                props.runId,
                props.threadId,
                props.messageId
              )
            )
          )
        }
        className="font-medium text-destructive"
      >
        {pending ? "Redacting…" : "Yes, redact"}
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="text-muted-foreground"
      >
        Keep
      </button>
      <Problem state={state} />
    </span>
  )
}

/**
 * Unread clears only once the newest message has been seen (slice 47, as the sample): the end of the thread is on
 * screen in a visible tab. Opening the thread scrolls to the New divider, when there is one.
 */
export function MarkRead(props: {
  runId: string
  threadId: string
  latest: number
  /** The id of the New divider, when the viewer has unread messages. */
  divider?: string
  /** The element after the newest message. */
  end: string
}) {
  const marked = useRef(0)
  const scrolled = useRef<string | null>(null)
  useEffect(() => {
    if (props.divider && scrolled.current !== props.threadId) {
      scrolled.current = props.threadId
      document.getElementById(props.divider)?.scrollIntoView({ block: "center" })
    }
  }, [props.divider, props.threadId])
  useEffect(() => {
    const end = document.getElementById(props.end)
    if (!end || props.latest === 0) return
    let inView = false
    const mark = () => {
      if (!inView || document.visibilityState !== "visible" || marked.current >= props.latest) return
      marked.current = props.latest
      void markReadAction(props.runId, props.threadId, props.latest)
    }
    const observer = new IntersectionObserver((entries) => {
      inView = entries.some((entry) => entry.isIntersecting)
      mark()
    })
    observer.observe(end)
    document.addEventListener("visibilitychange", mark)
    return () => {
      observer.disconnect()
      document.removeEventListener("visibilitychange", mark)
    }
  }, [props.runId, props.threadId, props.latest, props.end])
  return null
}
