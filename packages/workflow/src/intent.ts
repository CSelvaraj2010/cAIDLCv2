import { readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  MAX_REVISIONS,
  openHostedDelivery,
  type DeliveryRecord,
  type GitAuth,
  type IntentInput,
  type IntentTracker,
  type PullRequestProvider,
  type RepositoryBinding,
  type RepositoryHost,
  pauseNotice,
  type NotificationInput,
  ATTACHMENTS_DIR,
  readWriteSensor,
  writeSensorCommand,
  writeSensorsFor,
  MAX_QUESTION_ROUNDS,
  CLAUDE_CONFIG_DIR,
  answersPrompt,
  questionAnswerText,
  resumableClis,
  type QuestionAnswer,
  checkPhase,
  phaseCheckFeedback,
  phaseCheckReport,
  assembleReviewPrompt,
  effectiveReviewClass,
  parseReview,
  reviewFeedback,
  reviewKnowledgeId,
  scopeReviewCap,
  stageReview,
  decisionOf,
  type GateDecision,
  artifactEventPayloadSchema,
  artifactWriteSchema,
  assembleStagePrompt,
  ENGINE_VERSION,
  branchChanges,
  checkpoint,
  checkpointMessage,
  intentBranch,
  prepareCheckout,
  remoteBranchHead,
  REPO_DIR,
  assertHonoredSettings,
  cliEgress,
  cliIdSchema,
  cliProvider,
  parseStageStream,
  PROMPT_FILE,
  stageCliFiles,
  stageHeader,
  stageHumanValidation,
  stageRuleRefs,
  diaryHasEntry,
  gateAnswerSchema,
  intentInputSchema,
  keepLearnings,
  learningAnswerSchema,
  learningEventName,
  learningGateId,
  constructionLanes,
  integrateBranch,
  remoteHasBranch,
  isPerUnitStage,
  laneBranch,
  laneSettled,
  laneState,
  lanesToSkip,
  scheduleLanes,
  executionMetrics,
  integrationWaits,
  openRecordedDelivery,
  pauseSpec,
  runStageSensors,
  scopeCeremony,
  scopeRunsSensors,
  snapshotPark,
  snapshotStageDelivery,
  stageEnv,
  stageHarness,
  stageProduces,
  stageSensorIds,
  stagesForScope,
  storedTemplates,
  templateBodyFor,
  toolCallPayloadSchema,
  toolResultPayloadSchema,
  workflowPinSchema,
  type ArtifactStore,
  type Catalog,
  type Codekb,
  type ExecutionStore,
  type Graph,
  type Memory,
  type Sandbox,
  type SandboxPolicy,
  type SandboxResources,
  type PauseSpec,
  type Session,
  type SpaceStore,
  type WorkflowPin,
} from "@caidlc/core";
import { workflow, type WorkflowContext } from "pg-workflows";

export const INTENT_WORKFLOW_ID = "intent";
export const GATE_EVENT = "gate-answered";

/** Transcript tool name. The stage id is the catalog slug, not this name. */
const SHELL_TOOL = "shell";
const GATE_ID = "human-gate";

export type StageMcpScope = {
  intentId: string;
  executionId: string;
  stageInstanceId: string;
  stageId: string;
  spaceId: string;
  /** Scope frontmatter. Off hides the learning tool and skips the question. */
  learnings: boolean;
  /** reader for a reviewer, which reads the intent's documents and writes none. Defaults to author. */
  role?: "author" | "reader";
  /** Present when the stage may ask the person questions: the stage revision they belong to. */
  questionRevision?: number;
};

export type StageMcp = {
  url: string;
  token: string;
  close: () => Promise<void>;
};

export type StageStep = {
  sandbox: Sandbox;
  resources: SandboxResources;
  policy: SandboxPolicy;
  /**
   * Model credentials by provider. Present only for the stage command.
   * Not stored on the session, the execution, or a step result.
   */
  modelToken: (provider: "anthropic" | "openai", scope: { spaceId: string; personId: string | null }) => Promise<string | undefined>;
  /** Tells a person something happened on their run (slice 20). Failures are ignored by the engine. */
  notify?: (input: NotificationInput) => Promise<void>;
  /**
   * The worker's access to a hosted repository (slice 24, ADR 0003): git auth for clone and push, and the
   * pull-request provider. Resolved inside each step and never returned from one, so no credential is
   * cached in a step result, written to a record, or handed to the sandbox.
   */
  repositoryAccess?: (spaceId: string, binding: RepositoryBinding) => Promise<{ auth: GitAuth | null; provider: PullRequestProvider | null }>;
  /**
   * Comments on the intent's tracker issue after delivery (slice 27, ADR 0006). A failure is recorded and
   * never fails the run.
   */
  trackerSync?: (input: { spaceId: string; tracker: IntentTracker; runId: string; delivery: DeliveryRecord; merged: boolean }) => Promise<void>;
  /** Opens the stage MCP endpoint. Its token stays on the command and is not a step result. */
  openMcp: (scope: StageMcpScope) => Promise<StageMcp>;
  /**
   * The lane engine (slice 32, ADR 0005): starts one unit's lane run and reports how it ended. Absent, units
   * run their per-unit stages once, as before.
   */
  lanes?: {
    start(input: IntentInput): Promise<{ runId: string }>;
    status(runId: string): Promise<{ status: string; output: unknown; error: string | null }>;
  };
};

type IntentDeps = [
  session: Session,
  stage: StageStep,
  artifacts: ArtifactStore,
  graph: Graph,
  catalog: Catalog,
  execution: ExecutionStore,
  spaces: SpaceStore,
  codekb: Codekb,
  memory: Memory,
  workflowPin: WorkflowPin,
];

export function createIntentWorkflow(...deps: IntentDeps) {
  return workflow(INTENT_WORKFLOW_ID, intentHandler(...deps), { inputSchema: intentInputSchema });
}

/**
 * A construction lane's run (ADR 0005, slice 32), on the lane engine: the intent handler in lane mode, for one
 * unit. It never waits on a person. A lane that fails returns `{ failed }` so its parent can halt and say why.
 */
export function createLaneWorkflow(...deps: IntentDeps) {
  const handler = intentHandler(...deps);
  return workflow(
    LANE_WORKFLOW_ID,
    async (context) => {
      // pg-workflows needs one parsed step and completes a run on its last one: `lane-finished` is both.
      const { step } = context;
      let result: unknown;
      try {
        result = (await handler(context)) ?? {};
      } catch (error) {
        result = { failed: error instanceof Error ? error.message : String(error) };
      }
      return step.run("lane-finished", async () => result as Record<string, unknown>);
    },
    { inputSchema: intentInputSchema },
  );
}

