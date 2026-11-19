import { z } from "zod";

/**
 * Discussions (ADR 0002, slice 18). Threads and messages attached to an intent's run: the intent as a
 * whole, one of its artifacts (work products), a stage, or a question. A thread can be resolved and
 * reopened; an Owner or Admin can redact a message. The orchestrator never reads them.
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
  }): Promise<Thread>;
  post(input: { threadId: string; author: { id: string; name: string }; body: string; mentions: readonly string[] }): Promise<Message>;
  setStatus(threadId: string, status: "OPEN" | "RESOLVED", by: string): Promise<void>;
  redact(messageId: string, by: string): Promise<void>;
  markRead(threadId: string, viewer: string): Promise<void>;
  /** Unread messages across a run's threads, for the tab badge. */
  unread(executionId: string, viewer: string): Promise<number>;
}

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
