import { z } from "zod";

/**
 * Discussions (ADR 0002, slice 18). Threads and messages attached to an intent's run: the intent as a
 * whole, one of its artifacts (work products), a stage, or a question. A thread can be resolved and
 * reopened; an Owner can redact a message. The orchestrator never reads them.
 *
 * Slice 47, as the sample: resolving records a summary ("what did we decide") and optionally the accepted message;
 * resolve, reopen and redact are audited; a message that starts with `@quorum` asks Quorum, the space's assistant,
 * which replies in the thread.
 */

export const anchorKinds = ["intent", "artifact", "stage", "question"] as const;
export type AnchorKind = (typeof anchorKinds)[number];

export const threadAnchorSchema = z
  .object({
    kind: z.enum(anchorKinds),
    /** The artifact's stage, the stage id, or the question gate id. Null for the intent. */
    ref: z.string().min(1).max(200).nullable(),
  })
  .superRefine((value, context) => {
    if (value.kind === "intent" && value.ref !== null) context.addIssue({ code: "custom", message: "An intent thread names no item" });
    if (value.kind !== "intent" && value.ref === null) context.addIssue({ code: "custom", message: `A ${value.kind} thread names its ${value.kind}` });
  });

export type ThreadAnchor = z.infer<typeof threadAnchorSchema>;

export const MAX_MESSAGE = 8000;
export const MAX_RESOLUTION = 2000;

/** Quorum, the space's assistant: its replies carry this author id. */
export const QUORUM_AUTHOR = { id: "quorum", name: "Quorum" } as const;

/** An ask that has not started within this long is failed as busy, and can be retried (as the sample). */
export const QUORUM_BUSY_MS = 150_000;

export const assistStatuses = ["pending", "answered", "failed"] as const;
export type AssistStatus = (typeof assistStatuses)[number];

/** A message that starts with `@quorum` asks Quorum a question. */
export function isQuorumAsk(body: string): boolean {
  return /^\s*@quorum(?![A-Za-z0-9._-])/i.test(body);
}

export const threadSchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  executionId: z.string().min(1),
  anchor: threadAnchorSchema,
  title: z.string().min(1).max(200),
  status: z.enum(["OPEN", "RESOLVED"]),
  createdBy: z.string().min(1),
  createdAt: z.string().datetime(),
  resolvedBy: z.string().nullable(),
  resolvedAt: z.string().datetime().nullable(),
  /** What was decided, recorded when the thread was resolved. */
  resolution: z.string().max(MAX_RESOLUTION).nullable().default(null),
  /** The message accepted as the outcome, when one was marked. */
  acceptedMessageId: z.string().uuid().nullable().default(null),
  /** Messages in the thread, and how many the viewer has not read. */
  messages: z.number().int().nonnegative(),
  unread: z.number().int().nonnegative(),
  lastAt: z.string().datetime(),
});

export type Thread = z.infer<typeof threadSchema>;

export const messageSchema = z.object({
  id: z.string().uuid(),
  seq: z.number().int().positive(),
  threadId: z.string().uuid(),
  authorId: z.string().min(1),
  authorName: z.string().min(1),
  /** Empty once redacted. */
  body: z.string().max(MAX_MESSAGE),
  mentions: z.array(z.string()),
  createdAt: z.string().datetime(),
  redactedAt: z.string().datetime().nullable(),
  redactedBy: z.string().nullable(),
  /** A `@quorum` ask's state: saved first, then answered or failed; a failed ask can be retried. */
  assist: z
    .object({
      status: z.enum(assistStatuses),
      requestId: z.string().uuid(),
      error: z.string().nullable(),
      at: z.string().datetime(),
    })
    .nullable()
    .default(null),
  /** On Quorum's reply: the ask it answers. */
  answers: z.string().uuid().nullable().default(null),
});

export type Message = z.infer<typeof messageSchema>;