function intentHandler(
  session: Session,
  stage: StageStep,
  artifacts: ArtifactStore,
  graph: Graph,
  catalog: Catalog,
  execution: ExecutionStore,
  spaces: SpaceStore,
  codekb: Codekb,
  memory: Memory,
  workflowPin: WorkflowPin,
) {
  return async ({ step, input, runId: ownRunId }: WorkflowContext<typeof intentInputSchema>) => {
      // A lane run (slice 32) works for its parent: every record it writes goes to the parent's execution.
      const lane = input.lane ?? null;
      const runId = lane ? lane.parentRunId : ownRunId;
      // A retried lane (slice 33) runs its stages again as later attempts of the same stage instances.
      const attemptBase = lane ? lane.attempt - 1 : 0;
      // A space's published toolchain image (slice 31) replaces the standard stage image for this run.
      const runResources = input.toolchain ? { ...stage.resources, image: input.toolchain.image } : stage.resources;
      // An intent's attachments go into each stage's workspace. Since slice 45 a run carries references; the text
      // is read from the space's attachment store inside the step and never becomes a step result.
      const placeAttachments = async (sandboxId: string) => {
        for (const attachment of input.attachments ?? []) {
          const body =
            attachment.body ?? (attachment.digest && spaces.attachmentBody ? await spaces.attachmentBody(input.spaceId, attachment.digest) : undefined);
          if (body === undefined) throw new Error(`Attachment ${attachment.name} is no longer stored for this space`);
          await stage.sandbox.writeFile(sandboxId, `${ATTACHMENTS_DIR}/${attachment.name}`, body);
        }
      };

      const pinned = lane ? (lane.pinned as never) : await step.run("pin-workflow", async () => {
        // A run walks the version it names (a saved default version, ADR 0004), else the imported baseline.
        const chosen = input.workflow ?? workflowPin;
        const version = await catalog.getWorkflow(chosen);
        if (!version) {
          throw new Error(
            `Workflow ${chosen.owner} ${chosen.workflowId} version ${chosen.version} is not in the catalog`,
          );
        }
        const pin = workflowPinSchema.parse({
          owner: version.owner,
          workflowId: version.workflowId,
          version: version.version,
        });
        const space = await spaces.get(input.spaceId);
        if (!space) {
          throw new Error(`Unknown space ${input.spaceId}`);
        }
        const header = await execution.open({
          executionId: runId,
          intentId: input.sessionId,
          workflow: pin,
          scopeId: input.scopeId,
          spaceId: space.id,
          // The CLI chosen for this intent in Compose (slice 39) replaces the space's recommended one on the snapshot.
          settings: input.agent ? { ...space.settings, cli: input.agent.cli, model: input.agent.model } : space.settings,
        });
        const event = await session.emitEvent(input.sessionId, "plan", pin);
        await execution.appendEvent(runId, "workflow-pinned", {
          ...pin,
          engineVersion: ENGINE_VERSION,
          scopeId: header.scopeId,
          spaceId: header.spaceId,
          settings: header.settings,
        });
        if (input.toolchain) {
          await execution.appendEvent(runId, "toolchain-chosen", { id: input.toolchain.id, image: input.toolchain.image });
        }
        if (input.autoStarted) {
          await execution.appendEvent(runId, "auto-started", { toggle: "auto-start", startedBy: input.startedBy ?? null });
        }
        if (input.tracker) {
          // The tracker issue this intent was accepted from (slice 27), for Intake and the Work card.
          await execution.appendEvent(runId, "tracker-linked", { kind: input.tracker.kind, key: input.tracker.key, url: input.tracker.url });
        }
        if (input.restart) {
          await execution.appendEvent(runId, "restarted-from", {
            of: input.restart.of,
            fromStage: input.restart.fromStage,
            guidance: input.restart.guidance,
            revisedAnswers: input.restart.revisedAnswers.length,
          });
        }
        // The run's own copy of the toggle (ADR 0007): a later change to the space leaves this run as it was.
        // Runs pinned before slice 20b cached no value here, so they keep waiting for a person.
        const autoApprovePlans = header.settings?.automation.autoApprovePlans;
        return {
          ...header.workflow,
          scopeId: header.scopeId,
          seq: event.seq,
          autoApprovePlans: autoApprovePlans?.on ? autoApprovePlans : null,
          // Lanes (slice 32) schedule only for runs pinned at engine version 10 or later.
          engineVersion: ENGINE_VERSION,
        };
      });

      if (!lane) await step.run("honor-settings", async () => {
        const header = await execution.get(runId);
        if (!header) {
          throw new Error(`Execution ${runId} is not open`);
        }
        if (!header.settings) {
          return { legacy: true };
        }
        try {
          assertHonoredSettings(header.settings);
        } catch (error) {
          await execution.setStatus(runId, "FAILED");
          throw error;
        }
        return { honored: true };
      });

      if (!lane) await step.run("record-intent", async () => {
        const event = await session.emitEvent(input.sessionId, "user", { text: input.restart ? input.restart.guidance : input.text });
        return { seq: event.seq };
      });

      // A lane is autonomous (ADR 0005): no plan, summary, approval, or learning gates, and no reviewer, since
      // lanes write their artifacts side by side.
      const ceremony = lane
        ? ({ ...lane.ceremony, planApproval: false, summaryConfirmation: false, stageApproval: false, learnings: false, reviewCap: "none" } as never)
        : await step.run("scope-ceremony", async () => {
        const pin = workflowPinSchema.parse(pinned);
        try {
          const heads = await catalog.resolveBlocks(pin.owner);
          const scopeHead = heads.find((block) => block.type === "scope" && block.id === input.scopeId);
          if (!scopeHead) {
            throw new Error(`Scope ${input.scopeId} is not in the catalog`);
          }
          const scopeBody = await catalog.getBlock({
            owner: scopeHead.owner,
            type: "scope",
            id: scopeHead.id,
            version: scopeHead.version,
          });
          if (scopeBody === undefined) {
            throw new Error(`Scope ${input.scopeId} is not in the catalog`);
          }
          const flags = scopeCeremony(scopeBody);
          let initialization: string[] = [];
          if (flags.learnings) {
            const composition = await catalog.getComposition(pin);
            if (!composition) {
              throw new Error(`Workflow ${pin.owner} ${pin.workflowId} version ${pin.version} has no composition`);
            }
            initialization = composition.placements
              .filter((placement) => placement.phaseId === "initialization")
              .map((placement) => placement.stageId);
          }
          return { ...flags, initialization, reviewCap: scopeReviewCap(scopeBody) };
        } catch (error) {
          await execution.setStatus(runId, "FAILED");
          throw error;
        }
      });

      if (!lane) await step.run("store-templates", async () => {
        const pin = workflowPinSchema.parse(pinned);
        const heads = await catalog.resolveBlocks(pin.owner);
        const blocks: { type: string; id: string; body: string }[] = [];
        for (const head of heads) {
          if (head.type !== "template") continue;
          const body = await catalog.getBlock({
            owner: head.owner,
            type: "template",
            id: head.id,
            version: head.version,
          });
          if (body === undefined) continue;
          blocks.push({ type: "template", id: head.id, body });
        }
        const templates = storedTemplates(blocks);
        await memory.ensureTemplates(input.spaceId, templates);
        return { count: templates.length };
      });

      const plan = lane ? ({ ruleRefs: lane.ruleRefs, skipped: [], stages: lane.stages } as never) : await step.run("load-composition", async () => {
        const pin = workflowPinSchema.parse(pinned);
        const composition = await catalog.getComposition(pin);
        if (!composition) {
          throw new Error(`Workflow ${pin.owner} ${pin.workflowId} version ${pin.version} has no composition`);
        }
        try {
          // Stages turned off in the Compose stage grid are skipped like the scope's own skips.
          const turnedOff = new Set(input.skipStages ?? []);
          const stages = stagesForScope(composition, input.scopeId).filter((placement) => !turnedOff.has(placement.stageId));
          if (stages.length === 0) {
            throw new Error(`Scope ${input.scopeId} executes no stages`);
          }
          return {
            ruleRefs: composition.ruleRefs,
            skipped: composition.placements
              .filter((placement) => placement.scopes[input.scopeId] === "SKIP" || turnedOff.has(placement.stageId))
              .map((placement) => placement.stageId),
            stages: stages.map((placement) => {
              if (!placement.blockOwner || placement.blockVersion === undefined) {
                throw new Error(`Stage ${placement.stageId} has no pinned block version`);
              }
              return {
                stageId: placement.stageId,
                phaseId: placement.phaseId,
                blockOwner: placement.blockOwner,
                blockVersion: placement.blockVersion,
              };
            }),
          };
        } catch (error) {
          await execution.setStatus(runId, "FAILED");
          throw error;
        }
      });

      if (!lane) await step.run("plan-stages", async () => {
        for (const planned of plan.stages) {
          await execution.putStage({
            executionId: runId,
            stageInstanceId: `${runId}:${planned.stageId}`,
            stageId: planned.stageId,
            status: "PENDING",
            attempt: 1,
          });
        }
        for (const stageId of plan.skipped ?? []) {
          await execution.putStage({
            executionId: runId,
            stageInstanceId: `${runId}:${stageId}`,
            stageId,
            status: "SKIPPED",
            attempt: 1,
          });
          await execution.appendEvent(runId, "stage-skipped", {
            stageInstanceId: `${runId}:${stageId}`,
            stageId,
            ...((input.skipStages ?? []).includes(stageId) ? { reason: "compose" } : {}),
          });
        }
        // The order stages run in; a gate's skip-to choices are the stages after its own.
        await execution.appendEvent(runId, "stages-planned", { stageIds: plan.stages.map((planned) => planned.stageId) });
        return { pending: plan.stages.length, skipped: (plan.skipped ?? []).length };
      });

      // A restart (ADR 0008): carry the stages before fromStage, retire every later result, and find where
      // the new branch starts on the earlier run's branch. Runs without a restart never take this step.
      const restarted = input.restart
        ? await step.run("prepare-restart", async () => {
            const restart = input.restart!;
            const index = plan.stages.findIndex((planned) => planned.stageId === restart.fromStage);
            if (index < 0) {
              await execution.setStatus(runId, "FAILED");
              throw new Error(`Stage ${restart.fromStage} is not in this run's plan`);
            }
            if (!artifacts.retireExcept) {
              await execution.setStatus(runId, "FAILED");
              throw new Error("This artifact store cannot retire results, so the run cannot restart");
            }
            const carried = plan.stages.slice(0, index).map((planned) => planned.stageId);
            const earlier = await execution.events(restart.of);
            const prepared = [...earlier].reverse().find((event) => event.type === "restart-prepared")?.payload as
              | { seed?: { branch: string; commit: string } | null; answers?: { stageId: string; text: string; answer: string }[] }
              | undefined;
            const retired = await artifacts.retireExcept(input.sessionId, carried);
            await graph.retire?.(input.sessionId);
            // The new branch starts at the last commit a carried stage made on the earlier branch, in each repository
            // (slice 42): the first branch opened is the lead repository; a commit naming no repository is the lead's.
            const openedAll = earlier
              .filter((event) => event.type === "branch-opened")
              .map((event) => event.payload as { branch?: string; repository?: string });
            const opened = openedAll[0];
            const leadRepository = opened?.repository;
            const lastCommitIn = (repository: string | undefined) =>
              [...earlier].reverse().find((event) => {
                const payload = event.payload as { stageId?: string; commit?: string | null; repository?: string };
                return (
                  event.type === "stage-committed" &&
                  !!payload.commit &&
                  carried.includes(payload.stageId ?? "") &&
                  (payload.repository ?? leadRepository) === repository
                );
              })?.payload as { commit?: string } | undefined;
            const lastCommit = lastCommitIn(leadRepository);
            const seed =
              lastCommit?.commit && opened?.branch
                ? { branch: opened.branch, commit: lastCommit.commit }
                : carried.length > 0 && prepared?.seed
                  ? prepared.seed
                  : null;
            const seeds: Record<string, { branch: string; commit: string }> = {};
            for (const other of openedAll.slice(1)) {
              const commit = other.repository ? lastCommitIn(other.repository)?.commit : undefined;
              if (other.repository && other.branch && commit) seeds[other.repository] = { branch: other.branch, commit };
            }
            // Answers carried from the earlier run (and its own restart), then the revised answers in their place.
            const answers: { stageId: string; text: string; answer: string }[] = (prepared?.answers ?? []).filter((item) =>
              carried.includes(item.stageId),
            );
            for (const question of await execution.questions(restart.of)) {
              const stageId = question.stageInstanceId.slice(restart.of.length + 1);
              if (question.answer === null || !carried.includes(stageId)) continue;
              answers.push({ stageId, text: question.text, answer: question.answer });
            }
            for (const revised of restart.revisedAnswers) {
              const at = answers.findIndex((item) => item.stageId === revised.stageId && item.text === revised.text);
              if (at >= 0) answers[at] = revised;
              else answers.push(revised);
            }
            // Delivery notes of carried stages come from their current artifacts.
            const notes: { stageId: string; note: ReturnType<typeof snapshotStageDelivery> }[] = [];
            for (const stageId of carried) {
              const artifact = await artifacts.currentByStage(input.sessionId, stageId);
              if (!artifact) continue;
              try {
                notes.push({ stageId, note: snapshotStageDelivery(stageId, artifact.body) });
              } catch {
                // A carried artifact that no longer parses adds nothing to delivery.
              }
            }
            await execution.appendEvent(runId, "restart-prepared", {
              of: restart.of,
              fromStage: restart.fromStage,
              carried,
              retired,
              seed,
              ...(Object.keys(seeds).length > 0 ? { seeds } : {}),
              answers,
              revised: restart.revisedAnswers,
            });
            return { carried, seed, seeds, answers, notes };
          })
        : null;
      const carriedStages = new Set(restarted?.carried ?? []);

      const branch = lane ? (lane.branch as never) : await step.run("open-branch", async () => {
        // Every repository the space binds (slice 42), the first one leading; a store before it binds one.
        const bindings = spaces.repositories ? await spaces.repositories(input.spaceId) : [];
        const first = bindings[0] ?? (await spaces.repository(input.spaceId));
        if (!first) return null;
        const name = intentBranch(input.text, runId);
        const open = async (binding: RepositoryBinding, seed: unknown) => {
          // The intent's own choices for this repository (slice 41): another base branch, and repository directories.
          const chosen = (input.repositories ?? []).find((item) => item.name === binding.name);
          const base = chosen?.baseBranch ?? binding.baseBranch;
          const directories = chosen?.directories ?? [];
          await execution.appendEvent(runId, "branch-opened", {
            repository: binding.name,
            base,
            branch: name,
            ...(directories.length > 0 ? { directories } : {}),
            ...(seed ? { from: seed } : {}),
          });
          return { repository: binding.name, url: binding.url, base, name, host: binding.host, directories };
        };
        const lead = await open(first, restarted?.seed);
        const extras = [];
        for (const binding of bindings.slice(1)) extras.push(await open(binding, restarted?.seeds?.[binding.name]));
        return { ...lead, extras };
      });

      /** The repository directories this run checks out (slice 41); runs opened before it check out everything. */
      const dirsOf = (opened: unknown): string[] => {
        const dirs = (opened as { directories?: unknown } | null)?.directories;
        return Array.isArray(dirs) ? dirs.filter((dir): dir is string => typeof dir === "string") : [];
      };

      /** The repositories this run works on (slice 42): the lead one, then the space's further ones. */
      type OpenedRepository = { repository: string; url: string; base: string; name: string; host?: string; directories?: string[] };
      const reposOf = (opened: unknown): OpenedRepository[] => {
        if (!opened) return [];
        const extras = (opened as { extras?: unknown }).extras;
        return [opened as OpenedRepository, ...(Array.isArray(extras) ? (extras as OpenedRepository[]) : [])];
      };
      const repos = reposOf(branch);
      /** One repository's checkout: the workspace's repo folder, or with several, a folder per repository inside it. */
      const checkoutOf = (workspace: string, repo: OpenedRepository) =>
        repos.length > 1 ? path.join(workspace, REPO_DIR, repo.repository) : path.join(workspace, REPO_DIR);

      /** The host's access for a repository. Branches opened before slice 24 are local. */
      const accessOf = async (repo: OpenedRepository | null): Promise<{ auth: GitAuth | null; provider: PullRequestProvider | null }> => {
        if (!repo || !stage.repositoryAccess) return { auth: null, provider: null };
        const host = (repo.host ?? "local") as RepositoryHost;
        if (host === "local") return { auth: null, provider: null };
        return stage.repositoryAccess(input.spaceId, { name: repo.repository, url: repo.url, baseBranch: repo.base, host });
      };
      /** The lead repository's access. */
      const access = () => accessOf(repos[0] ?? null);

      /** Checks out every repository into a workspace; returns the lead one's checkout. */
      const checkoutAll = async (workspace: string, seed?: { branch: string; commit: string } | null) => {
        let lead: Awaited<ReturnType<typeof prepareCheckout>> | null = null;
        for (const [index, repo] of repos.entries()) {
          const done = await prepareCheckout({
            remote: repo.url,
            base: repo.base,
            branch: repo.name,
            dir: checkoutOf(workspace, repo),
            seed: index === 0 ? (seed ?? null) : (restarted?.seeds?.[repo.repository] ?? null),
            auth: (await accessOf(repo)).auth,
            directories: dirsOf(repo),
          });
          if (index === 0) lead = done;
        }
        return lead as Awaited<ReturnType<typeof prepareCheckout>>;
      };

      /** Commits what a stage left in each checkout and pushes each intent branch. */
      const commitStage = async (
        stageInstanceId: string,
        stageId: string,
        sandboxId: string,
        outcome: "succeeded" | "failed",
        summary?: string,
      ) => {
        if (!branch) return null;
        const workspace = await stage.sandbox.hostWorkspace(sandboxId);
        let commit: string | null = null;
        const changes: { status: string; path: string }[] = [];
        for (const repo of repos) {
          const saved = await checkpoint({
            dir: checkoutOf(workspace, repo),
            branch: repo.name,
            message: checkpointMessage({ stageId, executionId: runId, outcome, ...(summary ? { summary } : {}) }),
            auth: (await accessOf(repo)).auth,
            directories: dirsOf(repo),
          });
          await execution.appendEvent(runId, "stage-committed", {
            stageInstanceId,
            stageId,
            outcome,
            ...(repos.length > 1 ? { repository: repo.repository } : {}),
            branch: repo.name,
            commit: saved.commit,
            changes: saved.changes,
          });
          commit ??= saved.commit;
          // With several repositories, a path names its repository folder, as the stage saw it.
          changes.push(...saved.changes.map((change) => (repos.length > 1 ? { ...change, path: `${repo.repository}/${change.path}` } : change)));
        }
        return { commit, changes };
      };

      const failClosed = async (stageInstanceId: string, stageId: string, error: unknown): Promise<void> => {
        await execution.putStage({
          executionId: runId,
          stageInstanceId,
          stageId,
          status: "FAILED",
          attempt: 1,
        });
        if (!lane) await execution.setStatus(runId, "FAILED");
        const message = error instanceof Error ? error.message : "stage failed";
        await execution.appendEvent(runId, "stage-failed", { stageInstanceId, message });
      };

      const failStage = async (
        stageInstanceId: string,
        stageId: string,
        sandboxId: string,
        error: unknown,
      ): Promise<void> => {
        // The sample commits after every stage exit, failure included. A stage that failed before
        // its checkout existed has nothing to commit.
        try {
          await commitStage(stageInstanceId, stageId, sandboxId, "failed");
        } catch {
          // Keep the original failure.
        }
        await stage.sandbox.destroy(sandboxId);
        await failClosed(stageInstanceId, stageId, error);
      };

      const runReviewer = async (
        stageInstanceId: string,
        stageId: string,
        prompt: string,
      ): Promise<{ text: string; usage: unknown; cli: string; model: string }> => {
        const current = await execution.get(runId);
        const chosen = current?.settings;
        if (!chosen) throw new Error("Execution has no settings snapshot");
        assertHonoredSettings(chosen);
        const cli = cliIdSchema.exclude(["kiro"]).parse(chosen.cli);
        const modelToken = await stage.modelToken(cliProvider[cli], { spaceId: input.spaceId, personId: input.startedBy ?? null });
        if (!modelToken) throw new Error(`No ${cliProvider[cli]} model credential is configured for the ${cli} CLI`);
        const sandbox = await stage.sandbox.provision(runResources, {
          ...stage.policy,
          allowedDomains: [...cliEgress[cli]],
        });
        let mcp: StageMcp | undefined;
        try {
          // The reviewer checks the artifact's claims against the same branch the stage worked on.
          if (branch) {
            const workspace = await stage.sandbox.hostWorkspace(sandbox.id);
            await checkoutAll(workspace);
          }
          await stage.sandbox.writeFile(sandbox.id, PROMPT_FILE, prompt);
          mcp = await stage.openMcp({
            intentId: input.sessionId,
            executionId: runId,
            stageInstanceId,
            stageId,
            spaceId: input.spaceId,
            learnings: false,
            role: "reader",
          });
          for (const file of stageCliFiles(cli, mcp.url)) {
            await stage.sandbox.writeFile(sandbox.id, file.path, file.body);
          }
          const prepared = stageEnv(cli, { modelToken, model: chosen.model, mcpUrl: mcp.url, mcpToken: mcp.token });
          const stdout = await stage.sandbox.execute(sandbox.id, prepared.command, prepared.env, () => undefined);
          const result = parseStageStream(cli, stdout);
          if (result.error) throw new Error(result.error);
          return { text: result.summary, usage: result.usage, cli, model: chosen.model };
        } finally {
          await mcp?.close().catch(() => undefined);
          await stage.sandbox.destroy(sandbox.id).catch(() => undefined);
        }
      };

      // Returns the person's decision. While the run is parked the resume step is skipped and this is
      // undefined, so callers treat undefined as "carry on" and the steps after it are skipped too.
      /** One notification to the run's starter, keyed so a replayed step never repeats it. */
      const tellStarter = async (kind: NotificationInput["kind"], title: string, key: string) => {
        if (!input.startedBy || !stage.notify) return;
        const line = input.text.trim().split(/\r?\n/)[0] ?? "";
        await stage
          .notify({
            personId: input.startedBy,
            spaceId: input.spaceId,
            runId,
            kind,
            title,
            body: line.length > 120 ? `${line.slice(0, 117)}…` : line,
            href: `/intents/${runId}`,
            key: `${runId}:${key}`,
          })
          .catch(() => undefined);
      };

      const awaitPause = async (
        spec: PauseSpec,
        stageInstanceId: string,
        names: { open: string; wait: string; resume: string },
      ): Promise<(GateDecision & { questions?: QuestionAnswer }) | undefined> => {
        // A lane has no one to ask (ADR 0005): questions take the recommended answers; nothing else pauses.
        if (lane) {
          if (spec.kind === "question") {
            return { decision: "approve", questions: { mode: "chat", answers: [], message: LANE_ANSWER } } as never;
          }
          return { decision: "approve" } as never;
        }
        await step.run(names.open, async () => {
          await execution.setStatus(runId, "WAITING");
          await execution.openGate({
            executionId: runId,
            gateId: spec.gateId,
            stageInstanceId,
          });
          await execution.appendEvent(runId, "pause-opened", {
            gateId: spec.gateId,
            stageInstanceId,
            kind: spec.kind,
          });
          // The member who started the run hears that it needs them (or that a stage failed and is held).
          await tellStarter(
            spec.kind === "stage-failed" ? "stage-failed" : "needs-you",
            pauseNotice(spec.kind, stageInstanceId.startsWith(`${runId}:`) ? stageInstanceId.slice(runId.length + 1) : null),
            spec.gateId,
          );
          return { gateId: spec.gateId };
        });
        const answered = await step.waitFor(names.wait, {
          eventName: spec.eventName,
          schema: gateAnswerSchema,
        });
        const resumed = await step.run(names.resume, async () => {
          const parsed = gateAnswerSchema.parse(answered);
          const decision = decisionOf(parsed);
          await execution.answerGate(runId, spec.gateId, parsed.text);
          await execution.setStatus(runId, "RUNNING");
          await execution.appendEvent(runId, "pause-answered", {
            gateId: spec.gateId,
            decision: decision.decision,
            ...(decision.feedback ? { feedback: decision.feedback } : {}),
            ...(decision.skipTo ? { skipTo: decision.skipTo } : {}),
            ...(decision.skipStages?.length ? { skipStages: decision.skipStages } : {}),
            ...(parsed.by ? { by: parsed.by } : {}),
          });
          // A question gate answered with free text (the CLI) is a chat reply.
          const questions = spec.kind === "question" ? (parsed.questions ?? { mode: "chat" as const, answers: [], message: parsed.text }) : undefined;
          return { gateId: spec.gateId, decision, ...(questions ? { questions } : {}) };
        });
        // Runs recorded before engine version 3 stored no decision: their answers approved.
        const done = resumed as typeof resumed | undefined;
        if (!done) return undefined;
        return { ...(done.decision ?? { decision: "approve" }), ...(done.questions ? { questions: done.questions } : {}) };
      };

      /**
       * A stage-loop step. A step body that throws is recorded as the stage's failure (its result is cached,
       * so a replay never runs it again) and raised as StageFailure, which holds the stage at a stage-failed
       * gate instead of failing the run.
       */
      const guard = async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
        const result = (await step.run(name, async () => {
          try {
            return await fn();
          } catch (error) {
            return { [FAILURE_KEY]: error instanceof Error ? error.message : String(error) };
          }
        })) as T | { [FAILURE_KEY]: string } | undefined;
        if (result !== null && typeof result === "object" && FAILURE_KEY in result) {
          throw new StageFailure((result as { [FAILURE_KEY]: string })[FAILURE_KEY]);
        }
        return result as T;
      };

      let planNotes: string | null = null;
      let skipUntil: string | null = null;
      const planToggle = (pinned as { autoApprovePlans?: { on: boolean; setBy: { id: string; name: string } | null } | null } | undefined)
        ?.autoApprovePlans;
      const reshaped = new Set<string>();
      const presentsPlan = ceremony.planApproval || !!input.restart;
      if (presentsPlan && planToggle?.on) {
        // Auto-approve plans answers this gate and no other; every later gate still waits for a member.
        await step.run("auto-approve-plan", async () => {
          const event = await execution.appendEvent(runId, "plan-approval-skipped", {
            gateId: "plan-approval",
            toggle: "auto-approve-plans",
            setBy: planToggle.setBy,
          });
          return { seq: event.seq };
        });
      } else if (presentsPlan) {
        const planDecision = await awaitPause(pauseSpec("plan-approval"), `${runId}:plan`, {
          open: "open-plan-approval",
          wait: "plan-approval",
          resume: "resume-plan-approval",
        });
        planNotes = planDecision?.feedback ?? null;
        for (const stageId of planDecision?.skipStages ?? []) {
          // The stage a restart starts from always runs; reshape cannot turn it off.
          if (plan.stages.some((item) => item.stageId === stageId) && !carriedStages.has(stageId) && stageId !== input.restart?.fromStage) {
            reshaped.add(stageId);
          }
        }
        if (
          planDecision?.decision === "skip-to" &&
          plan.stages.some((item) => item.stageId === planDecision.skipTo) &&
          !carriedStages.has(planDecision.skipTo ?? "")
        ) {
          skipUntil = planDecision.skipTo ?? null;
        }
      }
      const notedAt = new Map<string, number>();

      const noted: {
        units: { id: string; title: string; files: { path: string; body: string }[]; dependsOn: string[] }[];
        environments: { stageId: string; name: string }[];
        trackers: string[];
      }[] = [];
      let lastStageId = "";
      let currentPhase: string | null = lane ? (lane.stages[0]?.phaseId ?? null) : null;

      // Per-unit stages (ADR 0005): known for runs pinned since slice 32 when a lane engine is present.
      const engineVersion = (pinned as { engineVersion?: number } | undefined)?.engineVersion ?? 0;
      const perUnit =
        !lane && stage.lanes && engineVersion >= 10
          ? await step.run("find-per-unit-stages", async () => {
              const stageIds: string[] = [];
              for (const planned of plan.stages) {
                const body = await catalog.getBlock({ owner: planned.blockOwner, type: "stage", id: planned.stageId, version: planned.blockVersion });
                if (body && isPerUnitStage(body)) stageIds.push(planned.stageId);
              }
              return { stageIds };
            })
          : null;
      let lanesHandled = false;
      const handledByLanes = new Set<string>();
      for (const planned of plan.stages) {
        const stageId = planned.stageId;
        const stageInstanceId = lane ? `${runId}:${stageId}--${lane.laneId}` : `${runId}:${stageId}`;
        lastStageId = stageId;
        const phase = planned.phaseId ?? null;
        const phaseChange = phase !== currentPhase ? { from: currentPhase, to: phase } : null;
        currentPhase = phase;
        // A restart carries the stages before the one it restarted from (ADR 0008).
        if (carriedStages.has(stageId)) {
          const carriedPhase = phaseChange;
          const from = input.restart?.of ?? null;
          await step.run(`carry:${stageId}`, async () => {
            if (carriedPhase?.from) {
              await execution.appendEvent(runId, "phase-completed", { phase: carriedPhase.from });
            }
            if (carriedPhase?.to) {
              await execution.appendEvent(runId, "phase-started", { phase: carriedPhase.to });
            }
            await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "SUCCEEDED", attempt: 1 });
            const event = await execution.appendEvent(runId, "stage-carried", { stageInstanceId, stageId, from });
            return { seq: event.seq };
          });
          const carriedNote = restarted?.notes.find((item) => item.stageId === stageId)?.note;
          if (carriedNote && !notedAt.has(stageId)) {
            notedAt.set(stageId, noted.length);
            noted.push(carriedNote);
          }
          continue;
        }
        // A person can skip ahead from plan approval or a stage approval; the stages between are skipped.
        if (skipUntil !== null && skipUntil !== stageId) {
          const skippedPhase = phaseChange;
          await step.run(`skip:${stageId}`, async () => {
            if (skippedPhase?.from) {
              await execution.appendEvent(runId, "phase-completed", { phase: skippedPhase.from });
            }
            if (skippedPhase?.to) {
              await execution.appendEvent(runId, "phase-started", { phase: skippedPhase.to });
            }
            await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "SKIPPED", attempt: 1 });
            const event = await execution.appendEvent(runId, "stage-skipped", {
              stageInstanceId,
              stageId,
              reason: "person",
              skipTo: skipUntil,
            });
            return { seq: event.seq };
          });
          continue;
        }
        skipUntil = null;
        // Reshape: plan approval turned this stage off.
        if (reshaped.has(stageId)) {
          const reshapedPhase = phaseChange;
          await step.run(`reshape:${stageId}`, async () => {
            if (reshapedPhase?.from) {
              await execution.appendEvent(runId, "phase-completed", { phase: reshapedPhase.from });
            }
            if (reshapedPhase?.to) {
              await execution.appendEvent(runId, "phase-started", { phase: reshapedPhase.to });
            }
            await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "SKIPPED", attempt: 1 });
            const event = await execution.appendEvent(runId, "stage-skipped", { stageInstanceId, stageId, reason: "reshaped" });
            return { seq: event.seq };
          });
          continue;
        }
        // Construction lanes (ADR 0005, slice 32): once units exist, the per-unit stages run once per unit, each
        // unit in its own lane run on its own branch, up to the space's parallelism at once.
        if (handledByLanes.has(stageId)) continue;
        if (!lane && perUnit?.stageIds.includes(stageId) && !lanesHandled) {
          const unitsForLanes: { id: string; title: string; dependsOn: string[] }[] = [];
          // A parked replay holds undefined notes for stages whose steps it skipped (slice 33): they add nothing.
          for (const item of noted) {
            for (const unit of item?.units ?? []) {
              const existing = unitsForLanes.find((candidate) => candidate.id === unit.id);
              if (!existing) unitsForLanes.push({ id: unit.id, title: unit.title, dependsOn: [...unit.dependsOn] });
              else if (unit.dependsOn.length > 0 && existing.dependsOn.length === 0) existing.dependsOn = [...unit.dependsOn];
            }
          }
          const here = plan.stages.findIndex((item) => item.stageId === stageId);
          const laneStageIds = perUnit.stageIds.filter((id) => {
            const at = plan.stages.findIndex((item) => item.stageId === id);
            return at >= here && !reshaped.has(id) && !carriedStages.has(id);
          });
          if (unitsForLanes.length > 0 && laneStageIds.length > 0 && stage.lanes) {
            lanesHandled = true;
            for (const id of laneStageIds) handledByLanes.add(id);
            const lanes = stage.lanes;
            const laneChange = phaseChange;
            const laneStages = plan.stages.filter((item) => laneStageIds.includes(item.stageId));
            const lanePlan = await step.run("lanes:plan", async () => {
              if (laneChange?.from) await execution.appendEvent(runId, "phase-completed", { phase: laneChange.from });
              if (laneChange?.to) await execution.appendEvent(runId, "phase-started", { phase: laneChange.to });
              const records = constructionLanes(unitsForLanes);
              await execution.recordLanes(runId, records);
              for (const id of laneStageIds) {
                await execution.putStage({ executionId: runId, stageInstanceId: `${runId}:${id}`, stageId: id, status: "RUNNING", attempt: 1 });
              }
              const header = await execution.get(runId);
              const parallelism = header?.settings?.parallelism ?? 1;
              const event = await execution.appendEvent(runId, "lanes-planned", {
                lanes: records.length,
                ready: records.filter((record) => record.status === "READY").length,
                blocked: records.filter((record) => record.status === "BLOCKED").length,
                stageIds: laneStageIds,
                parallelism,
              });
              return { parallelism, seq: event.seq };
            });
            // Lane gates (ADR 0005, slice 33): once the walking skeleton is integrated a person chooses autonomous
            // or gated; gated opens a gate after every batch; a failed lane halts new starts until a person retries,
            // skips, or aborts. The choices replay from their cached answers, so a resumed run takes the same path.
            let laneMode: "autonomous" | "gated" | null = null;
            let gatedThrough = 0;
            let halts = 0;
            // Request changes at the skeleton or batch gate (slice 37): the lanes just integrated run again, alone,
            // with the person's feedback; the skeleton gate then opens again under its next number.
            let skeletonRound = 1;
            let laneRevisions = 0;
            let revising: string[] = [];
            const laneFeedback = new Map<string, string>();
            const sendBack = async (gateId: string, wave: number, feedback: string) =>
              step.run(`lanes:revise@${gateId}`, async () => {
                const records = await execution.lanes(runId);
                const back = records
                  .filter((record) => (record.status === "MERGED" || record.status === "COMPLETE") && (record.wave ?? 0) === wave)
                  .map((record) => record.laneId);
                for (const id of back) await execution.setLane(runId, id, { status: "READY" });
                // Who asked is on the gate's pause-answered record.
                await execution.appendEvent(runId, "lanes-revised", { gateId, lanes: back, feedback });
                return { lanes: back };
              });
            const gateAt = `${runId}:${laneStageIds[0] ?? stageId}`;
            const abortLanes = async (gateId: string, by: string) =>
              step.run(`lanes:abort@${gateId}`, async () => {
                await execution.setStatus(runId, "FAILED");
                await execution.appendEvent(runId, "lanes-aborted", { gateId, by });
                throw new Error(`The construction lanes were aborted at ${gateId}`);
              });
            for (let round = 0; lanePlan && round < MAX_LANE_ROUNDS; round++) {
              const state = await step.run(`lanes:state#${round}`, async () => laneState(await execution.lanes(runId)));
              if (!state) break;
              if (state.running === 0 && state.failed.length > 0) {
                halts += 1;
                const halt = halts;
                const decision = await awaitPause(pauseSpec("lane-halt", undefined, 0, halt), gateAt, {
                  open: `lanes:open-halt@${halt}`,
                  wait: `lanes:halt@${halt}`,
                  resume: `lanes:resume-halt@${halt}`,
                });
                if (!decision) break;
                if (decision.decision === "abort") {
                  await abortLanes(`lanes:halt@${halt}`, "person");
                  break;
                }
                const failedLanes = state.failed;
                await step.run(`lanes:apply-halt@${halt}`, async () => {
                  const records = await execution.lanes(runId);
                  // Free text (the CLI) retries: skipping drops work, so it must be chosen.
                  if (decision.decision !== "skip") {
                    for (const id of failedLanes) await execution.setLane(runId, id, { status: "READY" });
                    await execution.appendEvent(runId, "lanes-retried", { lanes: failedLanes });
                    return { retried: failedLanes };
                  }
                  const skipped = lanesToSkip(records, failedLanes);
                  for (const id of skipped) await execution.setLane(runId, id, { status: "SKIPPED" });
                  await execution.appendEvent(runId, "lanes-skipped", { lanes: skipped });
                  return { skipped };
                });
                continue;
              }
              // While lanes sent back are waiting to start, no gate opens: the revision runs first.
              if (revising.length === 0 && laneMode === null && state.integrated > 0 && state.running === 0 && state.pending > 0) {
                const skeleton = pauseSpec("lane-skeleton", undefined, 0, skeletonRound);
                const suffix = skeletonRound > 1 ? `@${skeletonRound}` : "";
                const decision = await awaitPause(skeleton, gateAt, {
                  open: `lanes:open-skeleton${suffix}`,
                  wait: `lanes:skeleton${suffix}`,
                  resume: `lanes:resume-skeleton${suffix}`,
                });
                if (!decision) break;
                if (decision.decision === "abort") {
                  await abortLanes(skeleton.gateId, "person");
                  break;
                }
                if (decision.decision === "request-changes" && laneRevisions < MAX_REVISIONS) {
                  const sent = await sendBack(skeleton.gateId, state.lastWave, decision.feedback ?? "");
                  if (!sent) break;
                  for (const id of sent.lanes) laneFeedback.set(id, decision.feedback ?? "");
                  revising = sent.lanes;
                  laneRevisions += 1;
                  skeletonRound += 1;
                  continue;
                }
                // Past the revision cap, a request for changes keeps a gate on every batch.
                laneMode = decision.decision === "autonomous" ? "autonomous" : "gated";
                gatedThrough = state.lastWave;
                continue;
              }
              if (revising.length === 0 && laneMode === "gated" && state.running === 0 && state.pending > 0 && state.lastWave > gatedThrough) {
                const wave = state.lastWave;
                const decision = await awaitPause(pauseSpec("lane-batch", undefined, 0, wave), gateAt, {
                  open: `lanes:open-batch@${wave}`,
                  wait: `lanes:batch@${wave}`,
                  resume: `lanes:resume-batch@${wave}`,
                });
                if (!decision) break;
                if (decision.decision === "abort") {
                  await abortLanes(`lanes:batch@${wave}`, "person");
                  break;
                }
                if (decision.decision === "request-changes" && laneRevisions < MAX_REVISIONS) {
                  const sent = await sendBack(`lanes:batch@${wave}`, wave, decision.feedback ?? "");
                  if (!sent) break;
                  for (const id of sent.lanes) laneFeedback.set(id, decision.feedback ?? "");
                  revising = sent.lanes;
                  laneRevisions += 1;
                  // The revised lanes form the next wave, so its batch gate opens once they settle.
                  continue;
                }
                gatedThrough = wave;
                continue;
              }
              const batch = laneMode !== "autonomous";
              const only = revising;
              const started = await step.run(`lanes:start#${round}`, async () => {
                const records = await execution.lanes(runId);
                const next = scheduleLanes(records, lanePlan.parallelism, { batch, only });
                for (const id of next.unblock) await execution.setLane(runId, id, { status: "READY" });
                if (next.start.length === 0) return { started: [] as string[], done: next.done };
                const wave = Math.max(0, ...records.map((record) => record.wave ?? 0)) + 1;
                // Each wave branches from the intent branch as integrated so far (the base before the first).
                // In each repository (slice 42): its integrated intent branch, or its base before the first wave.
                const fromOf = new Map<string, string>();
                for (const repo of repos) {
                  const auth = (await accessOf(repo)).auth;
                  fromOf.set(repo.repository, (await remoteHasBranch(repo.url, repo.name, auth)) ? repo.name : repo.base);
                }
                const from = branch ? (fromOf.get(repos[0]?.repository ?? "") ?? null) : null;
                const { restart: _restart, autoStarted: _autoStarted, tracker: _tracker, draftId: _draftId, ...carried } = input;
                for (const laneId of next.start) {
                  const unit = unitsForLanes.find((item) => item.id === laneId);
                  const name = branch ? laneBranch(branch.name, wave, laneId) : null;
                  const attempt =
                    (await execution.events(runId)).filter((event) => event.type === "lane-started" && (event.payload as { laneId?: unknown } | null)?.laneId === laneId).length + 1;
                  const child = await lanes.start({
                    ...carried,
                    lane: {
                      parentRunId: runId,
                      laneId,
                      title: unit?.title ?? laneId,
                      wave,
                      attempt,
                      feedback: laneFeedback.get(laneId) ?? null,
                      branch:
                        branch && name && from
                          ? {
                              repository: branch.repository,
                              url: branch.url,
                              base: from,
                              name,
                              host: branch.host ?? "local",
                              directories: dirsOf(branch),
                              extras: repos.slice(1).map((repo) => ({
                                repository: repo.repository,
                                url: repo.url,
                                base: fromOf.get(repo.repository) ?? repo.base,
                                name,
                                host: repo.host ?? "local",
                                directories: dirsOf(repo),
                              })),
                            }
                          : null,
                      stages: laneStages,
                      pinned: pinned as Record<string, unknown>,
                      ceremony: ceremony as Record<string, unknown>,
                      ruleRefs: plan.ruleRefs,
                    },
                  });
                  await execution.setLane(runId, laneId, { status: "RUNNING", runId: child.runId, branch: name, wave });
                  await execution.appendEvent(runId, "lane-started", { laneId, wave, attempt, runId: child.runId, branch: name });
                }
                return { started: next.start, done: false };
              });
              if (!started || started.done) break;
              if (revising.length > 0 && started.started.some((id) => revising.includes(id))) {
                for (const id of started.started) laneFeedback.delete(id);
                revising = [];
              }
              const waited = await step.poll(
                `lanes:wait#${round}`,
                async () => {
                  const finished: { laneId: string; status: string; output: unknown; error: string | null }[] = [];
                  for (const record of await execution.lanes(runId)) {
                    if (record.status !== "RUNNING" || !record.runId) continue;
                    const run = await lanes.status(record.runId);
                    if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
                      finished.push({ laneId: record.laneId, status: run.status, output: run.output, error: run.error });
                    }
                  }
                  return finished.length > 0 ? { finished } : false;
                },
                { interval: "30s" },
              );
              const finished = waited && !waited.timedOut ? waited.data?.finished : undefined;
              if (!finished) break;
              const settled = await step.run(`lanes:settle#${round}`, async () => {
                const notes: unknown[] = [];
                // Lanes integrate one at a time, in the order they finished (ADR 0005).
                for (const item of finished) {
                  const output = item.output as { failed?: string; notes?: unknown[] } | null;
                  const reason = item.status !== "completed" ? (item.error ?? `The lane run was ${item.status}`) : (output?.failed ?? null);
                  const record = (await execution.lanes(runId)).find((candidate) => candidate.laneId === item.laneId);
                  if (reason) {
                    await execution.setLane(runId, item.laneId, { status: "FAILED" });
                    await execution.appendEvent(runId, "lane-failed", { laneId: item.laneId, reason: reason.slice(0, 2000) });
                    continue;
                  }
                  if (branch && record?.branch) {
                    try {
                      // Each repository's lane branch merges into its intent branch (slice 42), one repository at a time.
                      for (const repo of repos) {
                        await integrateBranch({
                          remote: repo.url,
                          base: repo.base,
                          into: repo.name,
                          from: record.branch,
                          dir: path.join(tmpdir(), "caidlc-integrate", `${runId}-${item.laneId}-${repo.repository}`),
                          message: `Integrate unit ${item.laneId}\n\nAIDLC-Execution: ${runId}\nAIDLC-Lane: ${item.laneId}`,
                          auth: (await accessOf(repo)).auth,
                        });
                      }
                    } catch (error) {
                      const message = error instanceof Error ? error.message : String(error);
                      await execution.setLane(runId, item.laneId, { status: "FAILED" });
                      await execution.appendEvent(runId, "lane-failed", { laneId: item.laneId, reason: `Integration failed: ${message}`.slice(0, 2000) });
                      continue;
                    }
                  }
                  await execution.setLane(runId, item.laneId, { status: "MERGED" });
                  await execution.appendEvent(runId, "lane-integrated", { laneId: item.laneId, branch: record?.branch ?? null, into: branch?.name ?? null });
                  notes.push(...(output?.notes ?? []));
                }
                return { notes };
              });
              if (!settled) break;
              for (const note of settled.notes) noted.push(note as (typeof noted)[number]);
            }
            await step.run("lanes:finish", async () => {
              const records = await execution.lanes(runId);
              const failed = records.filter((record) => record.status === "FAILED").map((record) => record.laneId);
              const ok = failed.length === 0 && records.every((record) => laneSettled(record.status));
              for (const id of laneStageIds) {
                await execution.putStage({ executionId: runId, stageInstanceId: `${runId}:${id}`, stageId: id, status: ok ? "SUCCEEDED" : "FAILED", attempt: 1 });
              }
              if (!ok) {
                // Only a run that ran out of scheduling rounds gets here: a failure otherwise halts and asks.
                await execution.setStatus(runId, "FAILED");
                await execution.appendEvent(runId, "lanes-failed", { failed });
                throw new Error(`Construction lanes failed: ${failed.join(", ") || "lanes did not finish"}`);
              }
              const event = await execution.appendEvent(runId, "lanes-completed", { lanes: records.length, stageIds: laneStageIds });
              return { seq: event.seq };
            });
            continue;
          }
        }
        const laterStages = plan.stages.slice(plan.stages.findIndex((item) => item.stageId === stageId) + 1).map((item) => item.stageId);
        let feedback: string | null = null;
        let skipTo: string | null = null;
        let finalAttempt = attemptBase + 1;
        let skippedAfterFailure = false;
        // Revision 0 is the stage's first run. A change request runs it again, up to MAX_REVISIONS times.
        const revise = async (next: number, reason: string, gate: "summary-confirmation" | "stage-approval" | "review" | "phase-boundary" | "retry") => {
          await step.run(`revise:${stageId}~r${next}`, async () => {
            await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "REVISING", attempt: attemptBase + next + 1 });
            const event = await execution.appendEvent(runId, "stage-revision-requested", {
              stageInstanceId,
              stageId,
              revision: next,
              of: MAX_REVISIONS,
              gate,
              feedback: reason,
            });
            return { seq: event.seq };
          });
        };
        for (let revision = 0; revision <= MAX_REVISIONS; revision++) {
          const id = (name: string) => (revision === 0 ? `${name}:${stageId}` : `${name}:${stageId}~r${revision}`);
          try {
          await guard(id("start"), async () => {
            if (revision === 0 && phaseChange?.from) {
              await execution.appendEvent(runId, "phase-completed", { phase: phaseChange.from });
            }
            if (revision === 0 && phaseChange?.to) {
              await execution.appendEvent(runId, "phase-started", { phase: phaseChange.to });
            }
            await execution.putStage({
              executionId: runId,
              stageInstanceId,
              stageId,
              status: "RUNNING",
              attempt: attemptBase + revision + 1,
            });
            const event = await execution.appendEvent(runId, "stage-started", {
              stageInstanceId,
              stageId,
              attempt: attemptBase + revision + 1,
            });
            return { seq: event.seq };
          });

          const selected = await guard(id("select-cli"), async () => {
            try {
              const current = await execution.get(runId);
              const chosen = current?.settings;
              if (!chosen) {
                throw new Error("Execution has no settings snapshot");
              }
              assertHonoredSettings(chosen);
              const harness = stageHarness(chosen.cli);
              return { cli: chosen.cli, command: harness.command, model: chosen.model };
            } catch (error) {
              await failClosed(stageInstanceId, stageId, error);
              throw error;
            }
          });
          // Read inside steps only: while a run is parked, pg-workflows replays this function and a step
          // after the pause returns undefined, so code outside a step must not read step results.
          const runnableCli = () => cliIdSchema.exclude(["kiro"]).parse(selected.cli);

          const provisioned = await guard(id("provision"), async () => {
            // The sandbox may reach only the model API of the CLI it runs.
            return stage.sandbox.provision(runResources, {
              ...stage.policy,
              allowedDomains: [...cliEgress[runnableCli()]],
            });
          });

          await guard(id("checkout"), async () => {
            if (!branch) return null;
            try {
              const workspace = await stage.sandbox.hostWorkspace(provisioned.id);
              return await checkoutAll(workspace, restarted?.seed ?? null);
            } catch (error) {
              await failStage(stageInstanceId, stageId, provisioned.id, error);
              throw error;
            }
          });

          await guard(id("place-stage"), async () => {
            try {
              const body = await catalog.getBlock({
                owner: planned.blockOwner,
                type: "stage",
                id: stageId,
                version: planned.blockVersion,
              });
              if (body === undefined) {
                throw new Error(`Stage block ${stageId} version ${planned.blockVersion} is not in the catalog`);
              }
              await stage.sandbox.writeFile(provisioned.id, "stage.md", body);
              await placeAttachments(provisioned.id);
              // Agents and rules resolve to the latest heads the workflow's owner sees: a default workflow
              // prefers forks (ADR 0004). The versions used are returned so the run records what the prompt held.
              const heads = await catalog.resolveBlocks(workflowPinSchema.parse(pinned).owner);
              const load = async (type: "agent" | "rule", id: string) => {
                const found = heads.find((head) => head.type === type && head.id === id);
                if (found === undefined) return undefined;
                const version = found.version;
                const text = await catalog.getBlock({ owner: found.owner, type, id, version });
                return text === undefined ? undefined : { id, version, body: text };
              };
              const header = stageHeader(body);
              const lead = header.leadAgent ? await load("agent", header.leadAgent) : undefined;
              const support: { id: string; version: number; body: string }[] = [];
              // The scope's collaborators flag decides whether support agents join; off means lead agent only.
              for (const id of ceremony.collaborators ? header.supportAgents : []) {
                const agent = await load("agent", id);
                if (agent) support.push(agent);
              }
              const rules: { id: string; version: number; body: string; layer: string }[] = [];
              for (const ref of stageRuleRefs(plan.ruleRefs ?? [], header.phase)) {
                const rule = await load("rule", ref.ruleId);
                if (rule) rules.push({ ...rule, layer: ref.layer });
              }
              const prompt = assembleStagePrompt({
                stageId,
                questions: resumableClis.includes(runnableCli()),
                scopeId: input.scopeId,
                intentText: input.text,
                stageBody: body,
                leadAgent: lead ?? null,
                supportAgents: support,
                rules,
                repository: branch
                  ? {
                      name: branch.repository,
                      branch: branch.name,
                      directories: dirsOf(branch),
                      others: repos.slice(1).map((repo) => ({ name: repo.repository, directories: dirsOf(repo) })),
                    }
                  : null,
                gates: {
                  planApproval: ceremony.planApproval
                    ? { answer: (await execution.gates(runId)).find((gate) => gate.gateId === "plan-approval")?.answer ?? null }
                    : "off",
                  summaryConfirmation: ceremony.summaryConfirmation,
                  stageApproval: ceremony.stageApproval,
                },
                // A lane sent back at the skeleton or batch gate (slice 37) revises its integrated work like a stage revision.
                revision: feedback
                  ? { number: revision, of: MAX_REVISIONS, feedback }
                  : lane?.feedback
                    ? { number: Math.max(1, lane.attempt - 1), of: MAX_REVISIONS, feedback: lane.feedback }
                    : null,
                planNotes,
                courseCorrection: input.restart ? { fromStage: input.restart.fromStage, guidance: input.restart.guidance } : null,
                environments: spaces.environments ? await spaces.environments(input.spaceId) : [],
                settings: {
                  depth: input.depth ?? null,
                  testStrategy: input.testStrategy ?? input.depth ?? null,
                  attachments: input.attachments ?? [],
                },
                answered: [
                  ...(restarted?.answers ?? []),
                  ...(await execution.questions(runId))
                    .filter((question) => question.answer !== null && question.stageInstanceId !== stageInstanceId)
                    .map((question) => ({
                      stageId: question.stageInstanceId.slice(runId.length + 1),
                      text: question.text,
                      answer: question.answer ?? "",
                    })),
                ],
              });
              await stage.sandbox.writeFile(provisioned.id, PROMPT_FILE, prompt);
              return {
                bytes: Buffer.byteLength(body),
                promptBytes: Buffer.byteLength(prompt),
                blocks: [
                  ...(lead ? [{ type: "agent", id: lead.id, version: lead.version }] : []),
                  ...support.map((agent) => ({ type: "agent", id: agent.id, version: agent.version })),
                  ...rules.map((rule) => ({ type: "rule", id: rule.id, version: rule.version })),
                ],
              };
            } catch (error) {
              await failStage(stageInstanceId, stageId, provisioned.id, error);
              throw error;
            }
          });

          await guard(id("record-tool-call"), async () => {
            const payload = toolCallPayloadSchema.parse({
              name: SHELL_TOOL,
              sandboxId: provisioned.id,
              command: selected.command,
            });
            const event = await session.emitEvent(input.sessionId, "tool_call", payload);
            return { seq: event.seq };
          });

          // Read only inside step bodies: while a run replays parked, step results after the pause are undefined.
          const questionsOn = () => resumableClis.includes(runnableCli());
          // Runs the stage CLI in one sandbox, or resumes its conversation there. When the agent asked the
          // person questions, its conversation files are saved so a fresh sandbox can resume it.
          const runCli = async (sandboxId: string, resume?: string) => {
            let mcp: StageMcp | undefined;
            try {
              const cli = runnableCli();
              const provider = cliProvider[cli];
              // Personal (the member who started the run), then space, then platform.
              const modelToken = await stage.modelToken(provider, { spaceId: input.spaceId, personId: input.startedBy ?? null });
              if (!modelToken) {
                throw new Error(`No ${provider} model credential is configured for the ${cli} CLI`);
              }
              mcp = await stage.openMcp({
                intentId: input.sessionId,
                executionId: runId,
                stageInstanceId,
                stageId,
                spaceId: input.spaceId,
                learnings: ceremony.learnings && !ceremony.initialization.includes(stageId),
                ...(questionsOn() ? { questionRevision: revision } : {}),
              });
              for (const file of stageCliFiles(cli, mcp.url)) {
                await stage.sandbox.writeFile(sandboxId, file.path, file.body);
              }
              const prepared = stageEnv(
                cli,
                {
                  modelToken,
                  model: selected.model,
                  mcpUrl: mcp.url,
                  mcpToken: mcp.token,
                },
                resume,
              );
              // Each JSON event is recorded as it arrives, in order. A failed write does not stop the stage.
              let written: Promise<unknown> = Promise.resolve();
              const stdout = await stage.sandbox.execute(sandboxId, prepared.command, prepared.env, (line) => {
                written = written
                  .then(() => execution.appendOutput({ executionId: runId, stageInstanceId, body: line }))
                  .catch(() => undefined);
              });
              await written;
              const result = parseStageStream(cli, stdout);
              if (result.error) {
                throw new Error(result.error);
              }
              if (result.summary.trim().length === 0) {
                throw new Error(`The ${cli} CLI returned no stage summary`);
              }
              const open = questionsOn()
                ? (await execution.questions(runId)).filter(
                    (question) =>
                      question.stageInstanceId === stageInstanceId && question.revision === revision && question.answer === null,
                  )
                : [];
              let round: number | null = null;
              if (open.length > 0) {
                if (!result.sessionId) {
                  throw new Error(`The ${cli} CLI asked questions but reported no conversation to resume`);
                }
                const files = await conversationFiles(await stage.sandbox.hostWorkspace(sandboxId));
                await execution.saveCliSession({ executionId: runId, stageInstanceId, cliSessionId: result.sessionId, files });
                round = open[0]?.round ?? 1;
              }
              return { output: result.summary, usage: result.usage, round };
            } catch (error) {
              await failStage(stageInstanceId, stageId, sandboxId, error);
              throw error;
            } finally {
              if (mcp) {
                try {
                  await mcp.close();
                } catch (error) {
                  await failStage(stageInstanceId, stageId, sandboxId, error);
                  throw error;
                }
              }
            }
          };

          const executed = await guard(id("execute"), async () => runCli(provisioned.id));
          let output = (executed as typeof executed | undefined)?.output ?? "";
          let sandboxId = (provisioned as typeof provisioned | undefined)?.id ?? "";

          const touched: string[] = [];
          const firstCommit = await guard(id("commit"), async () => {
            if (!branch) return null;
            try {
              const saved = await commitStage(stageInstanceId, stageId, provisioned.id, "succeeded", output);
              return saved
                ? { commit: saved.commit, files: saved.changes.length, paths: saved.changes.filter((change) => change.status !== "D").map((change) => change.path) }
                : null;
            } catch (error) {
              await failStage(stageInstanceId, stageId, provisioned.id, error);
              throw error;
            }
          });

          touched.push(...((firstCommit as { paths?: string[] } | null | undefined)?.paths ?? []));

          await guard(id("record-usage"), async () => {
            const event = await execution.appendEvent(runId, "stage-usage", {
              stageInstanceId,
              stageId,
              cli: runnableCli(),
              model: selected.model,
              usage: executed.usage,
            });
            return { seq: event.seq };
          });

          // The stage asked the person questions: release the sandbox, wait for the answers, and resume
          // the same conversation in a fresh sandbox. A stage may ask up to MAX_QUESTION_ROUNDS rounds.
          let openRound = (executed as typeof executed | undefined)?.round ?? null;
          for (let asked = 1; openRound !== null && asked <= MAX_QUESTION_ROUNDS; asked++) {
            const roundOf = openRound;
            const q = (name: string) => id(`${name}@q${roundOf}`);
            const released = sandboxId;
            await guard(q("release"), async () => {
              await stage.sandbox.destroy(released);
              return { destroyed: released };
            });
            const reply = await awaitPause(pauseSpec("question", stageId, revision, roundOf), stageInstanceId, {
              open: q("open-question"),
              wait: q("question"),
              resume: q("resume-question"),
            });
            const resumedBox = await guard(q("provision"), async () =>
              stage.sandbox.provision(runResources, { ...stage.policy, allowedDomains: [...cliEgress[runnableCli()]] }),
            );
            await guard(q("checkout"), async () => {
              if (!branch) return null;
              try {
                const workspace = await stage.sandbox.hostWorkspace(resumedBox.id);
                return await checkoutAll(workspace);
              } catch (error) {
                await failStage(stageInstanceId, stageId, resumedBox.id, error);
                throw error;
              }
            });
            const restored = await guard(q("restore"), async () => {
              try {
                const answer: QuestionAnswer = reply?.questions ?? { mode: "chat", answers: [], message: "" };
                const asked = (await execution.questions(runId)).filter(
                  (question) => question.stageInstanceId === stageInstanceId && question.revision === revision && question.round === roundOf,
                );
                const answers =
                  answer.mode === "chat"
                    ? asked.map((question) => ({ questionId: question.questionId, answer: `(chat) ${answer.message ?? ""}`.trim() }))
                    : asked.map((question) => ({
                        questionId: question.questionId,
                        answer: answer.answers.find((item) => item.questionId === question.questionId)?.answer || "(recommended)",
                      }));
                await execution.answerQuestions({ executionId: runId, stageInstanceId, revision, round: roundOf, answers });
                const saved = await execution.cliSession(runId, stageInstanceId);
                if (!saved) throw new Error(`No saved conversation for ${stageId}`);
                for (const file of saved.files) {
                  await stage.sandbox.writeFile(resumedBox.id, file.path, file.body);
                }
                await stage.sandbox.writeFile(resumedBox.id, PROMPT_FILE, answersPrompt(asked, answer, roundOf));
                await placeAttachments(resumedBox.id);
                await execution.appendEvent(runId, "questions-answered", {
                  stageInstanceId,
                  stageId,
                  round: roundOf,
                  mode: answer.mode,
                  text: questionAnswerText(answer),
                });
                return { cliSessionId: saved.cliSessionId, files: saved.files.length };
              } catch (error) {
                await failStage(stageInstanceId, stageId, resumedBox.id, error);
                throw error;
              }
            });
            const resumed = await guard(q("execute"), async () => runCli(resumedBox.id, restored.cliSessionId));
            const roundCommit = await guard(q("commit"), async () => {
              if (!branch) return null;
              try {
                const saved = await commitStage(stageInstanceId, stageId, resumedBox.id, "succeeded", resumed.output);
                return saved
                ? { commit: saved.commit, files: saved.changes.length, paths: saved.changes.filter((change) => change.status !== "D").map((change) => change.path) }
                : null;
              } catch (error) {
                await failStage(stageInstanceId, stageId, resumedBox.id, error);
                throw error;
              }
            });
            await guard(q("record-usage"), async () => {
              const event = await execution.appendEvent(runId, "stage-usage", {
                stageInstanceId,
                stageId: `${stageId}-answers-${roundOf}`,
                cli: runnableCli(),
                model: selected.model,
                usage: resumed.usage,
              });
              return { seq: event.seq };
            });
            touched.push(...((roundCommit as { paths?: string[] } | null | undefined)?.paths ?? []));
            output = (resumed as typeof resumed | undefined)?.output ?? output;
            sandboxId = (resumedBox as typeof resumedBox | undefined)?.id ?? sandboxId;
            openRound = (resumed as typeof resumed | undefined)?.round ?? null;
          }

          await guard(id("record-tool-result"), async () => {
            const payload = toolResultPayloadSchema.parse({
              name: SHELL_TOOL,
              sandboxId,
              output,
            });
            const event = await session.emitEvent(input.sessionId, "tool_result", payload);
            return { seq: event.seq };
          });

          const note = await guard(id("note-delivery"), async () => {
            try {
              return snapshotStageDelivery(stageId, output);
            } catch (error) {
              await failStage(stageInstanceId, stageId, sandboxId, error);
              throw error;
            }
          });
          const at = notedAt.get(stageId);
          if (at === undefined) {
            notedAt.set(stageId, noted.length);
            noted.push(note);
          } else {
            noted[at] = note;
          }

          const last = sandboxId;
          const changed = [...new Set(touched)];
          // Write-mode sensors (linter, type-check) check the files the stage changed, in its sandbox.
          await guard(id("sense-writes"), async () => {
            try {
              const pin = workflowPinSchema.parse(pinned);
              const heads = await catalog.resolveBlocks(pin.owner);
              const scopeHead = heads.find((block) => block.type === "scope" && block.id === input.scopeId);
              const scopeBody = scopeHead
                ? await catalog.getBlock({ owner: scopeHead.owner, type: "scope", id: scopeHead.id, version: scopeHead.version })
                : undefined;
              if (!scopeBody || !scopeRunsSensors(scopeBody) || changed.length === 0) return { fired: [] };
              const stageBody = await catalog.getBlock({
                owner: planned.blockOwner,
                type: "stage",
                id: stageId,
                version: planned.blockVersion,
              });
              if (stageBody === undefined) return { fired: [] };
              const sensorIds = stageSensorIds(stageBody);
              const sensorBodies: Record<string, string> = {};
              const severities: Record<string, "advisory" | "blocking"> = {};
              for (const sensorId of sensorIds) {
                const head = heads.find((block) => block.type === "sensor" && block.id === sensorId);
                if (!head) continue;
                const body = await catalog.getBlock({ owner: head.owner, type: "sensor", id: head.id, version: head.version });
                if (body === undefined) continue;
                sensorBodies[sensorId] = body;
                severities[sensorId] = /^default_severity:\s*blocking\s*$/m.test(body) ? "blocking" : "advisory";
              }
              const fired = [];
              for (const sensor of writeSensorsFor({ sensorIds, sensorBodies, severities, touched: changed })) {
                let result;
                try {
                  result = readWriteSensor(sensor, await stage.sandbox.execute(last, writeSensorCommand(sensor), {}));
                } catch (error) {
                  result = { verdict: "could_not_run" as const, detail: `The check did not finish: ${error instanceof Error ? error.message : String(error)}`.slice(0, 2000) };
                }
                await execution.recordSensor({
                  executionId: runId,
                  stageInstanceId,
                  sensorId: sensor.sensorId,
                  verdict: result.verdict,
                  severity: sensor.severity,
                  detail: result.detail,
                });
                await execution.appendEvent(runId, "sensor-verdict", {
                  stageInstanceId,
                  sensorId: sensor.sensorId,
                  verdict: result.verdict,
                  severity: sensor.severity,
                  fire: "write",
                  files: sensor.files.length,
                });
                fired.push({ sensorId: sensor.sensorId, verdict: result.verdict, files: sensor.files.length });
              }
              const blocking = fired.find((item) => item.verdict === "failed" && severities[item.sensorId] === "blocking");
              if (blocking) throw new Error(`Sensor ${blocking.sensorId} failed`);
              return { fired };
            } catch (error) {
              await failStage(stageInstanceId, stageId, last, error);
              throw error;
            }
          });
          await guard(id("destroy"), async () => {
            await stage.sandbox.destroy(last);
            return { destroyed: last };
          });

          if (ceremony.summaryConfirmation) {
            const summary = await awaitPause(pauseSpec("summary-confirmation", stageId, revision), stageInstanceId, {
              open: id("open-summary"),
              wait: id("summary"),
              resume: id("resume-summary"),
            });
            if (summary?.decision === "request-changes" && revision < MAX_REVISIONS) {
              feedback = summary.feedback ?? "";
              await revise(revision + 1, feedback, "summary-confirmation");
              continue;
            }
          }

          await guard(id("record-artifact"), async () => {
            await execution.putStage({
              executionId: runId,
              stageInstanceId,
              stageId,
              status: ceremony.stageApproval ? "AWAITING_APPROVAL" : "SUCCEEDED",
              attempt: attemptBase + revision + 1,
            });
            const chunk = await execution.appendOutput({
              executionId: runId,
              stageInstanceId,
              body: output,
            });
            const written = await artifacts.write({
              sessionId: input.sessionId,
              // A lane's artifacts are its unit's, side by side with the other lanes' (ADR 0005).
              stage: lane ? `${stageId}--${lane.laneId}` : stageId,
              body: artifactWriteSchema.shape.body.parse(output),
              executionId: runId,
              stageInstanceId,
            });
            let projection;
            try {
              projection = await graph.project(written);
            } catch (error) {
              await failClosed(stageInstanceId, stageId, error);
              throw error;
            }
            const payload = artifactEventPayloadSchema.parse({
              artifactId: written.id,
              stage: written.stage,
              version: written.version,
            });
            const event = await session.emitEvent(input.sessionId, "artifact", payload);
            await execution.appendEvent(runId, "stage-finished", {
              stageInstanceId,
              outputSeq: chunk.seq,
            });
            return {
              id: written.id,
              version: written.version,
              seq: event.seq,
              sections: projection.sections,
              items: projection.items,
              edges: projection.edges,
            };
          });

          if (stageId === "reverse-engineering") {
            await guard(revision === 0 ? "publish-codekb" : `publish-codekb~r${revision}`, async () => {
              try {
                const published = await codekb.publish({
                  spaceId: input.spaceId,
                  intentId: input.sessionId,
                  executionId: runId,
                  stageInstanceId,
                });
                if (published.length > 0) {
                  await execution.appendEvent(runId, "codekb-published", {
                    spaceId: input.spaceId,
                    stageInstanceId,
                    repos: published,
                  });
                }
                return { repos: published };
              } catch (error) {
                await failClosed(stageInstanceId, stageId, error);
                throw error;
              }
            });
          }

          await guard(id("sense"), async () => {
            try {
              const pin = workflowPinSchema.parse(pinned);
              const heads = await catalog.resolveBlocks(pin.owner);
              const scopeHead = heads.find((block) => block.type === "scope" && block.id === input.scopeId);
              if (!scopeHead) {
                throw new Error(`Scope ${input.scopeId} is not in the catalog`);
              }
              const scopeBody = await catalog.getBlock({
                owner: scopeHead.owner,
                type: "scope",
                id: scopeHead.id,
                version: scopeHead.version,
              });
              if (scopeBody === undefined) {
                throw new Error(`Scope ${input.scopeId} is not in the catalog`);
              }
              if (!scopeRunsSensors(scopeBody)) {
                return { enabled: false, verdicts: [] };
              }
              const stageBody = await catalog.getBlock({
                owner: planned.blockOwner,
                type: "stage",
                id: stageId,
                version: planned.blockVersion,
              });
              if (stageBody === undefined) {
                throw new Error(`Stage block ${stageId} version ${planned.blockVersion} is not in the catalog`);
              }
              const sensorBodies: Record<string, string> = {};
              for (const sensorId of stageSensorIds(stageBody)) {
                const head = heads.find((block) => block.type === "sensor" && block.id === sensorId);
                if (!head) {
                  throw new Error(`Sensor ${sensorId} is not in the catalog`);
                }
                const body = await catalog.getBlock({
                  owner: head.owner,
                  type: "sensor",
                  id: head.id,
                  version: head.version,
                });
                if (body === undefined) {
                  throw new Error(`Sensor ${sensorId} is not in the catalog`);
                }
                sensorBodies[sensorId] = body;
              }
              const stored = await artifacts.listCurrent(input.sessionId);
              const templates = await memory.templates(input.spaceId);
              const report = runStageSensors({
                scopeBody,
                stageBody,
                sensorBodies,
                artifactBody: output,
                presentArtifacts: stored.flatMap((artifact) =>
                  artifact.artifactType ? [artifact.artifactType] : [],
                ),
                templateBody: templateBodyFor(templates, stageProduces(stageBody)),
              });
              const verdicts = [];
              for (const verdict of report.verdicts) {
                await execution.recordSensor({
                  executionId: runId,
                  stageInstanceId,
                  sensorId: verdict.sensorId,
                  verdict: verdict.verdict,
                  severity: verdict.severity,
                  detail: verdict.detail,
                });
                await execution.appendEvent(runId, "sensor-verdict", {
                  stageInstanceId,
                  sensorId: verdict.sensorId,
                  verdict: verdict.verdict,
                  severity: verdict.severity,
                });
                verdicts.push({
                  sensorId: verdict.sensorId,
                  verdict: verdict.verdict,
                  severity: verdict.severity,
                });
              }
              const blocking = report.verdicts.find(
                (verdict) => verdict.verdict === "failed" && verdict.severity === "blocking",
              );
              if (blocking) {
                throw new Error(`Sensor ${blocking.sensorId} failed`);
              }
              return { enabled: true, verdicts };
            } catch (error) {
              await failClosed(stageInstanceId, stageId, error);
              throw error;
            }
          });

          // The stage's declared reviewer reads its artifact with fresh eyes. Advisory informs the gate;
          // adversarial sends a NOT-READY back to the author with the findings, as a revision.
          const reviewed = await guard(id("review"), async () => {
            const stageBody = await catalog.getBlock({
              owner: planned.blockOwner,
              type: "stage",
              id: stageId,
              version: planned.blockVersion,
            });
            const declared = stageBody === undefined ? null : stageReview(stageBody);
            const reviewClass = effectiveReviewClass(declared, ceremony.reviewCap ?? "none");
            if (!declared || reviewClass === "none") return { ran: false as const };
            const [artifact] = await artifacts.listCurrent(input.sessionId, declared.reviewArtifact);
            if (!artifact) {
              await execution.appendEvent(runId, "review-skipped", {
                stageInstanceId,
                stageId,
                reviewer: declared.reviewer,
                reason: `The stage wrote no ${declared.reviewArtifact} artifact to review`,
              });
              return { ran: false as const };
            }
            const earlier = (await execution.reviews(runId)).filter((item) => item.stageInstanceId === stageInstanceId);
            const iteration = earlier.length + 1;
            const last = earlier.at(-1);
            const priorFindings = (last?.findings ?? []).map((finding, index) => ({
              id: `R-${String(index + 1).padStart(2, "0")}`,
              severity: finding.severity,
              finding: `${finding.location}: ${finding.finding}`,
            }));
            const heads = await catalog.resolveBlocks(workflowPinSchema.parse(pinned).owner);
            const load = async (type: "agent" | "knowledge", blockId: string) => {
              const found = heads.find((head) => head.type === type && head.id === blockId);
              if (found === undefined) return undefined;
              return catalog.getBlock({ owner: found.owner, type, id: blockId, version: found.version });
            };
            const reviewerBody = await load("agent", declared.reviewer);
            if (reviewerBody === undefined) {
              await execution.appendEvent(runId, "review-skipped", {
                stageInstanceId,
                stageId,
                reviewer: declared.reviewer,
                reason: `Reviewer ${declared.reviewer} is not in the catalog`,
              });
              return { ran: false as const };
            }
            const guide = (await load("knowledge", reviewKnowledgeId(declared.reviewer))) ?? null;
            const prompt = assembleReviewPrompt({
              stageId,
              reviewer: { id: declared.reviewer, body: reviewerBody },
              guide,
              artifactType: declared.reviewArtifact,
              artifactBody: artifact.body,
              iteration,
              reviewClass,
              date: new Date().toISOString().slice(0, 19) + "Z",
              priorFindings,
              intentText: input.text,
              repository: branch ? { name: branch.repository, branch: branch.name } : null,
            });
            await execution.appendEvent(runId, "review-requested", {
              stageInstanceId,
              stageId,
              reviewer: declared.reviewer,
              iteration,
              reviewClass,
              artifactType: declared.reviewArtifact,
              artifactVersion: artifact.version,
            });
            const reply = await runReviewer(stageInstanceId, stageId, prompt);
            await execution.appendEvent(runId, "stage-usage", {
              stageInstanceId: `${stageInstanceId}~review${iteration}`,
              stageId: `${stageId}-review-${iteration}`,
              cli: reply.cli,
              model: reply.model,
              usage: reply.usage,
              review: true,
            });
            let parsed;
            try {
              parsed = parseReview(reply.text);
            } catch (error) {
              // An unreadable review does not fail the stage: the person sees that it did not finish.
              await execution.appendEvent(runId, "review-unreadable", {
                stageInstanceId,
                stageId,
                reviewer: declared.reviewer,
                iteration,
                reason: error instanceof Error ? error.message : "unreadable",
              });
              return { ran: false as const };
            }
            await execution.recordReview({
              executionId: runId,
              stageInstanceId,
              iteration,
              reviewer: declared.reviewer,
              reviewClass,
              artifactType: declared.reviewArtifact,
              artifactVersion: artifact.version,
              verdict: parsed.verdict,
              ruleVerdict: parsed.ruleVerdict,
              findings: parsed.findings,
              prior: parsed.prior,
              summary: parsed.summary,
              body: parsed.body.slice(0, 60_000),
            });
            await execution.appendEvent(runId, "review-completed", {
              stageInstanceId,
              stageId,
              reviewer: declared.reviewer,
              iteration,
              reviewClass,
              verdict: parsed.verdict,
              findings: parsed.findings.length,
            });
            return {
              ran: true as const,
              verdict: parsed.verdict,
              reviewClass,
              iteration,
              maxIterations: declared.maxIterations,
              feedback: reviewFeedback(parsed),
            };
          });
          const review = reviewed as typeof reviewed | undefined;
          if (
            review?.ran &&
            review.reviewClass === "adversarial" &&
            review.verdict === "NOT-READY" &&
            review.iteration < review.maxIterations &&
            revision < MAX_REVISIONS
          ) {
            feedback = review.feedback;
            await revise(revision + 1, feedback, "review");
            continue;
          }

          // A correction the person stated is the only question. Initialization keeps a diary and does not ask.
          const learned = await guard(id("learn"), async () => {
            try {
              if (revision > 0 || !ceremony.learnings || ceremony.initialization.includes(stageId)) {
                return { enabled: ceremony.learnings, pending: false };
              }
              const diary = await memory.getDiary(input.sessionId, stageId);
              if (!diaryHasEntry(diary?.body ?? "")) {
                await execution.appendEvent(runId, "memory-empty", { stageInstanceId, stageId });
              }
              const candidates = await memory.learningCandidates(runId, stageInstanceId);
              if (candidates.length === 0) {
                return { enabled: true, pending: false };
              }
              const gateId = learningGateId(stageId);
              await execution.setStatus(runId, "WAITING");
              await execution.openGate({ executionId: runId, gateId, stageInstanceId });
              await execution.appendEvent(runId, "learning-opened", {
                gateId,
                stageInstanceId,
                questions: candidates.map((candidate) => ({
                  candidateId: candidate.candidateId,
                  heading: candidate.heading,
                  text: candidate.text,
                })),
              });
              return { enabled: true, pending: true };
            } catch (error) {
              await execution.setStatus(runId, "FAILED");
              throw error;
            }
          });

          if ((learned as typeof learned | undefined)?.pending) {
            const answered = await step.waitFor(id("learn-wait"), {
              eventName: learningEventName(stageId),
              schema: learningAnswerSchema,
            });
            await guard(id("keep"), async () => {
              try {
                const selections = learningAnswerSchema.parse(answered).selections;
                const candidates = await memory.learningCandidates(runId, stageInstanceId);
                const org = await memory.get(input.spaceId, "org.md");
                if (!org) {
                  throw new Error("org.md is not in the space");
                }
                const keeps = keepLearnings(candidates, selections, org.body);
                const learnedOn = new Date().toISOString().slice(0, 10);
                const kept = [];
                for (const item of keeps) {
                  if (item.choice === "no") {
                    kept.push({ candidateId: item.candidateId, choice: item.choice });
                    continue;
                  }
                  if ("skipped" in item) {
                    await execution.appendEvent(runId, "learning-skipped", {
                      stageInstanceId,
                      candidateId: item.candidateId,
                      reason: item.skipped,
                    });
                    kept.push({ candidateId: item.candidateId, choice: item.choice, skipped: item.skipped });
                    continue;
                  }
                  const written = await memory.appendPractice({
                    spaceId: input.spaceId,
                    file: item.file,
                    heading: item.heading,
                    text: item.text,
                    intentId: input.sessionId,
                    executionId: runId,
                    stageInstanceId,
                    stageId,
                    learnedOn,
                  });
                  if (written.appended) {
                    await execution.appendEvent(runId, "rule-learned", {
                      stageInstanceId,
                      candidateId: item.candidateId,
                      file: item.file,
                      heading: item.heading,
                    });
                  }
                  kept.push({ candidateId: item.candidateId, choice: item.choice, file: item.file });
                }
                await execution.answerGate(runId, learningGateId(stageId), JSON.stringify({ selections }));
                await execution.setStatus(runId, "RUNNING");
                return { enabled: true, asked: true, kept };
              } catch (error) {
                await execution.setStatus(runId, "FAILED");
                throw error;
              }
            });
          }
          // Human validation (slice 49): a stage whose block says `human_validation: off` needs no person's approval
          // even when its scope asks for stage approval. Pinned block bytes never change, so this replays the same.
          const humanValidation = ceremony.stageApproval
            ? await guard(id("human-validation"), async () => {
                const block = await catalog.getBlock({ owner: planned.blockOwner, type: "stage", id: planned.stageId, version: planned.blockVersion });
                return block === undefined ? true : stageHumanValidation(block);
              })
            : false;
          if (ceremony.stageApproval && humanValidation) {
            const approval = await awaitPause(pauseSpec("stage-approval", stageId, revision), stageInstanceId, {
              open: id("open-approve"),
              wait: id("approve"),
              resume: id("resume-approve"),
            });
            if (approval?.decision === "request-changes" && revision < MAX_REVISIONS) {
              feedback = approval.feedback ?? "";
              await revise(revision + 1, feedback, "stage-approval");
              continue;
            }
            if (approval?.decision === "skip-to" && laterStages.includes(approval.skipTo ?? "")) {
              skipTo = approval.skipTo ?? null;
            }
            if (approval?.decision === "accept-as-is") {
              await guard(id("accept-as-is"), async () => {
                const event = await execution.appendEvent(runId, "stage-accepted-as-is", {
                  stageInstanceId,
                  stageId,
                  revision,
                });
                return { seq: event.seq };
              });
            }
          }
          // Phase-boundary verification: the stage that closes a phase checks the phase before the next one starts.
          const nextStageId = skipTo ?? laterStages[0] ?? null;
          const nextPhase = nextStageId ? (plan.stages.find((item) => item.stageId === nextStageId)?.phaseId ?? null) : null;
          if (!lane && phase && nextPhase !== phase) {
            const check = await guard(id("verify-phase"), async () => {
              const states = await execution.stages(runId);
              const stored = new Set((await artifacts.listCurrent(input.sessionId)).map((artifact) => artifact.stage));
              const sensorRuns = await execution.sensors(runId);
              const reviewRuns = await execution.reviews(runId);
              const events = await execution.events(runId);
              const current = await graph.current(input.sessionId);
              const stages = plan.stages
                .filter((item) => item.phaseId === phase)
                .map((item) => {
                  const instance = `${runId}:${item.stageId}`;
                  const state = states.find((candidate) => candidate.stageInstanceId === instance);
                  const latestSensors = new Map<string, { sensorId: string; verdict: string; severity: string }>();
                  for (const sensor of sensorRuns.filter((candidate) => candidate.stageInstanceId === instance)) {
                    latestSensors.set(sensor.sensorId, sensor);
                  }
                  const latestReview = reviewRuns
                    .filter((candidate) => candidate.stageInstanceId === instance)
                    .sort((left, right) => right.iteration - left.iteration)[0];
                  return {
                    stageId: item.stageId,
                    skipped: !state || state.status === "SKIPPED",
                    hasArtifact: stored.has(item.stageId),
                    sensors: [...latestSensors.values()],
                    review: latestReview?.verdict ?? null,
                    acceptedAsIs: events.some(
                      (event) =>
                        event.type === "stage-accepted-as-is" &&
                        (event.payload as { stageId?: unknown } | null)?.stageId === item.stageId,
                    ),
                  };
                });
              const result = checkPhase({ phase, nextPhase, stages, items: current.items });
              const event = await execution.appendEvent(runId, "phase-verified", {
                ...result,
                stageInstanceId,
                revision,
                report: phaseCheckReport(result),
              });
              return { ...result, seq: event.seq };
            });
            if (check?.verdict === "FAIL") {
              const boundary = await awaitPause(pauseSpec("phase-boundary", phase, revision), stageInstanceId, {
                open: id("open-phase"),
                wait: id("phase"),
                resume: id("resume-phase"),
              });
              if (boundary?.decision === "request-changes" && revision < MAX_REVISIONS) {
                feedback = [phaseCheckFeedback(check), boundary.feedback ?? ""].filter(Boolean).join("\n\n");
                await revise(revision + 1, feedback, "phase-boundary");
                continue;
              }
            }
          }
          finalAttempt = attemptBase + revision + 1;
          break;
          } catch (error) {
            if (!(error instanceof StageFailure)) throw error;
            // The stage failed. Hold it at a gate: retry it as its next attempt, or skip it and carry on.
            const failure = error.message;
            await step.run(id("hold-failure"), async () => {
              await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "FAILED", attempt: attemptBase + revision + 1 });
              const event = await execution.appendEvent(runId, "stage-attempt-failed", {
                stageInstanceId,
                stageId,
                revision,
                message: failure,
              });
              return { seq: event.seq };
            });
            // A lane's failed stage fails the lane; its parent halts and reports it (ADR 0005).
            if (lane) throw new Error(`${stageId} failed in lane ${lane.laneId}: ${failure}`);
            const held = await awaitPause(pauseSpec("stage-failed", stageId, revision), stageInstanceId, {
              open: id("open-failed"),
              wait: id("failed"),
              resume: id("resume-failed"),
            });
            if (held?.decision === "retry" && revision < MAX_REVISIONS) {
              feedback = `The previous attempt failed: ${failure}${held.feedback ? `\n\n${held.feedback}` : ""}`;
              await revise(revision + 1, feedback, "retry");
              continue;
            }
            skippedAfterFailure = true;
            break;
          }
        }
        if (skippedAfterFailure) {
          await step.run(`skip-failed:${stageId}`, async () => {
            await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "SKIPPED", attempt: finalAttempt });
            const event = await execution.appendEvent(runId, "stage-skipped", { stageInstanceId, stageId, reason: "failed" });
            return { seq: event.seq };
          });
          continue;
        }
        await step.run(`complete:${stageId}`, async () => {
          await execution.putStage({ executionId: runId, stageInstanceId, stageId, status: "SUCCEEDED", attempt: finalAttempt });
          const event = await execution.appendEvent(runId, "stage-completed", { stageInstanceId, stageId });
          return { seq: event.seq };
        });
        if (skipTo) skipUntil = skipTo;
      }

      // A lane's work ends with its stages: the parent integrates it, then delivers once for the intent.
      if (lane) return { lane: lane.laneId, notes: noted };

      const lastPhase = currentPhase;
      if (lastPhase) {
        await step.run("complete-phase", async () => {
          const event = await execution.appendEvent(runId, "phase-completed", { phase: lastPhase });
          return { seq: event.seq };
        });
      }

      // A failed delivery holds at a delivery-failed gate (slice 26): retry it, or finish without the pull
      // requests. Runs delivered before slice 26 cached a success here and never reach the gate.
      const deliverAttempt = (attempt: number) =>
        step.run(attempt === 0 ? "deliver" : `deliver~r${attempt}`, async () => {
        try {
          const header = await execution.get(runId);
          const strategy = header?.settings?.prStrategy ?? "intent-pr";
          const units: { id: string; title: string; files: { path: string; body: string }[] }[] = [];
          for (const item of noted) {
            for (const unit of item?.units ?? []) {
              const existing = units.find((candidate) => candidate.id === unit.id);
              if (!existing) {
                units.push({
                  id: unit.id,
                  title: unit.title,
                  files: unit.files.map((file) => ({ path: file.path, body: file.body })),
                });
                continue;
              }
              existing.files.push(...unit.files.map((file) => ({ path: file.path, body: file.body })));
            }
          }
          const environments = noted.flatMap((item) => item.environments);
          const root = path.join(tmpdir(), "caidlc-delivery", attempt === 0 ? runId : `${runId}-r${attempt}`);
          const hosted = await access();
          // A hosted repository gets real pull requests from the pushed branches (slice 24); a local one keeps
          // the local pull-request refs.
          const record =
            branch && hosted.provider
              ? await openHostedDelivery({
                  remote: branch.url,
                  auth: hosted.auth,
                  base: branch.base,
                  branch: branch.name,
                  strategy,
                  units,
                  environments,
                  provider: hosted.provider,
                  title: (input.text.trim().split(/\r?\n/)[0] ?? "AI-DLC intent").slice(0, 200),
                  body: [
                    input.text.trim(),
                    "",
                    "---",
                    `Opened by the AI-DLC engine for run \`${runId}\` (${input.scopeId} scope). Each stage committed to this branch.`,
                  ].join("\n"),
                  scratch: path.join(root, "hosted"),
                })
              : await openRecordedDelivery({
                  work: path.join(root, "work"),
                  remote: path.join(root, "remote"),
                  strategy,
                  units,
                  environments,
                });
          if (branch) {
            const head = await remoteBranchHead(branch.url, branch.name, hosted.auth);
            const files = head
              ? await branchChanges({
                  remote: branch.url,
                  base: branch.base,
                  branch: branch.name,
                  scratch: path.join(root, "branch.git"),
                  auth: hosted.auth,
                })
              : [];
            record.branch = { repository: branch.repository, name: branch.name, base: branch.base, head, files };
            // A local repository's branch that changed files is its pull request, as intent-pr is on a host
            // (slice 26): it gets a PR wait and a Review card, which close when the branch is merged.
            if (!hosted.provider && record.pullRequests.length === 0 && files.length > 0) {
              record.pullRequests.push({ id: "1", unitIds: record.units.map((unit) => unit.id), head: branch.name, host: "local" });
            }
          }
          // The space's further repositories (slice 42): each branch that changed files gets its own pull request,
          // named with its repository so two hosts' numbers never collide.
          for (const repo of repos.slice(1)) {
            const repoAccess = await accessOf(repo);
            const repoHead = await remoteBranchHead(repo.url, repo.name, repoAccess.auth);
            const repoFiles = repoHead
              ? await branchChanges({
                  remote: repo.url,
                  base: repo.base,
                  branch: repo.name,
                  scratch: path.join(root, `branch-${repo.repository}.git`),
                  auth: repoAccess.auth,
                })
              : [];
            record.branches = [...(record.branches ?? []), { repository: repo.repository, name: repo.name, base: repo.base, head: repoHead, files: repoFiles }];
            if (repoFiles.length === 0) continue;
            if (repoAccess.provider) {
              const opened = await openHostedDelivery({
                remote: repo.url,
                auth: repoAccess.auth,
                base: repo.base,
                branch: repo.name,
                strategy: "intent-pr",
                units,
                environments: [],
                provider: repoAccess.provider,
                title: (input.text.trim().split(/\r?\n/)[0] ?? "AI-DLC intent").slice(0, 200),
                body: [input.text.trim(), "", "---", `Opened by the AI-DLC engine for run \`${runId}\` in ${repo.repository} (${input.scopeId} scope).`].join("\n"),
                scratch: path.join(root, `hosted-${repo.repository}`),
              });
              for (const request of opened.pullRequests) {
                record.pullRequests.push({ ...request, id: `${repo.repository}:${request.id}`, repository: repo.repository });
              }
            } else {
              record.pullRequests.push({
                id: `${repo.repository}:1`,
                unitIds: record.units.map((unit) => unit.id),
                head: repo.name,
                host: "local",
                repository: repo.repository,
              });
            }
          }
          await execution.recordDelivery(runId, record);
          await execution.appendEvent(runId, "delivery-recorded", {
            branch: record.branch?.name ?? null,
            pullRequestUrls: record.pullRequests.flatMap((request) => (request.url ? [request.url] : [])),
            units: record.units.length,
            pullRequests: record.pullRequests.length,
            files: record.files.length,
            environments: record.environments.length,
          });
          return {
            units: record.units.length,
            pullRequests: record.pullRequests.length,
            environments: record.environments.length,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "delivery failed";
          await execution.appendEvent(runId, "delivery-failed", { message, attempt });
          return { failed: message };
        }
      });

      let delivered = (await deliverAttempt(0)) as { failed?: string } | undefined;
      for (let attempt = 0; delivered?.failed !== undefined; ) {
        const failedAt = lastStageId ? `${runId}:${lastStageId}` : `${runId}:delivery`;
        const held = await awaitPause(pauseSpec("delivery-failed", undefined, attempt), failedAt, {
          open: attempt === 0 ? "open-delivery-failed" : `open-delivery-failed~r${attempt}`,
          wait: attempt === 0 ? "delivery-failed" : `delivery-failed~r${attempt}`,
          resume: attempt === 0 ? "resume-delivery-failed" : `resume-delivery-failed~r${attempt}`,
        });
        if (held?.decision === "retry" && attempt < MAX_REVISIONS) {
          attempt += 1;
          delivered = (await deliverAttempt(attempt)) as { failed?: string } | undefined;
          continue;
        }
        const skippedAt = attempt;
        await step.run(`skip-delivery~r${skippedAt}`, async () => {
          const event = await execution.appendEvent(runId, "delivery-skipped", { attempt: skippedAt });
          return { seq: event.seq };
        });
        break;
      }

      // A run whose lanes ran (slice 32) already holds their records, with status, branch, and wave: keep them.
      if (!lanesHandled) await step.run("record-lanes", async () => {
        const units: { id: string; dependsOn: string[] }[] = [];
        for (const item of noted) {
          for (const unit of item?.units ?? []) {
            const existing = units.find((candidate) => candidate.id === unit.id);
            if (!existing) {
              units.push({ id: unit.id, dependsOn: [...unit.dependsOn] });
              continue;
            }
            if (unit.dependsOn.length === 0) continue;
            if (existing.dependsOn.length === 0) {
              existing.dependsOn = [...unit.dependsOn];
              continue;
            }
            if (existing.dependsOn.join("\0") !== unit.dependsOn.join("\0")) {
              throw new Error(`Lane ${unit.id} has two dependency lists`);
            }
          }
        }
        const lanes = constructionLanes(units);
        await execution.recordLanes(runId, lanes);
        await execution.appendEvent(runId, "lanes-recorded", {
          lanes: lanes.length,
          ready: lanes.filter((lane) => lane.status === "READY").length,
          blocked: lanes.filter((lane) => lane.status === "BLOCKED").length,
        });
        return { lanes: lanes.length };
      });

      await step.run("record-waits", async () => {
        const trackers: string[] = [];
        for (const item of noted) {
          for (const key of item.trackers) {
            if (!trackers.includes(key)) trackers.push(key);
          }
        }
        const stored = await execution.delivery(runId);
        // The issue an intent was accepted from is its own tracker wait (slice 27).
        if (input.tracker && !trackers.includes(input.tracker.key)) trackers.unshift(input.tracker.key);
        const waits = integrationWaits({ pullRequests: stored.pullRequests, trackers });
        await execution.recordWaits(runId, waits);
        await execution.appendEvent(runId, "waits-recorded", {
          waits: waits.length,
          pullRequests: waits.filter((wait) => wait.kind === "PR").length,
          trackers: waits.filter((wait) => wait.kind === "TRACKER").length,
        });
        return { waits: waits.length };
      });

      // The delivery comment on the intent's tracker issue; its TRACKER wait closes when the comment lands.
      // Runs without a tracker never take this step.
      if (input.tracker && stage.trackerSync) {
        const tracker = input.tracker;
        const sync = stage.trackerSync;
        await step.run("tracker-sync", async () => {
          try {
            await sync({ spaceId: input.spaceId, tracker, runId, delivery: await execution.delivery(runId), merged: false });
            await execution.setWaitStatus?.({ executionId: runId, waitId: `tracker:${tracker.key}`, status: "CLOSED", nextCheckAt: null });
            const event = await execution.appendEvent(runId, "tracker-synced", { key: tracker.key, url: tracker.url });
            return { seq: event.seq };
          } catch (error) {
            const event = await execution.appendEvent(runId, "tracker-sync-failed", {
              key: tracker.key,
              message: error instanceof Error ? error.message : "The tracker could not be reached",
            });
            return { seq: event.seq };
          }
        });
      }

      await step.run("record-metrics", async () => {
        const events = await execution.events(runId);
        const metrics = executionMetrics(events);
        await execution.recordMetrics(runId, metrics);
        await execution.appendEvent(runId, "metrics-recorded", {
          metrics: metrics.length,
          stages: metrics.filter((metric) => metric.stageInstanceId !== null).length,
        });
        return { metrics: metrics.length };
      });

      await step.run("open-gate", async () => {
        if (!lastStageId) {
          throw new Error(`Scope ${input.scopeId} executed no stages`);
        }
        const stageInstanceId = `${runId}:${lastStageId}`;
        await execution.setStatus(runId, "WAITING");
        await execution.openGate({
          executionId: runId,
          gateId: GATE_ID,
          stageInstanceId,
        });
        const event = await execution.appendEvent(runId, "gate-opened", {
          gateId: GATE_ID,
          stageInstanceId,
        });
        await tellStarter("needs-you", pauseNotice("human-gate", null), GATE_ID);
        return { seq: event.seq, stageInstanceId };
      });

      const opened = await execution.get(runId);
      const release = snapshotPark(opened?.settings ?? null);
      // A timeout of 0 is not a timeout in pg-workflows, so immediate release is its own step.
      // The parking execution returns undefined from waitFor and must not read it.
      // A grace timeout also returns undefined. The release step is skipped while the run is paused.
      const releasePark = async (seconds: number): Promise<void> => {
        await step.run("release-park", async () => {
          await execution.appendEvent(runId, "park-released", {
            gateId: GATE_ID,
            parkReleaseSeconds: seconds,
          });
          return { released: true };
        });
      };

      // pg-workflows rejects a step id that appears at two call sites, even in exclusive branches.
      // One "human-gate" call site keeps the step ids that parked runs already recorded.
      if (release.when === "immediate") {
        await releasePark(0);
      }
      const first = await step.waitFor("human-gate", {
        eventName: GATE_EVENT,
        schema: gateAnswerSchema,
        ...(release.when === "after" ? { timeout: release.seconds * 1000 } : {}),
      });
      let answer: unknown = first;
      if (release.when === "after" && first === undefined) {
        await releasePark(release.seconds);
        answer = await step.waitFor("human-gate-hold", {
          eventName: GATE_EVENT,
          schema: gateAnswerSchema,
        });
      }

      // record-answer is skipped while the run is paused, and runs only after the answer is stored.
      return step.run("record-answer", async () => {
        const text = gateAnswerSchema.parse(answer).text;
        await execution.answerGate(runId, GATE_ID, text);
        await execution.setStatus(runId, "SUCCEEDED");
        await execution.appendEvent(runId, "gate-answered", { gateId: GATE_ID });
        await execution.appendEvent(runId, "workflow-completed", { stages: plan.stages.length });
        await tellStarter("run-finished", "Your run finished", "finished");
        const event = await session.emitEvent(input.sessionId, "user", { text });
        return {
          sessionId: input.sessionId,
          answer: text,
          seq: event.seq,
          scopeId: input.scopeId,
          stageIds: plan.stages.map((planned) => planned.stageId),
          workflowOwner: pinned.owner,
          workflowId: pinned.workflowId,
          workflowVersion: pinned.version,
        };
      });
  };
}

