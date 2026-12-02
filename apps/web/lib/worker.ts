import "server-only"

import type { Attachment, IntentTracker } from "@caidlc/core"

/** What the worker reports about a run's open gate (apps/worker PendingPause). */
export type GateView = {
  gateId: string
  kind:
    | "plan-approval"
    | "summary-confirmation"
    | "stage-approval"
    | "learning"
    | "human-gate"
    | "phase-boundary"
    | "question"
    | "stage-failed"
    | "delivery-failed"
    | "lane-skeleton"
    | "lane-batch"
    | "lane-halt"
  stageId?: string
  /** A stage-failed gate: why the attempt failed. */
  error?: string
  /** A phase-boundary gate: the phase it closes. */
  phase?: string
  /** A question gate: its round and the stage's questions. */
  round?: number
  questions?: { questionId: string; text: string; choices: string[]; recommended: string | null; why: string | null }[]
  revision: number
  maxRevisions: number
  options: ("approve" | "request-changes" | "accept-as-is" | "skip-to" | "retry" | "skip" | "autonomous" | "gated" | "abort")[]
  laterStages: string[]
}

export type GateAnswer = {
  decision: GateView["options"][number]
  feedback?: string
  skipTo?: string
  skipStages?: string[]
  /** Who answered (slice 33): kept with the answer. */
  by?: { id: string; name: string }
}

export class WorkerUnavailable extends Error {}

function settings(): { url: string; token: string } {
  const url = process.env.CAIDLC_WORKER_URL
  const token = process.env.CAIDLC_WORKER_TOKEN
  if (!url || !token) throw new WorkerUnavailable("CAIDLC_WORKER_URL and CAIDLC_WORKER_TOKEN are not set for the web app")
  return { url: url.replace(/\/+$/, ""), token }
}