export interface DiscussionStore {
  migrate(): Promise<void>;
  threads(executionId: string, viewer: string, filter?: { status?: "OPEN" | "RESOLVED"; q?: string }): Promise<Thread[]>;
  thread(id: string, viewer: string): Promise<Thread | undefined>;
  messages(threadId: string): Promise<Message[]>;
  open(input: {
    spaceId: string;
    executionId: string;
    anchor: ThreadAnchor;
    title: string;
    author: { id: string; name: string };
    body: string;
    mentions: readonly string[];
    /** The first message is a `@quorum` ask. */
    ask?: boolean;
  }): Promise<Thread>;
  post(input: {
    threadId: string;
    author: { id: string; name: string };
    body: string;
    mentions: readonly string[];
    /** A `@quorum` ask is saved pending; Quorum's reply names the ask it answers. */
    ask?: boolean;
    answers?: string;
  }): Promise<Message>;
  /**
   * Resolves with an optional summary and accepted message, or reopens (which clears them). Each change is
   * recorded in the thread's audit trail.
   */
  setStatus(threadId: string, status: "OPEN" | "RESOLVED", by: string, resolution?: { summary?: string | null; acceptedMessageId?: string | null }): Promise<void>;
  redact(messageId: string, by: string): Promise<void>;
  /** Reads the thread up to `upTo` (a message seq), or to its newest message. */
  markRead(threadId: string, viewer: string, upTo?: number): Promise<void>;
  /** The seq the viewer has read up to, 0 when never. */
  lastRead?(threadId: string, viewer: string): Promise<number>;
  /** Moves an ask to pending (a retry keeps its request id), answered or failed. */
  setAssist?(messageId: string, status: AssistStatus, error?: string | null): Promise<void>;
  /** The run's discussion audit trail: resolve, reopen, redact and asks. */
  events?(executionId: string): Promise<DiscussionEvent[]>;
  /** Unread messages across a run's threads, for the tab badge. */
  unread(executionId: string, viewer: string): Promise<number>;
}

export const discussionEventKinds = ["resolved", "reopened", "redacted", "quorum-asked", "quorum-answered", "quorum-failed"] as const;
export type DiscussionEventKind = (typeof discussionEventKinds)[number];

/** One audited change to a thread. Never carries message words. */
export type DiscussionEvent = { at: string; kind: DiscussionEventKind; threadId: string; threadTitle: string; by: string; detail: string | null };

/** Someone who can be mentioned: `@handle` is the email's local part. */
export type Mentionable = { personId: string; handle: string; name: string };

export function mentionHandle(email: string): string {
  return (email.split("@")[0] ?? email).toLowerCase().replace(/[^a-z0-9._-]/g, "");
}

/** The members a message mentions, by `@handle`, each once, in order. Unknown handles are left as text. */
export function mentionsIn(body: string, members: readonly Mentionable[]): string[] {
  const found: string[] = [];
  for (const match of body.matchAll(/(^|[^A-Za-z0-9_.@-])@([A-Za-z0-9._-]+[A-Za-z0-9_-])/g)) {
    const handle = (match[2] ?? "").toLowerCase();
    const member = members.find((item) => item.handle === handle);
    if (member && !found.includes(member.personId)) found.push(member.personId);
  }
  return found;
}

/** A message body split into text and mention runs, for display. */
export function mentionRuns(body: string, members: readonly Mentionable[]): { text: string; mention?: Mentionable }[] {
  const runs: { text: string; mention?: Mentionable }[] = [];
  let at = 0;
  for (const match of body.matchAll(/(^|[^A-Za-z0-9_.@-])@([A-Za-z0-9._-]+[A-Za-z0-9_-])/g)) {
    const member = members.find((item) => item.handle === (match[2] ?? "").toLowerCase());
    if (!member) continue;
    const start = (match.index ?? 0) + (match[1]?.length ?? 0);
    if (start > at) runs.push({ text: body.slice(at, start) });
    runs.push({ text: `@${match[2]}`, mention: member });
    at = start + 1 + (match[2]?.length ?? 0);
  }
  if (at < body.length) runs.push({ text: body.slice(at) });
  return runs;
}

/** A thread's title from its first message when none is given. */
export function threadTitle(title: string, body: string): string {
  const given = title.trim();
  if (given) return given.slice(0, 200);
  const line = body.trim().split(/\r?\n/)[0] ?? "";
  return (line.length > 80 ? `${line.slice(0, 77)}…` : line) || "Discussion";
}