/** Claude Code's conversation files under the workspace, as workspace-relative paths, so a fresh sandbox can resume. */
async function conversationFiles(workspace: string): Promise<{ path: string; body: string }[]> {
  const root = path.join(workspace, CLAUDE_CONFIG_DIR, "projects");
  const files: { path: string; body: string }[] = [];
  let total = 0;
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        const body = await readFile(full, "utf8");
        total += body.length;
        if (total > 20_000_000) throw new Error("The stage conversation is too large to save");
        files.push({ path: path.relative(workspace, full).split(path.sep).join("/"), body });
      }
    }
  };
  await walk(root);
  if (files.length === 0) throw new Error("The stage conversation was not found in the workspace");
  return files;
}

const FAILURE_KEY = "__stageFailure";

/** The lane engine's workflow (slice 32). */
export const LANE_WORKFLOW_ID = "intent-lane";

/** At most this many scheduling rounds: each starts lanes, waits for one to finish, and integrates it. */
const MAX_LANE_ROUNDS = 200;

/** What a lane answers when its stage asks a question: there is no one to ask. */
const LANE_ANSWER =
  "No one answers questions during an autonomous construction lane. Proceed with the recommended answers, and record each assumption in your output.";

/** A stage step failed; the stage loop holds the stage at a stage-failed gate. */
class StageFailure extends Error {}
