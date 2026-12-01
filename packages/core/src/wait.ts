import { z } from "zod";

const trackerKeySchema = z.string().regex(/^[A-Z][A-Z0-9]+-[1-9][0-9]*$/);
/** A pull request's id: its number, prefixed with its repository for a space's second and later ones (slice 42). */
const pullRequestIdSchema = z.string().regex(/^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,99}:)?[1-9][0-9]*$/);

export const integrationWaitSchema = z.object({
  executionId: z.string().min(1),
  waitId: z.string().regex(/^pr:(?:[A-Za-z0-9][A-Za-z0-9._-]{0,99}:)?[1-9][0-9]*$|^tracker:[A-Z][A-Z0-9]+-[1-9][0-9]*$/),
  kind: z.enum(["PR", "TRACKER"]),
  /** OPEN until the host reports the pull request merged or closed without merging (slice 26). */
  status: z.enum(["OPEN", "MERGED", "CLOSED"]),
  nextCheckAt: z.string().datetime().nullable(),
});

export const waitStatuses = ["OPEN", "MERGED", "CLOSED"] as const;

export type WaitStatus = (typeof waitStatuses)[number];

/** How long to wait before the next check: a minute normally, five after the host could not be reached. */
export function nextWaitCheck(now: Date, failed: boolean): string {
  return new Date(now.getTime() + (failed ? 5 * 60_000 : 60_000)).toISOString();
}

export type IntegrationWait = z.infer<typeof integrationWaitSchema>;

export type IntegrationWaitInput = Omit<IntegrationWait, "executionId">;

/**
 * One open pull-request wait for each opened ref, then one open tracker wait
 * for each tracker key. Nothing here schedules a check.
 */
export function integrationWaits(input: {
  pullRequests: readonly { id: string }[];
  trackers: readonly string[];
}): IntegrationWaitInput[] {
  const waits: IntegrationWaitInput[] = [];
  for (const request of input.pullRequests) {
    const id = pullRequestIdSchema.parse(request.id);
    const waitId = `pr:${id}`;
    if (waits.some((wait) => wait.waitId === waitId)) {
      throw new Error(`Pull request ${id} is named twice`);
    }
    waits.push({ waitId, kind: "PR", status: "OPEN", nextCheckAt: null });
  }
  for (const tracker of input.trackers) {
    const key = trackerKeySchema.parse(tracker);
    const waitId = `tracker:${key}`;
    if (waits.some((wait) => wait.waitId === waitId)) continue;
    waits.push({ waitId, kind: "TRACKER", status: "OPEN", nextCheckAt: null });
  }
  return waits;
}

/**
 * `tracker: KEY` lines. A repeated key is one tracker. A line that names no issue key
 * (`tracker: none`, prose) is skipped, as the unit and environment lines are: a stage summary
 * must not be able to fail the run.
 */
export function trackersFromOutput(body: string): string[] {
  const keys: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^tracker:\s+([A-Z][A-Z0-9]+-[1-9][0-9]*)\s*$/.exec(line.trim());
    if (match?.[1] && !keys.includes(match[1])) keys.push(match[1]);
  }
  return keys;
}
