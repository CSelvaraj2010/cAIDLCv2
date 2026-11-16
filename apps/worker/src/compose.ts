import { randomBytes } from "node:crypto";
import { sandboxPolicySchema } from "@caidlc/core";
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

const stagePolicy = sandboxPolicySchema.parse({
  allowWrite: [],
  denyRead: [],
  allowedDomains: ["api.anthropic.com"],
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
  const modelToken = process.env.CAIDLC_MODEL_TOKEN;
  if (!modelToken) {
    throw new Error("CAIDLC_MODEL_TOKEN is required");
  }
  const pool = new Pool({ connectionString: databaseUrl });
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
    await sandbox.openEgress(stagePolicy.allowedDomains);
    const intent = createIntentWorkflow(
      session,
      {
        sandbox,
        resources: { image: stageImage },
        policy: stagePolicy,
        command: "node /opt/stage/harness.mjs",
        modelToken,
        openMcp: async (scope) => {
          const token = randomBytes(32).toString("base64url");
          const http = await serveGraphHttp({
            artifacts,
            graph,
            codekb,
            knowledge,
            memory,
            scope,
            role: "author",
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
      connectionString: databaseUrl,
      workflows: [intent],
    });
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
    };
  } catch (error) {
    await sandbox.closeEgress().catch(() => undefined);
    await pool.end().catch(() => undefined);
    throw error;
  }
}

export type Worker = Awaited<ReturnType<typeof compose>>;
