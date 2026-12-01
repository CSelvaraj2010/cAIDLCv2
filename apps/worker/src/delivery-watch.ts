import {
  branchMerged,
  nextWaitCheck,
  trackerStatusOf,
  type DeliveryRecord,
  type TrackerStatus,
  type IntegrationWait,
  type IntentTracker,
  type PullRequestState,
  type RepositoryBinding,
} from "@caidlc/core";
import { tmpdir } from "node:os";
import path from "node:path";
import { answerPause, OperationError, type OperationDeps } from "./operations.js";

/**
 * Pull-request waits until merge (slice 26). Check delivery asks the host where each open pull request
 * stands; a background poll does the same for every run on a schedule. When every pull request of a run
 * has merged, its final gate is answered for it, so the run finishes and its Work card moves to Done.
 */
export type WatchDeps = OperationDeps & {
  execution: OperationDeps["execution"] & {
    delivery(executionId: string): Promise<DeliveryRecord>;
    waits(executionId: string): Promise<IntegrationWait[]>;
    setWaitStatus?(input: { executionId: string; waitId: string; status: IntegrationWait["status"]; nextCheckAt: string | null }): Promise<void>;
    dueWaits?(now: string, limit: number): Promise<IntegrationWait[]>;
  };
  repositoryAccess?: (
    spaceId: string,
    binding: RepositoryBinding,
  ) => Promise<{ provider: { status?(number: number): Promise<PullRequestState> } | null }>;
  /** Replaced in tests: whether the intent branch is already in the base branch of a local repository. */
  merged?: typeof branchMerged;
  /** The merge comment and the move to the issue's completed state (slice 27). Never fails the check. */
  trackerMerged?: (input: { spaceId: string; tracker: IntentTracker; runId: string; delivery: DeliveryRecord }) => Promise<string | null>;
  /** The delivery comment again (slice 34), for a retry after the run's own tracker-sync failed. */
  trackerDelivered?: (input: { spaceId: string; tracker: IntentTracker; runId: string; delivery: DeliveryRecord }) => Promise<void>;
};

/**
 * Retries a run's failed tracker sync (slice 34): the delivery comment, or, when the work had merged, the merge
 * comment and the move to the completed state. The outcome is recorded either way; a retry that fails again
 * reports why.
 */
export async function resyncTracker(deps: WatchDeps, runId: string): Promise<TrackerStatus> {
  const header = await deps.execution.get(runId);
  if (!header) throw new OperationError(404, `Run ${runId} has no execution record`);
  const status = trackerStatusOf(await deps.execution.events(runId));
  if (!status) throw new OperationError(409, "This intent did not come from a tracker issue");
  if (status.state !== "failed") throw new OperationError(409, `${status.key} is already in sync`);
  const tracker = ((await deps.engine.getRun({ runId })).input as { tracker?: IntentTracker } | undefined)?.tracker;
  if (!tracker || !header.spaceId) throw new OperationError(409, "This run has no tracker issue to sync");
  const delivery = await deps.execution.delivery(runId);
  const sync = { spaceId: header.spaceId, tracker, runId, delivery };
  try {
    if (status.merged) {
      if (!deps.trackerMerged) throw new OperationError(503, "This worker cannot reach trackers");
      const completedAs = await deps.trackerMerged(sync);
      await deps.execution.appendEvent(runId, "tracker-completed", { key: tracker.key, state: completedAs, retried: true });
    } else {
      if (!deps.trackerDelivered) throw new OperationError(503, "This worker cannot reach trackers");
      await deps.trackerDelivered(sync);
      await deps.execution.appendEvent(runId, "tracker-synced", { key: tracker.key, url: tracker.url, retried: true });
    }
  } catch (error) {
    if (error instanceof OperationError) throw error;
    const message = error instanceof Error ? error.message : "The tracker could not be reached";
    await deps.execution.appendEvent(runId, "tracker-sync-failed", { key: tracker.key, message });
    throw new OperationError(503, message);
  }
  return trackerStatusOf(await deps.execution.events(runId)) as TrackerStatus;
}

export type WaitCheck = { waitId: string; status: IntegrationWait["status"]; url: string | null; error?: string };

export type DeliveryCheck = { runId: string; waits: WaitCheck[]; finished: boolean };

const STATUS: Record<PullRequestState, IntegrationWait["status"]> = { open: "OPEN", merged: "MERGED", closed: "CLOSED" };

