import { z } from "zod";
import { ComposeError, type ComposeSuggestion, type ScopeChoice } from "./compose-ai.js";
import { QuorumError, type QuorumContext } from "./quorum-ai.js";
import {
  ENGINE_VERSION,
  RESUMABLE_ENGINE_VERSION,
  MAX_REVISIONS,
  baseGateId,
  decisionText,
  gateDecisionSchema,
  gateOptions,
  gateAnswerSchema,
  questionAnswerSchema,
  questionAnswerText,
  type StageQuestion,
  gateRevision,
  type GateDecisionKind,
  intentInputSchema,
  learningAnswerSchema,
  learningEventName,
  learningGateId,
  remoteBranches,
  remoteHasBranch,
  intentRepositorySchema,
  type GitAuth,
  type IntentRepository,
  normalizeRepositoryUrl,
  repositoryBindingSchema,
  repositoryHostSchema,
  type RepositoryHost,
  resumeTarget,
  restartSchema,
  type ExecutionHeader,
  type RepositoryBinding,
  type GateState,
  type WorkflowPin,
  type Catalog,
  type SpaceWorkflow,
  type TenantSettings,
  type CliId,
  STANDARD_TOOLCHAIN_ID,
  agentPolicyProblem,
  cliIdSchema,
  modelFor,
  chooseToolchain,
  chooseWorkflow,
  describeWorkflowChoice,
  workflowLabel,
  workflowVisibleTo,
} from "@caidlc/core";
import type { WorkflowRun } from "pg-workflows";

/** A refusal the control API maps to an HTTP status. */
export class OperationError extends Error {
  constructor(
    readonly status: 400 | 404 | 409 | 422 | 503,
    message: string,
  ) {
    super(message);
    this.name = "OperationError";
  }
}

/** What the operations need from the worker. Narrow so tests can pass fakes. */
export type OperationDeps = {
  workflowId: string;
  /** Checks a requested workflow version, and resolves a space's choice of one (ADR 0004, slice 30). */
  catalog?: Pick<Catalog, "getWorkflow" | "latestPin" | "editBase">;
  engine: {
    startWorkflow(params: { workflowId: string; input: unknown }): Promise<WorkflowRun>;
    triggerEvent(params: { runId: string; eventName: string; data?: Record<string, unknown> }): Promise<WorkflowRun>;
    getRun(params: { runId: string }): Promise<WorkflowRun>;
    cancelWorkflow(params: { runId: string }): Promise<WorkflowRun>;
  };
  execution: {
    get(executionId: string): Promise<ExecutionHeader | undefined>;
    gates(executionId: string): Promise<GateState[]>;
    setStatus(executionId: string, status: ExecutionHeader["status"]): Promise<void>;
    appendEvent(executionId: string, type: string, payload: unknown): Promise<unknown>;
    events(executionId: string): Promise<{ type: string; payload?: unknown }[]>;
    questions(executionId: string): Promise<StageQuestion[]>;
    /** Construction lanes (slice 32): a running lane makes the run cancellable. */
    lanes?(executionId: string): Promise<{ laneId: string; status: string; runId: string | null }[]>;
    setLane?(executionId: string, laneId: string, update: { status: "FAILED" }): Promise<void>;
  };
  /** The lane engine (slice 32): cancels a lane's run, and reports one (Repair execution, slice 33). */
  lanes?: { cancel(runId: string): Promise<void>; status?(runId: string): Promise<{ status: string } | undefined> };
  memory: {
    learningCandidates(
      executionId: string,
      stageInstanceId: string,
    ): Promise<{ candidateId: string; heading: string; text: string }[]>;
  };
  session: { create(): Promise<string> };
  /** Compose with AI. Absent when the worker has no Anthropic credential. */
  suggest?: (spaceId: string, input: { text: string; scopes: readonly ScopeChoice[] }, personId: string | null) => Promise<ComposeSuggestion>;
  /** Quorum (slice 47): answers a discussion's `@quorum` ask with the space's model. Absent without a credential. */
  quorum?: (spaceId: string, context: QuorumContext, personId: string | null) => Promise<string>;
  /** A hosted repository's access, for checking a binding (slice 24). */
  repositoryAccess?: (
    spaceId: string,
    binding: RepositoryBinding,
  ) => Promise<{ auth?: GitAuth | null; provider: { check(base: string): Promise<void>; status?(number: number): Promise<"open" | "merged" | "closed"> } | null }>;
  space: {
    ensureDefault(): Promise<{ id: string }>;
    bindRepository(spaceId: string, binding: RepositoryBinding): Promise<RepositoryBinding>;
    repository(spaceId: string): Promise<RepositoryBinding | undefined>;
    /** Every repository the space binds (slice 42). */
    repositories?(spaceId: string): Promise<RepositoryBinding[]>;
    removeRepository?(spaceId: string, name: string): Promise<boolean>;
    /** The workflow version the space's new intents walk. Absent in stores from before slice 30. */
    workflow?(spaceId: string): Promise<SpaceWorkflow>;
    /** The space's settings and its toolchain pick, checked against its tenant's (slice 31, ADR 0010). */
    get?(spaceId: string): Promise<{ settings: { cli: CliId; model: string; models?: Partial<Record<CliId, string>> } } | undefined>;
    toolchain?(spaceId: string): Promise<string | null>;
    /** Records a successful Verify of the binding (slice 35). */
    markRepositoryVerified?(spaceId: string, name?: string): Promise<string | null>;
    /** The tenant that owns the space: a run may walk only SYSTEM's versions and its own tenant's (ADR 0010). */
    tenantOf?(spaceId: string): Promise<string | undefined>;
    /** An attachment's stored text (slice 45): a run starts only with attachments its space holds. */
    attachmentBody?(spaceId: string, digest: string): Promise<string | undefined>;
  };
  /** The space's tenant settings (slice 31, ADR 0010): the CLIs and models offered, and the published toolchains. */
  tenantSettings?: { forSpace(spaceId: string): Promise<TenantSettings> };
};

