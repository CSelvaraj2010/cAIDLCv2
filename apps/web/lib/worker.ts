import "server-only"

/** What the worker reports about a run's open gate (apps/worker PendingPause). */
export type GateView = {
  gateId: string
  kind: "plan-approval" | "summary-confirmation" | "stage-approval" | "learning" | "human-gate" | "phase-boundary" | "question" | "stage-failed" | "delivery-failed"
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
  options: ("approve" | "request-changes" | "accept-as-is" | "skip-to" | "retry" | "skip")[]
  laterStages: string[]
}

export type GateAnswer = { decision: GateView["options"][number]; feedback?: string; skipTo?: string; skipStages?: string[] }

export class WorkerUnavailable extends Error {}

function settings(): { url: string; token: string } {
  const url = process.env.CAIDLC_WORKER_URL
  const token = process.env.CAIDLC_WORKER_TOKEN
  if (!url || !token) throw new WorkerUnavailable("CAIDLC_WORKER_URL and CAIDLC_WORKER_TOKEN are not set for the web app")
  return { url: url.replace(/\/+$/, ""), token }
}

async function call<T>(method: "GET" | "POST" | "PUT", route: string, body?: unknown, timeoutMs = 10_000): Promise<T> {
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
  attachments?: { name: string; body: string }[]
  draftId?: string
  /** The member starting it: their personal keys come first. */
  startedBy?: string
  autoStarted?: boolean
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
export async function bindRepository(request: { spaceId: string; url: string; baseBranch: string; name: string; host: string }): Promise<void> {
  await call("PUT", "repository", request)
}
