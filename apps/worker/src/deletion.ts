import type { ExecutionHeader } from "@caidlc/core";
import { cancelRun, OperationError, type OperationDeps } from "./operations.js";

/**
 * Deleting an intent or a space (slice 38, as the sample). Nothing running is deleted: a run mid-stage is refused,
 * and a run waiting on a person is cancelled first (with its lanes) so no engine job wakes up on deleted rows.
 */
export type DeletionDeps = OperationDeps & {
  deletion?: {
    /** The runs of one intent (a restart chain shares its intent), or of every intent in a space. */
    runsOfIntent(intentId: string): Promise<{ id: string; status: ExecutionHeader["status"] }[]>;
    runsOfSpace(spaceId: string): Promise<{ id: string; status: ExecutionHeader["status"] }[]>;
    /** One transaction each: the purge in @caidlc/space. */
    purgeIntent(intentId: string): Promise<{ runs: number }>;
    purgeSpace(spaceId: string): Promise<{ intents: number; runs: number }>;
  };
};

async function settle(deps: DeletionDeps, runs: { id: string; status: ExecutionHeader["status"] }[], what: string): Promise<void> {
  const running = runs.filter((run) => run.status === "RUNNING" || run.status === "CREATED");
  if (running.length > 0) {
    throw new OperationError(409, `${what} has a run in progress; wait for it to stop at a gate or cancel it first`);
  }
  for (const run of runs.filter((item) => item.status === "WAITING")) {
    await cancelRun(deps, run.id).catch((error: unknown) => {
      // A run the engine no longer knows is still deleted; anything else stops the delete.
      if (!(error instanceof OperationError && error.status === 404)) throw error;
    });
  }
}

/** Deletes the intent a run belongs to, with every run of it (its restarts too). */
export async function deleteIntent(deps: DeletionDeps, runId: string): Promise<{ intentId: string; runs: number }> {
  if (!deps.deletion) throw new OperationError(503, "This worker cannot delete intents");
  const header = await deps.execution.get(runId);
  if (!header) throw new OperationError(404, `Run ${runId} has no execution record`);
  await settle(deps, await deps.deletion.runsOfIntent(header.intentId), "This intent");
  const { runs } = await deps.deletion.purgeIntent(header.intentId);
  return { intentId: header.intentId, runs };
}

/** Deletes a space and everything in it. The default space stays: the worker's own commands use it. */
export async function deleteSpace(deps: DeletionDeps, spaceId: string): Promise<{ intents: number; runs: number }> {
  if (!deps.deletion) throw new OperationError(503, "This worker cannot delete spaces");
  if ((await deps.space.ensureDefault()).id === spaceId) throw new OperationError(409, "The default space cannot be deleted");
  await settle(deps, await deps.deletion.runsOfSpace(spaceId), "This space");
  return deps.deletion.purgeSpace(spaceId);
}
