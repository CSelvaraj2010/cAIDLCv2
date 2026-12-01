import {
  deliveryComment,
  intentFromIssue,
  type DeliveryRecord,
  type IntentTracker,
  type Tracker,
  type TrackerBinding,
  type TrackerIssue,
  type TrackerKind,
  type TrackerTeam,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
} from "@caidlc/core";
import { OperationError } from "./operations.js";

/**
 * Intake from Linear and delivery comments back (ADR 0006, slice 27). Every call runs on the worker with
 * the space's tracker token; the web app reaches the tracker only through these operations.
 */
export type TrackerDeps = {
  /** The space's tracker client: the kind asked for, else the bound one, else Linear. */
  trackerFor?: (spaceId: string, kind?: TrackerKind) => Promise<Tracker>;
  space: {
    tracker?(spaceId: string, kind?: TrackerKind): Promise<TrackerBinding | undefined>;
    /** Every tracker the space binds (slice 43): Linear and Jira, each kind at most once. */
    trackers?(spaceId: string): Promise<TrackerBinding[]>;
    bindTracker?(spaceId: string, binding: TrackerBinding | null, kind?: TrackerKind): Promise<void>;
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

function kindOf(value: unknown): TrackerKind {
  return value === "jira" ? "jira" : "linear";
}

const trackerName: Record<TrackerKind, string> = { linear: "Linear", jira: "Jira" };

/** The Linear teams, or Jira projects, the space's key can see, for binding. */
export async function trackerTeams(
  deps: TrackerDeps,
  spaceId: string,
  kind?: unknown,
): Promise<{ bound: TrackerBinding | null; teams: TrackerTeam[] }> {
  const ready = need(deps);
  const first = (await ready.space.tracker(spaceId)) ?? null;
  const chosen = kind === undefined || kind === null || kind === "" ? (first?.kind ?? "linear") : kindOf(kind);
  const bound = (await ready.space.tracker(spaceId, chosen)) ?? null;
  try {
    return { bound, teams: await (await ready.trackerFor(spaceId, chosen)).teams() };
  } catch (error) {
    throw refused(error, `${trackerName[chosen]} could not be reached`);
  }
}

/**
 * Binds the space to the named Linear teams, or Jira projects (slice 43: several, and alongside Linear), or unbinds
 * that kind with none.
 */
export async function bindTrackerTeams(deps: TrackerDeps, spaceId: string, keys: unknown, kind?: unknown): Promise<TrackerBinding | null> {
  const ready = need(deps);
  const chosen = kindOf(kind);
  const wanted = Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [];
  if (wanted.length === 0) {
    await ready.space.bindTracker(spaceId, null, chosen);
    return null;
  }
  let teams: TrackerTeam[];
  try {
    teams = await (await ready.trackerFor(spaceId, chosen)).teams();
  } catch (error) {
    throw refused(error, `${trackerName[chosen]} could not be reached`);
  }
  const picked = teams.filter((team) => wanted.includes(team.key));
  const missing = wanted.filter((key) => !picked.some((team) => team.key === key));
  if (missing.length > 0) {
    throw new OperationError(400, `The ${trackerName[chosen]} account cannot see ${chosen === "jira" ? "project" : "team"} ${missing.join(", ")}`);
  }
  const binding: TrackerBinding = { kind: chosen, teams: picked };
  await ready.space.bindTracker(spaceId, binding);
  return binding;
}

/** One Intake tab (slice 43): the space's Linear teams together, or one Jira project. */
export type TrackerSource = { id: string; kind: TrackerKind; label: string; teams: string[] };

/** The space's trackers as Intake's tabs: Linear first, then each Jira project. */
async function sourcesOf(deps: TrackerDeps, spaceId: string): Promise<{ bindings: TrackerBinding[]; sources: TrackerSource[] }> {
  const bindings = deps.space.trackers
    ? await deps.space.trackers(spaceId)
    : [await deps.space.tracker?.(spaceId)].filter((item): item is TrackerBinding => item !== undefined);
  const sources = bindings.flatMap((binding): TrackerSource[] =>
    binding.kind === "jira"
      ? binding.teams.map((team) => ({ id: `jira:${team.key}`, kind: "jira" as const, label: `Jira ${team.key}`, teams: [team.key] }))
      : [{ id: "linear", kind: "linear" as const, label: `Linear ${binding.teams.map((team) => team.key).join(", ")}`, teams: binding.teams.map((team) => team.key) }],
  );
  return { bindings, sources };
}

/**
 * Open issues of one source, newest change first, optionally matching a search. The source is a tab id
 * (`linear`, `jira:PROJ`); without one, the first. The first binding stays in `binding` for older callers.
 */
export async function trackerIssues(
  deps: TrackerDeps,
  spaceId: string,
  query?: string,
  sourceId?: string,
): Promise<{ binding: TrackerBinding | null; sources: TrackerSource[]; source: string | null; issues: TrackerIssue[] }> {
  const ready = need(deps);
  const { bindings, sources } = await sourcesOf(ready, spaceId);
  const source = sources.find((item) => item.id === sourceId) ?? sources[0];
  if (!source) return { binding: null, sources: [], source: null, issues: [] };
  try {
    const tracker = await ready.trackerFor(spaceId, source.kind);
    const issues = await tracker.issues({ teams: source.teams, ...(query ? { query: query.slice(0, 200) } : {}) });
    return { binding: bindings[0] ?? null, sources, source: source.id, issues };
  } catch (error) {
    throw refused(error, `${trackerName[source.kind]} could not be reached`);
  }
}

const TEXT_TYPES = /^(text\/|application\/(json|xml|yaml|x-yaml|csv|x-sh|javascript|typescript|sql))/;

/** An attachment name the intent's attachments accept. */
function attachmentName(title: string, taken: Set<string>): string {
  const base = title.replace(/[^A-Za-z0-9._ -]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 100) || "attachment";
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${n}-${base}`.slice(0, 120);
  taken.add(name);
  return name;
}

/** One issue as New Intent's text, with the tracker record the intent keeps. Only bound teams' issues. */
export async function trackerIssueIntent(
  deps: TrackerDeps,
  spaceId: string,
  key: string,
  kind?: unknown,
): Promise<{
  text: string;
  tracker: IntentTracker;
  attachments: { title: string; result: string }[];
  /** Text attachments copied from the tracker (Jira), ready to attach to the intent. */
  files: { name: string; body: string }[];
}> {
  const ready = need(deps);
  // The issue's tracker (slice 43): the kind named, or the space's first.
  const binding = await ready.space.tracker(spaceId, kind === undefined || kind === null || kind === "" ? undefined : kindOf(kind));
  if (!binding) throw new OperationError(400, kind ? `This space has no ${trackerName[kindOf(kind)]} tracker bound` : "This space has no tracker bound");
  try {
    const tracker = await ready.trackerFor(spaceId, binding.kind);
    const issue = await tracker.issue(key);
    if (!binding.teams.some((team) => team.key === issue.team)) {
      throw new OperationError(404, `${issue.key} is not in a ${binding.kind === "jira" ? "project" : "team"} this space is bound to`);
    }
    // Jira hosts attachment files: small text ones are copied into the intent, each reporting its result.
    const files: { name: string; body: string }[] = [];
    const imported: { url: string; name: string }[] = [];
    const taken = new Set<string>();
    for (const attachment of issue.attachments) {
      if (!tracker.download || files.length >= MAX_ATTACHMENTS) continue;
      if (!attachment.mimeType || !TEXT_TYPES.test(attachment.mimeType)) continue;
      if ((attachment.size ?? Number.MAX_SAFE_INTEGER) > MAX_ATTACHMENT_BYTES) continue;
      const body = await tracker.download(attachment.url).catch(() => null);
      if (body === null || Buffer.byteLength(body) > MAX_ATTACHMENT_BYTES) continue;
      const name = attachmentName(attachment.title, taken);
      files.push({ name, body });
      imported.push({ url: attachment.url, name });
    }
    const { text, attachments } = intentFromIssue(issue, imported);
    return { text, tracker: { kind: binding.kind, key: issue.key, id: issue.id, url: issue.url }, attachments, files };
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
  const tracker = await ready.trackerFor(input.spaceId, input.tracker.kind);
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
