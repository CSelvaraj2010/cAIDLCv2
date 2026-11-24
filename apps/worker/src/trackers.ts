import {
  deliveryComment,
  intentFromIssue,
  type DeliveryRecord,
  type IntentTracker,
  type Tracker,
  type TrackerBinding,
  type TrackerIssue,
  type TrackerTeam,
} from "@caidlc/core";
import { OperationError } from "./operations.js";

/**
 * Intake from Linear and delivery comments back (ADR 0006, slice 27). Every call runs on the worker with
 * the space's tracker token; the web app reaches the tracker only through these operations.
 */
export type TrackerDeps = {
  trackerFor?: (spaceId: string) => Promise<Tracker>;
  space: {
    tracker?(spaceId: string): Promise<TrackerBinding | undefined>;
    bindTracker?(spaceId: string, binding: TrackerBinding | null): Promise<void>;
  };
};

function need(deps: TrackerDeps): Required<Pick<TrackerDeps, "trackerFor">> & { space: Required<TrackerDeps["space"]> } {
  if (!deps.trackerFor || !deps.space.tracker || !deps.space.bindTracker) {
    throw new OperationError(503, "This worker cannot reach issue trackers");
  }
  return deps as never;
}

function refused(error: unknown, fallback: string): OperationError {
  if (error instanceof OperationError) return error;
  return new OperationError(400, error instanceof Error ? error.message : fallback);
}

/** The Linear teams the space's key can see, for binding. */
export async function trackerTeams(deps: TrackerDeps, spaceId: string): Promise<{ bound: TrackerBinding | null; teams: TrackerTeam[] }> {
  const ready = need(deps);
  const bound = (await ready.space.tracker(spaceId)) ?? null;
  try {
    return { bound, teams: await (await ready.trackerFor(spaceId)).teams() };
  } catch (error) {
    throw refused(error, "Linear could not be reached");
  }
}

/** Binds the space to the named Linear teams, or unbinds it with none. */
export async function bindTrackerTeams(deps: TrackerDeps, spaceId: string, keys: unknown): Promise<TrackerBinding | null> {
  const ready = need(deps);
  const wanted = Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
  if (wanted.length === 0) {
    await ready.space.bindTracker(spaceId, null);
    return null;
  }
  let teams: TrackerTeam[];
  try {
    teams = await (await ready.trackerFor(spaceId)).teams();
  } catch (error) {
    throw refused(error, "Linear could not be reached");
  }
  const chosen = teams.filter((team) => wanted.includes(team.key));
  const missing = wanted.filter((key) => !chosen.some((team) => team.key === key));
  if (missing.length > 0) throw new OperationError(400, `The Linear key cannot see team ${missing.join(", ")}`);
  const binding: TrackerBinding = { kind: "linear", teams: chosen };
  await ready.space.bindTracker(spaceId, binding);
  return binding;
}

/** Open issues of the bound teams, newest change first, optionally matching a search. */
export async function trackerIssues(deps: TrackerDeps, spaceId: string, query?: string): Promise<{ binding: TrackerBinding | null; issues: TrackerIssue[] }> {
  const ready = need(deps);
  const binding = (await ready.space.tracker(spaceId)) ?? null;
  if (!binding) return { binding: null, issues: [] };
  try {
    const tracker = await ready.trackerFor(spaceId);
    const issues = await tracker.issues({ teams: binding.teams.map((team) => team.key), ...(query ? { query: query.slice(0, 200) } : {}) });
    return { binding, issues };
  } catch (error) {
    throw refused(error, "Linear could not be reached");
  }
}

/** One issue as New Intent's text, with the tracker record the intent keeps. Only bound teams' issues. */
export async function trackerIssueIntent(
  deps: TrackerDeps,
  spaceId: string,
  key: string,
): Promise<{ text: string; tracker: IntentTracker; attachments: { title: string; result: string }[] }> {
  const ready = need(deps);
  const binding = await ready.space.tracker(spaceId);
  if (!binding) throw new OperationError(400, "This space has no tracker bound");
  try {
    const issue = await (await ready.trackerFor(spaceId)).issue(key);
    if (!binding.teams.some((team) => team.key === issue.team)) {
      throw new OperationError(404, `${issue.key} is not in a team this space is bound to`);
    }
    const { text, attachments } = intentFromIssue(issue);
    return { text, tracker: { kind: binding.kind, key: issue.key, id: issue.id, url: issue.url }, attachments };
  } catch (error) {
    throw refused(error, `Issue ${key} could not be read`);
  }
}

/**
 * The delivery comment, and on merge a second comment and the move to the team's completed state. A
 * tracker write that fails is reported to the caller and never fails a run (ADR 0006).
 */
export async function syncTracker(
  deps: TrackerDeps,
  input: {
    spaceId: string;
    tracker: IntentTracker;
    runId: string;
    delivery: DeliveryRecord;
    merged: boolean;
    webUrl?: string;
  },
): Promise<{ commented: boolean; completedAs: string | null }> {
  const ready = need(deps);
  const tracker = await ready.trackerFor(input.spaceId);
  const base = (input.webUrl ?? process.env.CAIDLC_WEB_URL ?? "http://localhost:3000").replace(/\/+$/, "");
  await tracker.comment(
    input.tracker.id,
    deliveryComment({
      intentUrl: `${base}/intents/${input.runId}`,
      branch: input.delivery.branch?.name ?? null,
      pullRequests: input.delivery.pullRequests.map((request) => ({ url: request.url ?? null, number: request.number ?? null, head: request.head })),
      merged: input.merged,
    }),
  );
  const completedAs = input.merged && tracker.complete ? await tracker.complete(input.tracker.id) : null;
  return { commented: true, completedAs };
}
