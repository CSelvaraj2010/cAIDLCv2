import { syncTracker } from "./trackers.js";
import Anthropic from "@anthropic-ai/sdk";
import { azureDevOpsGitAuth, azureDevOpsProvider, githubGitAuth, githubProvider, jiraTracker, linearTracker, platformCredential, type TrackerKind, type DeliveryRecord, type IntentTracker, type Tracker, secretKey, type GitAuth, type PullRequestProvider, type RepositoryBinding } from "@caidlc/core";
import { PostgresAttachments, PostgresCredentials, PostgresNotifications, purgeIntents, purgeSpace } from "@caidlc/space";
import { ComposeError, suggestCompose, type ScopeChoice } from "./compose-ai.js";
import { answerQuorum, type QuorumContext } from "./quorum-ai.js";
import { randomBytes } from "node:crypto";
import { cliEgress, modelFor, sandboxPolicySchema, type ExecutionHeader, type NotificationInput } from "@caidlc/core";
import { PostgresArtifactStore } from "@caidlc/artifact";
import { PostgresGraph } from "@caidlc/graph";
import { PostgresCatalog } from "@caidlc/catalog";
import { PostgresCodekb } from "@caidlc/codekb";
import { PostgresDomainKnowledge } from "@caidlc/knowledge";
import { PostgresMemory } from "@caidlc/memory";
import { PostgresExecution } from "@caidlc/execution";
import { PostgresSpace, PostgresTenantSettings, PostgresTenants } from "@caidlc/space";
import { serveGraphHttp } from "@caidlc/mcp";
import { compileBaseline, loadPlan, vendoredPlanRoot } from "@caidlc/plan";
import { DockerSandbox, stageImage } from "@caidlc/sandbox-docker";
import { PostgresSession } from "@caidlc/session";
import { createIntentWorkflow, createLaneWorkflow, INTENT_WORKFLOW_ID, LANE_WORKFLOW_ID, type StageStep } from "@caidlc/workflow";
import { Pool, type PoolClient } from "pg";
import { PgBoss } from "pg-boss";
import { WorkflowEngine } from "pg-workflows";

/** The stage's domains are set per CLI when its sandbox is provisioned. */
const stagePolicy = sandboxPolicySchema.parse({
  allowWrite: [],
  denyRead: [],
  allowedDomains: [],
});

/** Session, artifacts, and the graph. The mcp command uses this and does not open a sandbox. */
export async function openRecords(databaseUrl: string) {
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const session = new PostgresSession(pool);
    await session.migrate();
    const artifacts = new PostgresArtifactStore(pool);
    await artifacts.migrate();
    const graph = new PostgresGraph(pool);
    await graph.migrate();
    return { pool, session, artifacts, graph };
  } catch (error) {
    await pool.end().catch(() => undefined);
    throw error;
  }
}