export async function checkDelivery(deps: WatchDeps, runId: string, now = new Date()): Promise<DeliveryCheck> {
  const header = await deps.execution.get(runId);
  if (!header) throw new OperationError(404, `Run ${runId} has no execution record`);
  if (!deps.execution.setWaitStatus) throw new OperationError(503, "This worker cannot record pull-request waits");
  const record = await deps.execution.delivery(runId);
  const waits = (await deps.execution.waits(runId)).filter((wait) => wait.kind === "PR");
  // Each pull request is checked on its own repository (slice 42); one naming none is the space's first.
  const bindings = header.spaceId
    ? deps.space.repositories
      ? await deps.space.repositories(header.spaceId)
      : [await deps.space.repository(header.spaceId)].filter((item): item is RepositoryBinding => item !== undefined)
    : [];
  const results: WaitCheck[] = [];
  const localStates = new Map<string, PullRequestState>();
  for (const wait of waits) {
    const request = record.pullRequests.find((item) => `pr:${item.id}` === wait.waitId);
    const url = request?.url ?? null;
    if (wait.status !== "OPEN") {
      results.push({ waitId: wait.waitId, status: wait.status, url });
      continue;
    }
    try {
      const repository = request?.repository ?? bindings[0]?.name;
      const binding = bindings.find((item) => item.name === repository) ?? (request?.repository ? undefined : bindings[0]);
      const branchRecord = request?.repository
        ? (record.branches ?? []).find((item) => item.repository === request.repository)
        : record.branch;
      let state: PullRequestState;
      if (request?.host && request.host !== "local" && request.number && binding && binding.host === request.host) {
        const access = deps.repositoryAccess ? await deps.repositoryAccess(header.spaceId as string, binding) : null;
        if (!access?.provider?.status) throw new Error(`No ${request.host} access to read the pull request`);
        state = await access.provider.status(request.number);
      } else {
        // A local repository has pull-request refs but no page: the wait closes when the intent branch is merged.
        if (!branchRecord || !binding || binding.host !== "local") throw new Error("This delivery has no branch the worker can check");
        const known = localStates.get(binding.name);
        state =
          known ??
          ((await (deps.merged ?? branchMerged)({
            remote: binding.url,
            base: branchRecord.base,
            branch: branchRecord.name,
            scratch: path.join(tmpdir(), "caidlc-merge-check", `${runId}-${binding.name}-${now.getTime()}`),
          }))
            ? "merged"
            : "open");
        localStates.set(binding.name, state);
      }
      const status = STATUS[state];
      await deps.execution.setWaitStatus({
        executionId: runId,
        waitId: wait.waitId,
        status,
        nextCheckAt: status === "OPEN" ? nextWaitCheck(now, false) : null,
      });
      if (status !== "OPEN") {
        await deps.execution.appendEvent(runId, status === "MERGED" ? "pr-merged" : "pr-closed", { waitId: wait.waitId, url });
      }
      results.push({ waitId: wait.waitId, status, url });
    } catch (error) {
      await deps.execution.setWaitStatus({ executionId: runId, waitId: wait.waitId, status: "OPEN", nextCheckAt: nextWaitCheck(now, true) });
      results.push({ waitId: wait.waitId, status: "OPEN", url, error: error instanceof Error ? error.message : "The host could not be reached" });
    }
  }
  let finished = false;
  const allMerged = results.length > 0 && results.every((item) => item.status === "MERGED");
  if (allMerged && header.status === "WAITING") {
    const gates = await deps.execution.gates(runId);
    if (gates.some((gate) => gate.gateId === "human-gate" && gate.status === "PENDING")) {
      try {
        await answerPause(deps, runId, "Approved: every pull request merged.");
        await deps.execution.appendEvent(runId, "delivery-merged", { pullRequests: results.length });
        finished = true;
        // The issue the intent came from hears that its work merged, and moves to its completed state.
        const tracker = (await deps.engine.getRun({ runId }).catch(() => null))?.input as { tracker?: IntentTracker } | undefined;
        if (tracker?.tracker && deps.trackerMerged && header.spaceId) {
          try {
            const completedAs = await deps.trackerMerged({ spaceId: header.spaceId, tracker: tracker.tracker, runId, delivery: record });
            await deps.execution.appendEvent(runId, "tracker-completed", { key: tracker.tracker.key, state: completedAs });
          } catch (error) {
            await deps.execution.appendEvent(runId, "tracker-sync-failed", {
              key: tracker.tracker.key,
              message: error instanceof Error ? error.message : "The tracker could not be reached",
            });
          }
        }
      } catch (error) {
        // Someone answered first, or the run is no longer waiting: nothing more to do here.
        if (!(error instanceof OperationError)) throw error;
      }
    }
  }
  return { runId, waits: results, finished };
}

/** One pass of the background poll: every run with an open pull request due for a check. */
export async function pollDeliveries(deps: WatchDeps, now = new Date()): Promise<DeliveryCheck[]> {
  if (!deps.execution.dueWaits) return [];
  const due = await deps.execution.dueWaits(now.toISOString(), 25);
  const runs = [...new Set(due.map((wait) => wait.executionId))];
  const checked: DeliveryCheck[] = [];
  for (const runId of runs) {
    try {
      checked.push(await checkDelivery(deps, runId, now));
    } catch (error) {
      console.error(`[worker] delivery check for ${runId} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return checked;
}

/** Starts the background poll. CAIDLC_PR_POLL_SECONDS sets the pass interval; 0 turns it off. */
export function startDeliveryPoll(deps: WatchDeps, seconds = Number(process.env.CAIDLC_PR_POLL_SECONDS ?? "60")): () => void {
  if (!Number.isFinite(seconds) || seconds <= 0) return () => undefined;
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    pollDeliveries(deps)
      .catch((error: unknown) => console.error(`[worker] delivery poll failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        running = false;
      });
  }, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
