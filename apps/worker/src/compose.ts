import Anthropic from "@anthropic-ai/sdk";
import { suggestCompose, type ScopeChoice } from "./compose-ai.js";
import { randomBytes } from "node:crypto";
import { cliEgress, sandboxPolicySchema } from "@caidlc/core";
import { PostgresArtifactStore } from "@caidlc/artifact";
import { PostgresGraph } from "@caidlc/graph";
import { PostgresCatalog } from "@caidlc/catalog";
import { PostgresCodekb } from "@caidlc/codekb";
import { PostgresDomainKnowledge } from "@caidlc/knowledge";
import { PostgresMemory } from "@caidlc/memory";
import { PostgresExecution } from "@caidlc/execution";
import { PostgresSpace } from "@caidlc/space";
import { serveGraphHttp } from "@caidlc/mcp";
import { compileBaseline, loadPlan, vendoredPlanRoot } from "@caidlc/plan";
import { DockerSandbox, stageImage } from "@caidlc/sandbox-docker";
import { PostgresSession } from "@caidlc/session";
import { createIntentWorkflow, INTENT_WORKFLOW_ID } from "@caidlc/workflow";
import { Pool } from "pg";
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
  if (!modelTokens.anthropic && !modelTokens.openai) {
    throw new Error("CAIDLC_MODEL_TOKEN or CAIDLC_OPENAI_TOKEN is required");
  }
  // The shared proxy allows only the model APIs that have a credential.
  const egressDomains = [
    ...new Set([
      ...(modelTokens.anthropic ? [...cliEgress.claude, ...cliEgress.opencode] : []),
      ...(modelTokens.openai ? cliEgress.codex : []),
    ]),
  ];
  const pool = new Pool({ connectionString: databaseUrl });
  // A dropped idle connection is logged, not fatal: the pool opens a new one on the next query.
  pool.on("error", (error) => console.error(`[worker] postgres connection error: ${error.message}`));
  const session = new PostgresSession(pool);
  await session.migrate();
  const space = new PostgresSpace(pool);
  await space.migrate();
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
    const intent = createIntentWorkflow(
      session,
      {
        sandbox,
        resources: { image: stageImage },
        policy: stagePolicy,
        modelTokens,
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
      },
      artifacts,
      graph,
      catalog,
      execution,
      space,
      codekb,
      memory,
      workflowPin,
    );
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
      workflowId: INTENT_WORKFLOW_ID,
      // Compose with AI runs here with the worker's Anthropic credential, on the space's model.
      ...(modelTokens.anthropic
        ? {
            suggest: (() => {
              const client = new Anthropic({ apiKey: modelTokens.anthropic });
              return async (spaceId: string, input: { text: string; scopes: readonly ScopeChoice[] }) => {
                const chosen = (await space.get(spaceId)) ?? (await space.ensureDefault());
                return suggestCompose(client, chosen.settings.model, input);
              };
            })(),
          }
        : {}),
    };
  } catch (error) {
    await sandbox.closeEgress().catch(() => undefined);
    await pool.end().catch(() => undefined);
    throw error;
  }
}

export type Worker = Awaited<ReturnType<typeof compose>>;