export async function compose(databaseUrl: string) {
  // CAIDLC_MODEL_TOKEN is the Anthropic key used by claude and opencode. CAIDLC_OPENAI_TOKEN is used by codex.
  const modelTokens = {
    ...(process.env.CAIDLC_MODEL_TOKEN ? { anthropic: process.env.CAIDLC_MODEL_TOKEN } : {}),
    ...(process.env.CAIDLC_OPENAI_TOKEN ? { openai: process.env.CAIDLC_OPENAI_TOKEN } : {}),
  };
  // Keys can also come from a member or a space (Space settings, slice 19), so the shared proxy allows
  // every model API; each stage sandbox's own policy still allows only its CLI's API.
  if (!modelTokens.anthropic && !modelTokens.openai && !process.env.CAIDLC_SECRET_KEY) {
    throw new Error("Set CAIDLC_MODEL_TOKEN or CAIDLC_OPENAI_TOKEN, or CAIDLC_SECRET_KEY so members and spaces can store keys");
  }
  const egressDomains = [...new Set([...cliEgress.claude, ...cliEgress.opencode, ...cliEgress.codex])];
  const pool = new Pool({ connectionString: databaseUrl });
  // A dropped idle connection is logged, not fatal: the pool opens a new one on the next query.
  pool.on("error", (error) => console.error(`[worker] postgres connection error: ${error.message}`));
  // Personal and space credentials (slice 19), when the platform has a secret key to open them.
  let credentials: PostgresCredentials | undefined;
  if (process.env.CAIDLC_SECRET_KEY) {
    credentials = new PostgresCredentials(pool, secretKey(process.env.CAIDLC_SECRET_KEY));
    await credentials.migrate();
  }
  // A run's starter hears when it needs them, fails a stage, or finishes (slice 20).
  const notifications = new PostgresNotifications(pool);
  await notifications.migrate();
  const modelToken = async (provider: "anthropic" | "openai", scope: { spaceId: string; personId: string | null }) => {
    const stored = credentials ? await credentials.resolve({ kind: provider, spaceId: scope.spaceId, personId: scope.personId }) : undefined;
    return stored?.value ?? platformCredential(provider, process.env);
  };

  /**
   * A hosted repository's access (slice 24): the space's GitHub token, else the platform's. It stays in the
   * worker: git gets it as a per-command header and the provider as a bearer, never the sandbox or a record.
   */
  /** The space's Linear key, else the platform's (slice 27). It stays in the worker, like a repository token. */
  const trackerFor = async (spaceId: string, kind?: TrackerKind): Promise<Tracker> => {
    const chosen = kind ?? (await space.tracker(spaceId))?.kind ?? "linear";
    const stored = credentials ? await credentials.resolve({ kind: chosen, spaceId, personId: null }) : undefined;
    if (chosen === "linear") {
      const token = stored?.value ?? platformCredential("linear", process.env);
      if (!token) throw new Error("No Linear key is set for this space. Add one in Space settings > Trackers.");
      return linearTracker({ token });
    }
    // Jira Cloud (slice 27b): an API token with the account's email, for one site.
    const token = stored?.value ?? platformCredential("jira", process.env);
    const site = stored?.meta.site ?? process.env.CAIDLC_JIRA_SITE;
    const email = stored?.meta.email ?? process.env.CAIDLC_JIRA_EMAIL;
    if (!token || !site || !email) {
      throw new Error("No Jira API token, site and email are set for this space. Add them in Space settings > Trackers.");
    }
    return jiraTracker({ site, email, token });
  };

  const repositoryAccess = async (
    spaceId: string,
    binding: RepositoryBinding,
  ): Promise<{ auth: GitAuth | null; provider: PullRequestProvider | null }> => {
    if (binding.host === "local") return { auth: null, provider: null };
    const kind = binding.host === "github" ? "github" : "azure-devops";
    const stored = credentials ? await credentials.resolve({ kind, spaceId, personId: null }) : undefined;
    const token = stored?.value ?? platformCredential(kind, process.env);
    if (!token) {
      throw new Error(
        `No ${kind === "github" ? "GitHub token" : "Azure DevOps personal access token"} is set for this space. Add one in Space settings > Source control.`,
      );
    }
    return kind === "github"
      ? { auth: githubGitAuth(token), provider: githubProvider({ url: binding.url, token }) }
      : { auth: azureDevOpsGitAuth(token), provider: azureDevOpsProvider({ url: binding.url, token }) };
  };
  const session = new PostgresSession(pool);
  await session.migrate();
  const space = new PostgresSpace(pool);
  await space.migrate();
  await new PostgresTenants(pool).migrate();
  const tenantSettings = new PostgresTenantSettings(pool);
  await tenantSettings.migrate();
  const codekb = new PostgresCodekb(pool);
  await codekb.migrate();
  const knowledge = new PostgresDomainKnowledge(pool);
  await knowledge.migrate();
  const memory = new PostgresMemory(pool);
  await memory.migrate();
  const execution = new PostgresExecution(pool);
  await execution.migrate();
  const artifacts = new PostgresArtifactStore(pool);
  await artifacts.migrate();
  const graph = new PostgresGraph(pool);
  await graph.migrate();
  const catalog = new PostgresCatalog(pool);
  await catalog.migrate();
  const workflowPin = await catalog.seedSystemBaseline(compileBaseline(loadPlan(vendoredPlanRoot())));
  const sandbox = new DockerSandbox();
  try {
    await sandbox.openEgress(egressDomains);
    // The lane engine (slice 32): its own job queue and workers, so construction lanes run side by side
    // while intent runs keep one worker. Set once it starts, below; lanes start only after that.
    let laneEngine: WorkflowEngine | undefined;
    const stageStep: StageStep = {
        sandbox,
        resources: { image: stageImage },
        policy: stagePolicy,
        modelToken,
        repositoryAccess,
        notify: (notice) => notifications.notify(notice),
        trackerSync: (sync) => syncTracker({ trackerFor, space }, sync).then(() => undefined),
        openMcp: async (scope) => {
          const token = randomBytes(32).toString("base64url");
          const http = await serveGraphHttp({
            artifacts,
            graph,
            codekb,
            knowledge,
            memory,
            ...(scope.questionRevision !== undefined && (scope.role ?? "author") === "author"
              ? {
                  questions: {
                    ask: (questions) =>
                      execution.askQuestions({
                        executionId: scope.executionId,
                        stageInstanceId: scope.stageInstanceId,
                        revision: scope.questionRevision ?? 0,
                        questions,
                      }),
                  },
                }
              : {}),
            scope,
            role: scope.role ?? "author",
            token,
            // The Audit tab's graph reads (slice 22): which tool, about what, how long. Never what was written.
            audit: (call) =>
              execution.recordMcpCall?.({ executionId: scope.executionId, stageInstanceId: scope.stageInstanceId, ...call }),
          });
          try {
            const forward = await sandbox.openStageForward(http.port);
            return {
              url: forward.url,
              token,
              close: async () => {
                try {
                  await forward.close();
                } finally {
                  await http.close();
                }
              },
            };
          } catch (error) {
            await http.close().catch(() => undefined);
            throw error;
          }
        },
        lanes: {
          start: async (input) => {
            if (!laneEngine) throw new Error("The lane engine is not running");
            const run = await laneEngine.startWorkflow({ workflowId: LANE_WORKFLOW_ID, input });
            return { runId: run.id };
          },
          status: async (runId) => {
            if (!laneEngine) throw new Error("The lane engine is not running");
            const run = await laneEngine.getRun({ runId });
            return { status: run.status, output: run.output, error: run.error };
          },
        },
    };
    const deps = [session, stageStep, artifacts, graph, catalog, execution, space, codekb, memory, workflowPin] as const;
    const intent = createIntentWorkflow(...deps);
    const laneWorkflow = createLaneWorkflow(...deps);
    // The park-release timeout and a gate answer are two jobs for one run.
    // One worker finishes the release before it takes the answer.
    if (process.env.WORKFLOW_RUN_WORKERS === undefined) {
      process.env.WORKFLOW_RUN_WORKERS = "1";
    }
    const engine = new WorkflowEngine({
      pool,
      workflows: [intent],
    });
    // pg-boss re-emits a failed poll (a reset connection) as an "error" event; with no listener Node
    // exits the worker. Log it and let the next poll retry.
    (engine as unknown as { boss: { on(event: "error", listener: (error: Error) => void): void } }).boss.on("error", (error) =>
      console.error(`[worker] job queue error: ${error.message}`),
    );
    await engine.start();
    // Lane runs never wait on a person, so several workers on their own queue cannot race a gate answer.
    const laneWorkers = Math.max(1, Math.min(32, Number(process.env.CAIDLC_LANE_WORKERS ?? 8) || 8));
    const lanesBoss = new PgBoss({ db: { executeSql: (text: string, values?: unknown[]) => pool.query(text, values) }, schema: "pgboss_v12_caidlc_lanes" });
    lanesBoss.on("error", (error: Error) => console.error(`[worker] lane queue error: ${error.message}`));
    laneEngine = new WorkflowEngine({ pool, boss: lanesBoss, workflows: [laneWorkflow] });
    const intentWorkers = process.env.WORKFLOW_RUN_WORKERS;
    process.env.WORKFLOW_RUN_WORKERS = String(laneWorkers);
    try {
      await laneEngine.start();
    } finally {
      process.env.WORKFLOW_RUN_WORKERS = intentWorkers;
    }
    return {
      pool,
      session,
      execution,
      space,
      codekb,
      knowledge,
      memory,
      artifacts,
      graph,
      sandbox,
      engine,
      lanes: {
        cancel: async (laneRunId: string) => {
          if (laneEngine) await laneEngine.cancelWorkflow({ runId: laneRunId });
        },
        status: async (laneRunId: string) => {
          if (!laneEngine) return undefined;
          try {
            return { status: (await laneEngine.getRun({ runId: laneRunId })).status };
          } catch {
            return undefined;
          }
        },
      },
      catalog,
      tenantSettings,
      workflowId: INTENT_WORKFLOW_ID,
      notify: (notice: NotificationInput) => notifications.notify(notice),
      // Delete intent and delete space (slice 38): each purge is one transaction.
      deletion: {
        runsOfIntent: async (intentId: string) =>
          (await pool.query<{ id: string; status: ExecutionHeader["status"] }>("select id, status from executions where intent_id::text = $1", [intentId])).rows,
        runsOfSpace: async (spaceId: string) =>
          (await pool.query<{ id: string; status: ExecutionHeader["status"] }>("select id, status from executions where space_id = $1", [spaceId])).rows,
        purgeIntent: (intentId: string) => inTransaction(pool, (client) => purgeIntents(client, [intentId])),
        purgeSpace: (spaceId: string) => inTransaction(pool, (client) => purgeSpace(client, spaceId)),
      },
      // Runs the engine may have failed without a step of theirs running (verification S3): see run-watch.ts.
      failureCandidates: async (limit: number) =>
        (
          await pool.query<{ id: string; status: ExecutionHeader["status"]; space_id: string | null }>(
            `select x.id, x.status, x.space_id from executions x
              where (x.status in ('RUNNING', 'WAITING') or (x.status = 'FAILED' and x.updated_at > now() - interval '1 hour'))
                and not exists (select 1 from execution_events e where e.execution_id = x.id and e.type = 'run-failed')
              order by x.updated_at desc limit $1`,
            [limit],
          )
        ).rows.map((row) => ({ id: row.id, status: row.status, spaceId: row.space_id })),
      repositoryAccess,
      trackerFor,
      // Slice 45: files imported from a tracker issue are stored as the space's attachment text.
      attachments: new PostgresAttachments(pool),
      trackerMerged: (sync: { spaceId: string; tracker: IntentTracker; runId: string; delivery: DeliveryRecord }) =>
        syncTracker({ trackerFor, space }, { ...sync, merged: true }).then((result) => result.completedAs),
      trackerDelivered: (sync: { spaceId: string; tracker: IntentTracker; runId: string; delivery: DeliveryRecord }) =>
        syncTracker({ trackerFor, space }, { ...sync, merged: false }).then(() => undefined),
      // Compose with AI runs here, with the composing member's Anthropic key, then the space's, then the platform's.
      suggest: async (spaceId: string, input: { text: string; scopes: readonly ScopeChoice[] }, personId: string | null) => {
        const apiKey = await modelToken("anthropic", { spaceId, personId });
        if (!apiKey) throw new ComposeError("No Anthropic key is set for you, this space, or the platform");
        const chosen = (await space.get(spaceId)) ?? (await space.ensureDefault());
        return suggestCompose(new Anthropic({ apiKey }), chosen.settings.model, input);
      },
      // Quorum (slice 47) answers with the asking member's Anthropic key, then the space's, then the platform's.
      quorum: async (spaceId: string, context: QuorumContext, personId: string | null) => {
        const apiKey = await modelToken("anthropic", { spaceId, personId });
        if (!apiKey) throw new ComposeError("No Anthropic key is set for you, this space, or the platform");
        const chosen = (await space.get(spaceId)) ?? (await space.ensureDefault());
        // The space's model for Claude (its override, else the built-in one).
        const model = modelFor(chosen.settings, "claude");
        return answerQuorum(new Anthropic({ apiKey }), model, context);
      },
    };
  } catch (error) {
    await sandbox.closeEgress().catch(() => undefined);
    await pool.end().catch(() => undefined);
    throw error;
  }
}

export type Worker = Awaited<ReturnType<typeof compose>>;

async function inTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