async function call<T>(method: "GET" | "POST" | "PUT" | "DELETE", route: string, body?: unknown, timeoutMs = 10_000): Promise<T> {
  const { url, token } = settings()
  let response: Response
  try {
    response = await fetch(`${url}/${route}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new WorkerUnavailable("The worker is not reachable. Start it with `worker serve`.")
  }
  const payload = (await response.json().catch(() => ({}))) as { error?: string }
  if (!response.ok) throw new Error(payload.error ?? `The worker answered ${response.status}`)
  return payload as T
}

/** The run's open gate and what it offers, or undefined when nothing is open. */
export async function openGate(runId: string): Promise<GateView | undefined> {
  const view = await call<{ pause?: GateView }>("GET", `intents/${encodeURIComponent(runId)}`)
  return view.pause
}

export type QuestionsAnswer = {
  mode: "guide" | "file" | "chat"
  answers: { questionId: string; answer: string }[]
  message?: string
}

export async function answerQuestions(runId: string, questions: QuestionsAnswer): Promise<void> {
  await call("POST", `intents/${encodeURIComponent(runId)}/answer`, { questions })
}

export async function cancelRun(runId: string): Promise<void> {
  await call("POST", `intents/${encodeURIComponent(runId)}/cancel`, {})
}

export type RestartRequest = {
  fromStage: string
  guidance: string
  skipStages?: string[]
  revisedAnswers?: { stageId: string; text: string; answer: string }[]
  startedBy?: string
}

/** Restarts a run from one of its stages as a new run of the same intent (ADR 0008). */
export async function restartRun(runId: string, request: RestartRequest): Promise<{ runId: string; restartOf: string }> {
  return call("POST", `intents/${encodeURIComponent(runId)}/restart`, request)
}

export type DeliveryCheck = {
  runId: string
  waits: { waitId: string; status: "OPEN" | "MERGED" | "CLOSED"; url: string | null; error?: string }[]
  finished: boolean
}

/** Check delivery (slice 26): asks the host where each of the run's pull requests stands now. */
export async function checkDelivery(runId: string): Promise<DeliveryCheck> {
  return call("POST", `intents/${encodeURIComponent(runId)}/check-delivery`, {}, 30_000)
}

/** Retries a run's failed tracker sync (slice 34): the delivery comment, or the close once merged. */
export async function syncTracker(runId: string): Promise<{ state: string; key: string }> {
  return call("POST", `intents/${encodeURIComponent(runId)}/sync-tracker`, {}, 30_000)
}

/** Repair execution (slice 33): lost lane runs fail, and a parked lane poll is woken. */
export async function repairRun(runId: string): Promise<{ lost: string[]; nudged: boolean }> {
  return call("POST", `intents/${encodeURIComponent(runId)}/repair`, {}, 30_000)
}

export async function answerGate(runId: string, answer: GateAnswer): Promise<void> {
  await call("POST", `intents/${encodeURIComponent(runId)}/answer`, answer)
}

export type StartRequest = {
  text: string
  scopeId: string
  spaceId: string
  depth?: string
  testStrategy?: string
  skipStages?: string[]
  attachments?: Attachment[]
  draftId?: string
  /** The member starting it: their personal keys come first. */
  startedBy?: string
  autoStarted?: boolean
  /** The tracker issue it was accepted from (slice 27). */
  tracker?: IntentTracker
  /** The workflow version Compose showed (slice 30). Absent, the worker uses the space's choice. */
  workflow?: { owner: string; workflowId: string; version: number }
  /** The agent CLI chosen in Compose (slice 39). Absent, the run uses the space's recommended CLI. */
  cli?: string
  /** Per-repository base branch and directories (slice 41). */
  repositories?: { name: string; baseBranch?: string; directories: string[] }[]
}

export type TrackerTeamView = { id: string; key: string; name: string }
export type TrackerBindingView = { kind: "linear" | "jira"; teams: TrackerTeamView[] }
export type TrackerIssueView = {
  id: string
  key: string
  title: string
  url: string
  state: string
  team: string
  priority: number | null
  labels: string[]
  updatedAt: string
}

/** The Linear teams or Jira projects the space's key can see, and the current binding (slices 27, 27b). */
export async function trackerTeams(
  spaceId: string,
  kind?: "linear" | "jira",
): Promise<{ bound: TrackerBindingView | null; teams: TrackerTeamView[] }> {
  return call("GET", `trackers/teams?${new URLSearchParams({ spaceId, ...(kind ? { kind } : {}) }).toString()}`, undefined, 20_000)
}

export async function bindTracker(spaceId: string, teams: string[], kind: "linear" | "jira" = "linear"): Promise<{ binding: TrackerBindingView | null }> {
  return call("PUT", "trackers", { spaceId, teams, kind }, 20_000)
}

/** One Intake tab (slice 43): the space's Linear teams together, or one Jira project. */
export type TrackerSourceView = { id: string; kind: "linear" | "jira"; label: string; teams: string[] }

export async function trackerIssues(
  spaceId: string,
  q?: string,
  source?: string,
): Promise<{ binding: TrackerBindingView | null; sources: TrackerSourceView[]; source: string | null; issues: TrackerIssueView[] }> {
  return call(
    "GET",
    `trackers/issues?${new URLSearchParams({ spaceId, ...(q ? { q } : {}), ...(source ? { source } : {}) }).toString()}`,
    undefined,
    20_000,
  )
}

export async function trackerIssueIntent(
  spaceId: string,
  key: string,
  kind?: "linear" | "jira",
): Promise<{
  text: string
  tracker: IntentTracker
  attachments: { title: string; result: string }[]
  files?: Attachment[]
}> {
  return call("GET", `trackers/issue?${new URLSearchParams({ spaceId, key, ...(kind ? { kind } : {}) }).toString()}`, undefined, 20_000)
}

/** Starts a composed intent's run. */
export async function startRun(request: StartRequest): Promise<{ sessionId: string; runId: string }> {
  return call<{ sessionId: string; runId: string }>("POST", "intents", request)
}

export type ComposeSuggestion = { scopeId: string; why: string; text: string }

/** Compose with AI: the worker holds the model credential. */
export async function suggestCompose(request: {
  spaceId: string
  personId: string
  text: string
  scopes: { id: string; description: string; depth: string }[]
}): Promise<ComposeSuggestion> {
  // A model call: allow it longer than the control calls.
  return call<ComposeSuggestion>("POST", "compose", request, 120_000)
}

/** Binds a space to a repository; the worker checks the base branch exists on the remote. */
/** The space's repositories and their branches (slices 41, 42). */
export async function repositoryBranches(
  spaceId: string,
): Promise<{ repositories: { repository: string; baseBranch: string; branches: string[]; error?: string }[] }> {
  return call("GET", `repository/branches?spaceId=${encodeURIComponent(spaceId)}`, undefined, 30_000)
}

/** Deletes the intent a run belongs to, with every run of it (slice 38). A run in progress is refused. */
export async function deleteIntent(runId: string): Promise<{ intentId: string; runs: number }> {
  return call("DELETE", `intents/${encodeURIComponent(runId)}`, undefined, 60_000)
}

/** Deletes a space and everything in it (slice 38). The default space, and a space with a run in progress, are refused. */
export async function deleteSpace(spaceId: string): Promise<{ intents: number; runs: number }> {
  return call("DELETE", `spaces/${encodeURIComponent(spaceId)}`, undefined, 120_000)
}

/** Verify (slice 35): checks the space's current binding again without changing it. */
export async function verifyRepository(spaceId: string, name?: string): Promise<{ verifiedAt: string | null }> {
  return call("POST", "repository/verify", { spaceId, ...(name ? { name } : {}) }, 30_000)
}

/** Removes one of a space's repositories (slice 42). */
export async function removeRepository(spaceId: string, name: string): Promise<void> {
  await call("DELETE", `repository?spaceId=${encodeURIComponent(spaceId)}&name=${encodeURIComponent(name)}`, undefined, 30_000)
}

export async function bindRepository(request: { spaceId: string; url: string; baseBranch: string; name: string; host: string }): Promise<void> {
  await call("PUT", "repository", request)
}

export type QuorumContextRequest = {
  intent: string
  about: string
  anchored: { title: string; body: string } | null
  artifacts: { title: string; body: string }[]
  transcript: { author: string; body: string }[]
}

/** A discussion's `@quorum` ask (slice 47): the worker holds the model credential and returns the answer. */
export async function askQuorum(request: { spaceId: string; personId: string; context: QuorumContextRequest }): Promise<{ answer: string }> {
  // A model call: allow it longer than the control calls.
  return call<{ answer: string }>("POST", "quorum", request, 150_000)
}