export type PendingPause = {
  gateId: string;
  kind: string;
  /** The stage the gate belongs to; absent for plan approval. */
  stageId?: string;
  /** 0 for a stage's first run; 1 to MAX_REVISIONS after change requests. */
  revision: number;
  maxRevisions: number;
  /** The decisions this gate accepts. */
  options: GateDecisionKind[];
  /** Stages a skip-to may name: the planned stages after this one. */
  laterStages: string[];
  /** A phase-boundary gate: the phase it closes. Its stageId is the stage that closed the phase. */
  phase?: string;
  /** A stage-failed gate: why the attempt failed. */
  error?: string;
  /** A question gate: its round and the questions the stage asked in it. */
  round?: number;
  questions?: { questionId: string; text: string; choices: string[]; recommended: string | null; why: string | null }[];
};

export type PendingLearning = {
  gateId: string;
  stageId: string;
  choices: ["project", "team", "no"];
  questions: { candidateId: string; heading: string; text: string }[];
};

export type RunView = {
  runId: string;
  status: WorkflowRun["status"];
  output?: unknown;
  error?: string;
  execution: ExecutionHeader | undefined;
  pause?: PendingPause;
  learning?: PendingLearning;
};

const terminal = new Set<ExecutionHeader["status"]>(["SUCCEEDED", "FAILED", "CANCELLED"]);

