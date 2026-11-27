import { z } from "zod";

/**
 * Notifications (slice 20): events addressed to one person, with read state. They differ from attention,
 * which is state (open gates, held failures, failed runs) and is counted on read. A notification says
 * something happened to you: you were mentioned, someone replied in your thread, a run you started needs
 * you, failed, or finished.
 */

export const notificationKinds = ["mention", "reply", "needs-you", "stage-failed", "run-failed", "run-finished"] as const;
export type NotificationKind = (typeof notificationKinds)[number];

export const notificationSchema = z.object({
  id: z.string().uuid(),
  personId: z.string().min(1),
  spaceId: z.string().uuid().nullable(),
  runId: z.string().nullable(),
  kind: z.enum(notificationKinds),
  title: z.string().min(1).max(200),
  body: z.string().max(500),
  href: z.string().startsWith("/").max(500),
  createdAt: z.string().datetime(),
  readAt: z.string().datetime().nullable(),
});

export type Notification = z.infer<typeof notificationSchema>;

export type NotificationInput = {
  personId: string;
  spaceId: string | null;
  runId: string | null;
  kind: NotificationKind;
  title: string;
  body?: string;
  href: string;
  /** One notification per key and person: a retried step or a double submit does not repeat it. */
  key: string;
};

export interface NotificationStore {
  migrate(): Promise<void>;
  notify(input: NotificationInput): Promise<void>;
  list(personId: string, limit?: number): Promise<Notification[]>;
  unread(personId: string): Promise<number>;
  markRead(personId: string, id: string): Promise<Notification | undefined>;
  markAllRead(personId: string): Promise<void>;
}

/** Who a discussion message notifies: mentioned members, then earlier participants, never its author. */
export function discussionRecipients(input: {
  author: string;
  mentions: readonly string[];
  participants: readonly string[];
}): { personId: string; kind: "mention" | "reply" }[] {
  const out: { personId: string; kind: "mention" | "reply" }[] = [];
  for (const personId of input.mentions) {
    if (personId !== input.author && !out.some((item) => item.personId === personId)) out.push({ personId, kind: "mention" });
  }
  for (const personId of input.participants) {
    if (personId !== input.author && !out.some((item) => item.personId === personId)) out.push({ personId, kind: "reply" });
  }
  return out;
}

/** The title a run notification carries for each kind of pause. */
export function pauseNotice(kind: string, stageId: string | null): string {
  const where = stageId ? ` on ${stageId}` : "";
  switch (kind) {
    case "plan-approval":
      return "Your run is waiting for plan approval";
    case "question":
      return `The agent has a question${where}`;
    case "stage-failed":
      return `A stage failed${where}; retry or skip it`;
    case "delivery-failed":
      return "Delivery failed; retry it or finish without the pull request";
    case "phase-boundary":
      return `A phase check found gaps${where}`;
    case "human-gate":
      return "Your run is waiting for final approval";
    case "lane-skeleton":
      return "The walking skeleton is integrated: continue the lanes autonomously or gate every batch";
    case "lane-batch":
      return "A batch of lanes is integrated and waiting for you";
    case "lane-halt":
      return "A construction lane failed; retry, skip, or abort";
    default:
      return `Your run is waiting for approval${where}`;
  }
}
