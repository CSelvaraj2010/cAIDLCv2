import type { ExecutionHeader, NotificationInput } from "@caidlc/core";

/**
 * Runs the engine itself failed (verification S3): a worker that died mid-step or a job that expired fails the
 * engine run without any of the run's own steps running, so the execution stayed RUNNING or WAITING, the Work
 * board kept showing it as running, and its starter heard nothing. A run whose own step failed it (status FAILED)
 * had no notification either. This pass finds both, records the failure once, and tells the starter.
 */
export type RunWatchDeps = {
  /** Executions that may have failed: running or waiting (any age), or failed in the last hour, without a run-failed record. */
  failureCandidates(limit: number): Promise<{ id: string; status: ExecutionHeader["status"]; spaceId: string | null }[]>;
  engine: { getRun(params: { runId: string }): Promise<{ status: string; error?: string | null; input?: unknown }> };
  execution: {
    setStatus(executionId: string, status: ExecutionHeader["status"]): Promise<void>;
    appendEvent(executionId: string, type: string, payload: unknown): Promise<unknown>;
  };
  notify?: (input: NotificationInput) => Promise<void>;
};

export type FailedRun = { runId: string; reason: string; notified: boolean };

export async function sweepFailedRuns(deps: RunWatchDeps, limit = 50): Promise<FailedRun[]> {
  const failed: FailedRun[] = [];
  for (const candidate of await deps.failureCandidates(limit)) {
    let run: Awaited<ReturnType<RunWatchDeps["engine"]["getRun"]>>;
    try {
      run = await deps.engine.getRun({ runId: candidate.id });
    } catch {
      continue; // The engine no longer has this run; nothing to say about it.
    }
    if (run.status !== "failed") continue;
    const reason = (run.error ?? "").trim() || "The run failed";
    if (candidate.status !== "FAILED") await deps.execution.setStatus(candidate.id, "FAILED");
    await deps.execution.appendEvent(candidate.id, "run-failed", { message: reason.slice(0, 1000) });
    const input = run.input as { startedBy?: unknown; text?: unknown } | undefined;
    const startedBy = input?.startedBy;
    let notified = false;
    if (typeof startedBy === "string" && startedBy && deps.notify) {
      const line = (typeof input?.text === "string" ? input.text : "").trim().split(/\r?\n/)[0] ?? "";
      const intent = line.length > 120 ? `${line.slice(0, 117)}…` : line;
      await deps
        .notify({
          personId: startedBy,
          spaceId: candidate.spaceId,
          runId: candidate.id,
          kind: "run-failed",
          title: "Your run failed",
          body: `${intent ? `${intent} · ` : ""}${reason}`.slice(0, 500),
          href: `/intents/${candidate.id}`,
          key: `${candidate.id}:run-failed`,
        })
        .then(() => {
          notified = true;
        })
        .catch(() => undefined);
    }
    failed.push({ runId: candidate.id, reason, notified });
  }
  return failed;
}

/** Starts the pass. CAIDLC_RUN_WATCH_SECONDS sets the interval (60 by default); 0 turns it off. */
export function startRunWatch(deps: RunWatchDeps, seconds = Number(process.env.CAIDLC_RUN_WATCH_SECONDS ?? "60")): () => void {
  if (!Number.isFinite(seconds) || seconds <= 0) return () => undefined;
  let running = false;
  const pass = () => {
    if (running) return;
    running = true;
    sweepFailedRuns(deps)
      .then((found) => {
        for (const run of found) console.log(`[worker] run ${run.runId} failed: ${run.reason}`);
      })
      .catch((error: unknown) => console.error(`[worker] run watch failed: ${error instanceof Error ? error.message : String(error)}`))
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(pass, seconds * 1000);
  timer.unref();
  return () => clearInterval(timer);
}