/** Opens a session and starts the intent workflow. It does not wait for the run. */
export async function startIntent(
  deps: OperationDeps,
  request: {
    text?: unknown;
    scopeId?: unknown;
    spaceId?: unknown;
    depth?: unknown;
    testStrategy?: unknown;
    skipStages?: unknown;
    attachments?: unknown;
    draftId?: unknown;
    startedBy?: unknown;
    autoStarted?: unknown;
    tracker?: unknown;
    workflow?: unknown;
    /** The agent CLI chosen in Compose (slice 39). Absent: the space's recommended CLI and its model. */
    cli?: unknown;
    /** Per-repository choices (slice 41): a base branch and repository directories. */
    repositories?: unknown;
  },
  hasBranch: (url: string, branch: string) => Promise<boolean> = remoteHasBranch,
): Promise<{ sessionId: string; runId: string }> {
  if (typeof request.text !== "string" || request.text.trim().length === 0) {
    throw new OperationError(400, "start requires the intent text");
  }
  if (request.scopeId !== undefined && typeof request.scopeId !== "string") {
    throw new OperationError(400, "scopeId must be a string");
  }
  // A composed intent names its space; a CLI start runs in the default space.
  const spaceId = typeof request.spaceId === "string" && request.spaceId ? request.spaceId : (await deps.space.ensureDefault()).id;
  const composed = intentInputSchema
    .pick({ depth: true, testStrategy: true, skipStages: true, attachments: true, draftId: true, startedBy: true, autoStarted: true, tracker: true, workflow: true })
    .safeParse({
      ...(request.depth !== undefined ? { depth: request.depth } : {}),
      ...(request.testStrategy !== undefined ? { testStrategy: request.testStrategy } : {}),
      ...(request.skipStages !== undefined ? { skipStages: request.skipStages } : {}),
      ...(request.attachments !== undefined ? { attachments: request.attachments } : {}),
      ...(request.draftId !== undefined ? { draftId: request.draftId } : {}),
      ...(request.startedBy !== undefined ? { startedBy: request.startedBy } : {}),
      ...(request.autoStarted !== undefined ? { autoStarted: request.autoStarted } : {}),
      ...(request.tracker !== undefined ? { tracker: request.tracker } : {}),
      ...(request.workflow !== undefined && request.workflow !== null ? { workflow: request.workflow } : {}),
    });
  if (!composed.success) {
    throw new OperationError(400, composed.error.issues.map((issue) => issue.message).join("; "));
  }
  // Attachments travel by reference (slice 45): each must be stored for this space before a session opens.
  if (deps.space.attachmentBody) {
    for (const attachment of composed.data.attachments ?? []) {
      if (attachment.digest && (await deps.space.attachmentBody(spaceId, attachment.digest)) === undefined) {
        throw new OperationError(400, `Attachment ${attachment.name} is not stored for this space; attach it again`);
      }
    }
  }
  // A saved workflow version must exist, and be SYSTEM's or the space's own tenant's, before a session opens.
  const workflow = composed.data.workflow;
  const tenantId = deps.space.tenantOf ? await deps.space.tenantOf(spaceId) : undefined;
  if (workflow && tenantId && !workflowVisibleTo(workflow, tenantId)) {
    // Another tenant's version reads as missing: its existence is not this tenant's to know.
    throw new OperationError(404, `Workflow ${workflowLabel(workflow)} of ${workflow.workflowId} is not in the catalog`);
  }
  if (workflow && deps.catalog && !(await deps.catalog.getWorkflow(workflow))) {
    throw new OperationError(400, `Workflow ${workflowLabel(workflow)} of ${workflow.workflowId} is not in the catalog`);
  }
  // The space's tenant decides which CLIs, models, and toolchains it may use (slice 31, ADR 0010).
  let chosenToolchain: { id: string; image: string } | undefined;
  const pickedCli = request.cli === undefined || request.cli === null ? undefined : cliIdSchema.safeParse(request.cli);
  if (pickedCli && !pickedCli.success) throw new OperationError(400, "cli must be claude, codex, opencode or kiro");
  let agent: { cli: CliId; model: string } | undefined;
  if (deps.tenantSettings) {
    const platform = await deps.tenantSettings.forSpace(spaceId);
    const space = deps.space.get ? await deps.space.get(spaceId) : undefined;
    // A CLI chosen in Compose runs with the space's model for it, else the tenant's default, else the built-in one.
    if (pickedCli?.success && space) {
      agent = { cli: pickedCli.data, model: modelFor(space.settings, pickedCli.data, platform.agents.defaultModels) };
    }
    const problem = space ? agentPolicyProblem(platform.agents, agent ?? space.settings) : null;
    if (problem) throw new OperationError(409, `${problem} ${agent ? "Choose another CLI for this intent." : "Choose another in Space settings > Agent."}`);
    const picked = deps.space.toolchain ? await deps.space.toolchain(spaceId) : null;
    // Only the tenant's published list names an image: a request cannot.
    const toolchain = chooseToolchain(platform, "standard", picked);
    if (toolchain.id !== STANDARD_TOOLCHAIN_ID) chosenToolchain = { id: toolchain.id, image: toolchain.image };
  }
  // A start that names no version walks the space's choice (slice 30). The baseline stays the worker's import.
  if (!workflow && deps.catalog && deps.space.workflow && tenantId) {
    const choice = await deps.space.workflow(spaceId);
    if (choice.mode !== "baseline") {
      const chosen = await chooseWorkflow(choice, deps.catalog, tenantId);
      if (!chosen) {
        throw new OperationError(409, `This space runs workflow ${describeWorkflowChoice(choice, undefined)}; choose another in Space settings`);
      }
      composed.data.workflow = chosen;
    }
  }
  // Per-repository choices (slice 41): each names a bound repository, and a base branch it holds.
  let repositories: IntentRepository[] = [];
  if (request.repositories !== undefined && request.repositories !== null) {
    const chosen = z.array(intentRepositorySchema).max(20).safeParse(request.repositories);
    if (!chosen.success) throw new OperationError(400, chosen.error.issues.map((issue) => issue.message).join("; "));
    const bound = await allRepositories(deps, spaceId);
    for (const item of chosen.data) {
      const binding = bound.find((candidate) => candidate.name === item.name);
      if (!binding) throw new OperationError(400, `This space has no repository named ${item.name}`);
      if (item.baseBranch && item.baseBranch !== binding.baseBranch) {
        await checkBinding(deps, spaceId, { ...binding, baseBranch: item.baseBranch }, hasBranch);
      }
    }
    repositories = chosen.data.filter((item) => item.baseBranch || item.directories.length > 0);
  }
  const sessionId = await deps.session.create();
  const parsed = intentInputSchema.safeParse({
    sessionId,
    text: request.text,
    spaceId,
    ...(request.scopeId ? { scopeId: request.scopeId } : {}),
    ...composed.data,
    ...(chosenToolchain ? { toolchain: chosenToolchain } : {}),
    ...(agent ? { agent } : {}),
    ...(repositories.length > 0 ? { repositories } : {}),
  });
  if (!parsed.success) {
    throw new OperationError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  const run = await deps.engine.startWorkflow({ workflowId: deps.workflowId, input: parsed.data });
  return { sessionId, runId: run.id };
}

/**
 * Binds a space to a repository: a local git repository on the worker host, or a GitHub repository by its
 * HTTPS URL (slice 24). A local path must hold the base branch; a GitHub binding is checked with the
 * space's token. Intents that already started keep the branch they opened.
 */
export async function bindRepository(
  deps: OperationDeps,
  request: { url?: unknown; baseBranch?: unknown; name?: unknown; spaceId?: unknown; host?: unknown },
  hasBranch: (url: string, branch: string) => Promise<boolean> = remoteHasBranch,
): Promise<RepositoryBinding> {
  const given = typeof request.url === "string" ? request.url.trim() : "";
  const baseBranch = typeof request.baseBranch === "string" && request.baseBranch ? request.baseBranch : "main";
  const host =
    typeof request.host === "string" && request.host
      ? request.host
      : /^https:\/\/([^/@]+@)?(dev\.azure\.com|[A-Za-z0-9-]+\.visualstudio\.com)\//i.test(given)
        ? "azure-devops"
        : /^https:\/\//i.test(given)
          ? "github"
          : "local";
  // Azure DevOps's clone URL names the organization as a user; that name is dropped, never stored.
  const url = repositoryHostSchema.safeParse(host).success ? normalizeRepositoryUrl(host as RepositoryHost, given) : given;
  const fallbackName = decodeURIComponent(url.replace(/[\\/]+$/, "").split(/[\\/]/).pop()?.replace(/\.git$/, "") ?? "").replace(/[^A-Za-z0-9._-]+/g, "-");
  const name = typeof request.name === "string" && request.name ? request.name : fallbackName;
  const parsed = repositoryBindingSchema.safeParse({ name, url, baseBranch, host });
  if (!parsed.success) {
    throw new OperationError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  // Space settings names its space; the CLI binds the default space.
  const spaceId = typeof request.spaceId === "string" && request.spaceId ? request.spaceId : (await deps.space.ensureDefault()).id;
  await checkBinding(deps, spaceId, parsed.data, hasBranch);
  return deps.space.bindRepository(spaceId, parsed.data);
}

/** That the worker can reach the binding with the space's token, and that its base branch exists. */
async function checkBinding(
  deps: OperationDeps,
  spaceId: string,
  binding: RepositoryBinding,
  hasBranch: (url: string, branch: string) => Promise<boolean>,
): Promise<void> {
  if (binding.host === "local") {
    let found = false;
    try {
      found = await hasBranch(binding.url, binding.baseBranch);
    } catch {
      throw new OperationError(400, `${binding.url} is not a git repository the worker can read`);
    }
    if (!found) {
      throw new OperationError(400, `${binding.url} has no branch ${binding.baseBranch}`);
    }
    return;
  }
  if (!deps.repositoryAccess) throw new OperationError(503, "This worker cannot reach hosted repositories");
  try {
    const access = await deps.repositoryAccess(spaceId, binding);
    if (!access.provider) throw new Error(`No provider for ${binding.host}`);
    await access.provider.check(binding.baseBranch);
  } catch (error) {
    throw new OperationError(400, error instanceof Error ? error.message : "The repository could not be reached");
  }
}

/** The branches of the space's bound repository (slice 41), for choosing an intent's base branch in Compose. */
export async function repositoryBranches(
  deps: OperationDeps,
  spaceId: string,
  list: (url: string, auth: GitAuth | null) => Promise<string[]> = (url, auth) => remoteBranches(url, auth),
): Promise<{ repositories: { repository: string; baseBranch: string; branches: string[]; error?: string }[] }> {
  // Every repository the space binds (slice 42); one that cannot be read says why and offers its default branch.
  const repositories = [];
  for (const binding of await allRepositories(deps, spaceId)) {
    try {
      const auth = binding.host === "local" || !deps.repositoryAccess ? null : ((await deps.repositoryAccess(spaceId, binding)).auth ?? null);
      repositories.push({ repository: binding.name, baseBranch: binding.baseBranch, branches: await list(binding.url, auth) });
    } catch (error) {
      repositories.push({
        repository: binding.name,
        baseBranch: binding.baseBranch,
        branches: [],
        error: error instanceof Error ? error.message : "The repository's branches could not be read",
      });
    }
  }
  return { repositories };
}

/**
 * Verify (slice 35): checks the space's current binding again, as a bind does, without changing it. A token
 * that was revoked, or a base branch that was deleted, shows here before an intent finds out.
 */
export async function verifyRepository(
  deps: OperationDeps,
  spaceId: string,
  hasBranch: (url: string, branch: string) => Promise<boolean> = remoteHasBranch,
  name?: string,
): Promise<{ binding: RepositoryBinding; verifiedAt: string | null }> {
  // One repository by name (slice 42), or the space's first.
  const binding = name ? (await allRepositories(deps, spaceId)).find((item) => item.name === name) : await deps.space.repository(spaceId);
  if (!binding) throw new OperationError(404, name ? `This space has no repository named ${name}` : "This space has no repository bound");
  await checkBinding(deps, spaceId, binding, hasBranch);
  const verifiedAt = deps.space.markRepositoryVerified ? await deps.space.markRepositoryVerified(spaceId, binding.name) : null;
  return { binding, verifiedAt };
}

/** Every repository a space binds (slice 42); a store from before binds at most one. */
export async function allRepositories(deps: OperationDeps, spaceId: string): Promise<RepositoryBinding[]> {
  if (deps.space.repositories) return deps.space.repositories(spaceId);
  const one = await deps.space.repository(spaceId);
  return one ? [one] : [];
}

/** Removes one repository from a space (slice 42). Intents already started keep their branches there. */
export async function removeRepository(deps: OperationDeps, spaceId: string, name: string): Promise<{ removed: string }> {
  if (!deps.space.removeRepository) throw new OperationError(503, "This worker cannot remove repositories");
  if (!(await deps.space.removeRepository(spaceId, name))) throw new OperationError(404, `This space has no repository named ${name}`);
  return { removed: name };
}

/** The engine run, the execution record, and whichever question is open. */
export async function describeRun(deps: OperationDeps, runId: string): Promise<RunView> {
  const run = await loadRun(deps, runId);
  const execution = await deps.execution.get(runId);
  const gates = await deps.execution.gates(runId);
  const pause = await describePause(deps, runId, gates);
  const learning = await pendingLearning(deps, runId, gates);
  return {
    runId,
    status: run.status,
    ...(run.output !== undefined && run.output !== null ? { output: run.output } : {}),
    ...(run.error ? { error: run.error } : {}),
    execution,
    ...(pause ? { pause } : {}),
    ...(learning ? { learning } : {}),
  };
}

/**
 * Answers the open non-learning pause. Answering resumes that same run.
 * The answer is free text (which approves, as the CLI has always sent), or a structured decision:
 * { decision, feedback?, skipTo?, text? }. A decision must be one the gate offers.
 */
export async function answerPause(deps: OperationDeps, runId: string, answer: unknown): Promise<void> {
  const answered = answer !== null && typeof answer === "object" && "questions" in answer;
  const structured = !answered && answer !== null && typeof answer === "object" && "decision" in answer;
  const freeText = typeof answer === "string" ? answer : structured ? undefined : (answer as { text?: unknown } | null)?.text;
  if (!structured && !answered && (typeof freeText !== "string" || freeText.trim().length === 0)) {
    throw new OperationError(400, "answer requires the answer text");
  }
  await assertOpenRun(deps, runId);
  await assertCurrentEngine(deps, runId);
  const gates = await deps.execution.gates(runId);
  const learning = gates.find((gate) => gate.status === "PENDING" && gate.gateId.startsWith("learning:"));
  if (learning) {
    throw new OperationError(409, `Learning question ${learning.gateId} is open`);
  }
  const gate = gates.find((item) => item.status === "PENDING");
  if (!gate) {
    throw new OperationError(409, "No pause is open");
  }
  const target = resumeTarget(gate.gateId);
  if (answered) {
    if (target.kind !== "question") {
      throw new OperationError(409, `Gate ${gate.gateId} is not a question`);
    }
    const parsed = questionAnswerSchema.safeParse((answer as { questions: unknown }).questions);
    if (!parsed.success) {
      throw new OperationError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
    }
    await deps.engine.triggerEvent({
      runId,
      eventName: target.eventName,
      data: { text: questionAnswerText(parsed.data), questions: parsed.data },
    });
    return;
  }
  if (!structured) {
    await deps.engine.triggerEvent({ runId, eventName: target.eventName, data: { text: freeText as string } });
    return;
  }
  const parsed = gateDecisionSchema.safeParse(answer);
  if (!parsed.success) {
    throw new OperationError(400, parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  const pause = await describePause(deps, runId, [gate]);
  if (!pause || !pause.options.includes(parsed.data.decision)) {
    throw new OperationError(
      409,
      `Gate ${gate.gateId} does not offer ${parsed.data.decision}; it offers ${pause?.options.join(", ") ?? "nothing"}`,
    );
  }
  if (parsed.data.decision === "skip-to" && !pause.laterStages.includes(parsed.data.skipTo ?? "")) {
    throw new OperationError(400, `${parsed.data.skipTo} is not a stage after this gate`);
  }
  const custom = (answer as { text?: unknown }).text;
  const text = typeof custom === "string" && custom.trim().length > 0 ? custom : decisionText(parsed.data);
  // Who answered (slice 33), recorded with the answer: the autonomy choice names its member.
  const by = gateAnswerSchema.shape.by.safeParse((answer as { by?: unknown }).by);
  await deps.engine.triggerEvent({ runId, eventName: target.eventName, data: { text, decision: parsed.data, ...(by.success && by.data ? { by: by.data } : {}) } });
}

/** Answers the open learning question for one stage. */
export async function answerLearning(
  deps: OperationDeps,
  runId: string,
  stageId: unknown,
  selections: unknown,
): Promise<void> {
  if (typeof stageId !== "string" || stageId.length === 0) {
    throw new OperationError(400, "learn requires a stage id");
  }
  await assertOpenRun(deps, runId);
  await assertCurrentEngine(deps, runId);
  const gateId = learningGateId(stageId);
  const gates = await deps.execution.gates(runId);
  if (!gates.some((gate) => gate.gateId === gateId && gate.status === "PENDING")) {
    throw new OperationError(409, `Learning question ${gateId} is not open`);
  }
  const parsed = learningAnswerSchema.safeParse(selections);
  if (!parsed.success) {
    throw new OperationError(400, "Learning selections are not valid");
  }
  await deps.engine.triggerEvent({ runId, eventName: learningEventName(stageId), data: parsed.data });
}

/**
 * Cancels a waiting or failed run, as the sample's Cancel run does.
 * A running stage may hold a live sandbox, so a running run is refused.
 */
export async function cancelRun(deps: OperationDeps, runId: string): Promise<void> {
  const run = await loadRun(deps, runId);
  const execution = await deps.execution.get(runId);
  if (!execution) {
    throw new OperationError(404, `Run ${runId} has no execution record`);
  }
  if (execution.status === "CANCELLED") {
    return;
  }
  // While its construction lanes run, the parent waits between polls: it can be cancelled with its lanes.
  const running = deps.execution.lanes ? (await deps.execution.lanes(runId)).filter((lane) => lane.status === "RUNNING") : [];
  if (execution.status !== "WAITING" && execution.status !== "FAILED" && running.length === 0) {
    throw new OperationError(409, `Only a waiting or failed run can be cancelled; this run is ${execution.status}`);
  }
  if (run.status !== "completed" && run.status !== "cancelled") {
    await deps.engine.cancelWorkflow({ runId });
  }
  // A lane in the middle of a stage stops when that stage's step ends; the request does not wait for it.
  for (const lane of running) {
    if (lane.runId && deps.lanes) {
      void deps.lanes.cancel(lane.runId).catch((error: unknown) => console.error(`[worker] lane ${lane.laneId} cancel: ${String(error)}`));
    }
  }
  await deps.execution.setStatus(runId, "CANCELLED");
  await deps.execution.appendEvent(runId, "run-cancelled", { from: execution.status, ...(running.length ? { lanes: running.map((lane) => lane.laneId) } : {}) });
}

/**
 * Repair execution (slice 33): brings a run's lane records back in line with its lane runs after a crash or a
 * lost job. A lane whose run no longer exists is marked failed (so the run halts and asks), and a parent parked
 * on its lane poll is woken to settle finished lanes now instead of at its next poll.
 */
export async function repairRun(deps: OperationDeps, runId: string): Promise<{ lost: string[]; nudged: boolean }> {
  const run = await loadRun(deps, runId);
  const execution = await deps.execution.get(runId);
  if (!execution) throw new OperationError(404, `Run ${runId} has no execution record`);
  if (!deps.execution.lanes || !deps.lanes?.status || !deps.execution.setLane) {
    throw new OperationError(409, "This worker cannot repair lanes");
  }
  const lost: string[] = [];
  for (const lane of await deps.execution.lanes(runId)) {
    if (lane.status !== "RUNNING") continue;
    const child = lane.runId ? await deps.lanes.status(lane.runId).catch(() => undefined) : undefined;
    if (child) continue;
    await deps.execution.setLane(runId, lane.laneId, { status: "FAILED" });
    await deps.execution.appendEvent(runId, "lane-failed", { laneId: lane.laneId, reason: "The lane's run was lost; Repair execution marked it failed." });
    lost.push(lane.laneId);
  }
  const step = (run as { currentStepId?: string }).currentStepId ?? "";
  const nudged = run.status === "paused" && step.startsWith("lanes:wait#");
  if (nudged) await deps.engine.triggerEvent({ runId, eventName: `__poll_${step}` });
  await deps.execution.appendEvent(runId, "execution-repaired", { lost, nudged });
  return { lost, nudged };
}

/**
 * Restarts a run from one of its stages as a new run of the same intent (ADR 0008). The earlier run must
 * have reached that stage and must not be mid-stage; a waiting run is cancelled first. The new run carries
 * the stages before fromStage, runs the rest with the guidance, and presents its plan for approval.
 */
export async function restartRun(
  deps: OperationDeps,
  runId: string,
  request: { fromStage?: unknown; guidance?: unknown; skipStages?: unknown; revisedAnswers?: unknown; startedBy?: unknown },
): Promise<{ runId: string; restartOf: string }> {
  const run = await loadRun(deps, runId);
  const execution = await deps.execution.get(runId);
  if (!execution) {
    throw new OperationError(404, `Run ${runId} has no execution record`);
  }
  if (execution.status === "RUNNING") {
    throw new OperationError(409, "This run is in the middle of a stage. Restart it once it waits at a gate, fails, or finishes.");
  }
  const earlier = intentInputSchema.safeParse(run.input);
  if (!earlier.success) {
    throw new OperationError(422, "This run's input cannot be read, so it cannot be restarted");
  }
  const restart = restartSchema.safeParse({
    of: runId,
    fromStage: request.fromStage,
    guidance: request.guidance,
    revisedAnswers: request.revisedAnswers ?? [],
  });
  if (!restart.success) {
    throw new OperationError(400, restart.error.issues.map((issue) => `${issue.path.join(".") || "restart"}: ${issue.message}`).join("; "));
  }
  const events = await deps.execution.events(runId);
  if (events.some((event) => event.type === "run-restarted")) {
    throw new OperationError(409, "This run was already restarted. Restart the newer run instead.");
  }
  const stageOf = (event: { type: string; payload?: unknown }) =>
    event.type === "stage-started" || event.type === "stage-carried" ? ((event.payload as { stageId?: string } | undefined)?.stageId ?? null) : null;
  const reachedAt = events.findIndex((event) => stageOf(event) === restart.data.fromStage);
  if (reachedAt < 0) {
    throw new OperationError(400, `This run never reached ${restart.data.fromStage}, so it cannot restart from there`);
  }
  // Reshape turns off stages still to run. Stages before the restart point are carried and stay.
  const before = new Set(events.slice(0, reachedAt).map(stageOf).filter((stageId): stageId is string => stageId !== null));
  const reshape = (Array.isArray(request.skipStages) ? request.skipStages : []).filter(
    (item): item is string => typeof item === "string" && !before.has(item),
  );
  const input = intentInputSchema.safeParse({
    sessionId: earlier.data.sessionId,
    text: earlier.data.text,
    scopeId: earlier.data.scopeId,
    spaceId: earlier.data.spaceId,
    ...(earlier.data.depth ? { depth: earlier.data.depth } : {}),
    ...(earlier.data.testStrategy ? { testStrategy: earlier.data.testStrategy } : {}),
    skipStages: [...new Set([...earlier.data.skipStages, ...reshape])],
    attachments: earlier.data.attachments,
    // A restart walks the same workflow version, in the same toolchain, as the run it restarts.
    ...(earlier.data.workflow ? { workflow: earlier.data.workflow } : {}),
    ...(earlier.data.toolchain ? { toolchain: earlier.data.toolchain } : {}),
    // ...and on the CLI and model the intent was started with (slice 39), and its repository choices (slice 41).
    ...(earlier.data.agent ? { agent: earlier.data.agent } : {}),
    ...(earlier.data.repositories?.length ? { repositories: earlier.data.repositories } : {}),
    ...(typeof request.startedBy === "string" && request.startedBy
      ? { startedBy: request.startedBy }
      : earlier.data.startedBy
        ? { startedBy: earlier.data.startedBy }
        : {}),
    restart: restart.data,
  });
  if (!input.success) {
    throw new OperationError(400, input.error.issues.map((issue) => issue.message).join("; "));
  }
  if (input.data.skipStages.includes(restart.data.fromStage)) {
    throw new OperationError(400, `${restart.data.fromStage} is the stage the run restarts from, so it cannot be turned off`);
  }
  if (execution.status === "WAITING") {
    await cancelRun(deps, runId);
  }
  const started = await deps.engine.startWorkflow({ workflowId: deps.workflowId, input: input.data });
  await deps.execution.appendEvent(runId, "run-restarted", {
    as: started.id,
    fromStage: restart.data.fromStage,
    by: input.data.startedBy ?? null,
  });
  return { runId: started.id, restartOf: runId };
}

export function pendingPause(gates: readonly GateState[]): Pick<PendingPause, "gateId" | "kind"> | undefined {
  const gate = gates.find((item) => item.status === "PENDING" && !item.gateId.startsWith("learning:"));
  if (!gate) return undefined;
  const target = resumeTarget(gate.gateId);
  return { gateId: target.gateId, kind: target.kind };
}

/** The open pause with what it offers: its revision, its decisions, and the stages a skip may name. */
export async function describePause(
  deps: OperationDeps,
  runId: string,
  gates: readonly GateState[],
): Promise<PendingPause | undefined> {
  const open = pendingPause(gates);
  if (!open) return undefined;
  const base = baseGateId(open.gateId);
  const named = base.includes(":") ? base.slice(base.indexOf(":") + 1) : undefined;
  const gate = gates.find((item) => item.gateId === open.gateId);
  const revision = gateRevision(open.gateId);
  const phase = open.kind === "phase-boundary" ? named : undefined;
  const round = open.kind === "question" ? Number(named?.split("@")[1] ?? 1) : undefined;
  const laneGate = open.kind.startsWith("lane-");
  const stageId = laneGate
    ? undefined
    : open.kind === "phase-boundary" && gate?.stageInstanceId.startsWith(`${runId}:`)
      ? gate.stageInstanceId.slice(runId.length + 1)
      : open.kind === "question"
        ? named?.split("@")[0]
        : named;
  const questions =
    open.kind === "question" && gate
      ? (await deps.execution.questions(runId))
          .filter((item) => item.stageInstanceId === gate.stageInstanceId && item.revision === revision && item.round === round)
          .map((item) => ({ questionId: item.questionId, text: item.text, choices: item.choices, recommended: item.recommended, why: item.why }))
      : undefined;
  const events = await deps.execution.events(runId);
  const planned = [...events].reverse().find((event) => event.type === "stages-planned")?.payload as
    | { stageIds?: unknown }
    | undefined;
  const order = Array.isArray(planned?.stageIds) ? planned.stageIds.filter((id): id is string => typeof id === "string") : [];
  // A restart carries the stages before its restart point (ADR 0008); a skip never lands on one of those.
  const carried = ([...events].reverse().find((event) => event.type === "restart-prepared")?.payload as { carried?: unknown } | undefined)?.carried;
  const kept = new Set(Array.isArray(carried) ? carried.filter((id): id is string => typeof id === "string") : []);
  const ahead = order.filter((id) => !kept.has(id));
  const laterStages =
    open.kind === "plan-approval" ? ahead.slice(1) : stageId && ahead.includes(stageId) ? ahead.slice(ahead.indexOf(stageId) + 1) : [];
  return {
    ...open,
    ...(stageId && open.kind !== "plan-approval" ? { stageId } : {}),
    revision,
    maxRevisions: MAX_REVISIONS,
    options: gateOptions({ kind: open.kind as Parameters<typeof gateOptions>[0]["kind"], revision, laterStages }),
    laterStages:
      open.kind === "phase-boundary" || open.kind === "question" || open.kind === "stage-failed" || open.kind === "delivery-failed" || laneGate
        ? []
        : laterStages,
    ...(open.kind === "stage-failed" ? { error: failureOf(events, stageId) } : {}),
    ...(open.kind === "delivery-failed" ? { error: deliveryFailureOf(events) } : {}),
    ...(open.kind === "lane-halt" ? { error: laneFailuresOf(events) } : {}),
    ...(phase ? { phase } : {}),
    ...(round !== undefined ? { round, questions: questions ?? [] } : {}),
  };
}

async function pendingLearning(
  deps: OperationDeps,
  runId: string,
  gates: readonly GateState[],
): Promise<PendingLearning | undefined> {
  const gate = gates.find((item) => item.status === "PENDING" && item.gateId.startsWith("learning:"));
  if (!gate) return undefined;
  const candidates = await deps.memory.learningCandidates(runId, gate.stageInstanceId);
  return {
    gateId: gate.gateId,
    stageId: gate.gateId.slice("learning:".length),
    choices: ["project", "team", "no"],
    questions: candidates.map((candidate) => ({
      candidateId: candidate.candidateId,
      heading: candidate.heading,
      text: candidate.text,
    })),
  };
}

async function loadRun(deps: OperationDeps, runId: string): Promise<WorkflowRun> {
  try {
    return await deps.engine.getRun({ runId });
  } catch (error) {
    if (error instanceof Error && error.name === "WorkflowRunNotFoundError") {
      throw new OperationError(404, `Run ${runId} was not found`);
    }
    throw error;
  }
}

/**
 * Refuses to resume a run that started under an older engine. A resume replays the workflow, and a run
 * that parked before new steps were added would run steps it never had. Cancel still works on such a run.
 */
async function assertCurrentEngine(deps: OperationDeps, runId: string): Promise<void> {
  const events = await deps.execution.events(runId);
  const pinned = events.find((event) => event.type === "workflow-pinned");
  const payload = pinned?.payload;
  const version =
    payload !== null && typeof payload === "object" && typeof (payload as { engineVersion?: unknown }).engineVersion === "number"
      ? (payload as { engineVersion: number }).engineVersion
      : 1;
  if (version < RESUMABLE_ENGINE_VERSION) {
    throw new OperationError(
      409,
      `Run ${runId} started under engine version ${version}; this worker is version ${ENGINE_VERSION}. ` +
        "Resuming it would run steps it never had. Cancel it and start a new intent.",
    );
  }
}

async function assertOpenRun(deps: OperationDeps, runId: string): Promise<void> {
  await loadRun(deps, runId);
  const execution = await deps.execution.get(runId);
  if (!execution) {
    throw new OperationError(404, `Run ${runId} has no execution record`);
  }
  if (terminal.has(execution.status)) {
    throw new OperationError(409, `Run ${runId} is ${execution.status}`);
  }
}

/** The latest failure message recorded for a stage's attempt. */
/** The last delivery attempt's error (slice 26). */
/** Why the lanes a halt asks about failed: each lane's latest reason (slice 33). */
function laneFailuresOf(events: readonly { type: string; payload?: unknown }[]): string {
  const reasons = new Map<string, string>();
  for (const event of events) {
    if (event.type === "lanes-retried" || event.type === "lanes-skipped") reasons.clear();
    if (event.type !== "lane-failed") continue;
    const payload = event.payload as { laneId?: unknown; reason?: unknown } | undefined;
    if (typeof payload?.laneId === "string") reasons.set(payload.laneId, typeof payload.reason === "string" ? payload.reason : "The lane failed.");
  }
  return reasons.size === 0 ? "A construction lane failed." : [...reasons].map(([lane, reason]) => `${lane}: ${reason}`).join("\n");
}

function deliveryFailureOf(events: readonly { type: string; payload?: unknown }[]): string {
  const failed = [...events].reverse().find((event) => event.type === "delivery-failed");
  const message = (failed?.payload as { message?: unknown } | undefined)?.message;
  return typeof message === "string" ? message : "Delivery failed.";
}

function failureOf(events: readonly { type: string; payload?: unknown }[], stageId: string | undefined): string {
  const failed = [...events]
    .reverse()
    .find((event) => event.type === "stage-attempt-failed" && (event.payload as { stageId?: unknown } | undefined)?.stageId === stageId);
  const message = (failed?.payload as { message?: unknown } | undefined)?.message;
  return typeof message === "string" ? message : "The stage failed.";
}

function isText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** A `@quorum` ask (slice 47): the web app sends the run's context; the answer comes back as text. */
export async function askQuorum(
  deps: OperationDeps,
  request: { spaceId?: unknown; personId?: unknown; context?: unknown },
): Promise<{ answer: string }> {
  if (!deps.quorum) throw new OperationError(503, "Quorum needs a model credential on the worker");
  const raw = (request.context ?? {}) as Record<string, unknown>;
  const pairs = (value: unknown, title: "title" | "author", max: number) =>
    Array.isArray(value)
      ? value
          .filter((item): item is Record<string, unknown> => item !== null && typeof item === "object")
          .filter((item) => isText(item[title], 300) && isText(item.body, max))
          .slice(0, 200)
      : [];
  const transcript = pairs(raw.transcript, "author", 8_000).map((item) => ({ author: String(item.author), body: String(item.body) }));
  if (transcript.length === 0) throw new OperationError(400, "There is no question to answer");
  const anchored = raw.anchored && typeof raw.anchored === "object" ? (raw.anchored as Record<string, unknown>) : null;
  const context: QuorumContext = {
    intent: isText(raw.intent, 40_000) ? raw.intent : "",
    about: isText(raw.about, 300) ? raw.about : "the intent",
    anchored: anchored && isText(anchored.title, 300) && isText(anchored.body, 400_000) ? { title: anchored.title, body: anchored.body } : null,
    artifacts: pairs(raw.artifacts, "title", 400_000).map((item) => ({ title: String(item.title), body: String(item.body) })),
    transcript,
  };
  if (typeof request.spaceId !== "string" || !request.spaceId) throw new OperationError(400, "Name the space");
  try {
    const personId = typeof request.personId === "string" && request.personId ? request.personId : null;
    return { answer: await deps.quorum(request.spaceId, context, personId) };
  } catch (error) {
    if (error instanceof QuorumError || error instanceof ComposeError) throw new OperationError(422, error.message);
    throw error;
  }
}

/** Compose with AI for a draft: the scope that fits and a clearer statement of the intent. */
export async function suggestForDraft(
  deps: OperationDeps,
  request: { spaceId?: unknown; text?: unknown; scopes?: unknown; personId?: unknown },
): Promise<ComposeSuggestion> {
  if (!deps.suggest) throw new OperationError(503, "Compose with AI needs CAIDLC_MODEL_TOKEN on the worker");
  if (typeof request.text !== "string" || request.text.trim().length === 0) {
    throw new OperationError(400, "Describe the intent first");
  }
  if (request.text.length > 20_000) throw new OperationError(400, "The intent is too long to compose");
  const scopes = Array.isArray(request.scopes)
    ? request.scopes.filter(
        (scope): scope is ScopeChoice =>
          scope !== null &&
          typeof scope === "object" &&
          typeof (scope as ScopeChoice).id === "string" &&
          typeof (scope as ScopeChoice).description === "string" &&
          typeof (scope as ScopeChoice).depth === "string",
      )
    : [];
  if (scopes.length === 0) throw new OperationError(400, "No scopes to choose from");
  const spaceId = typeof request.spaceId === "string" && request.spaceId ? request.spaceId : (await deps.space.ensureDefault()).id;
  try {
    const personId = typeof request.personId === "string" && request.personId ? request.personId : null;
    return await deps.suggest(spaceId, { text: request.text, scopes }, personId);
  } catch (error) {
    if (error instanceof ComposeError) throw new OperationError(422, error.message);
    throw error;
  }
}
