import assert from "node:assert/strict";
import { test } from "node:test";
import type { NotificationInput } from "@caidlc/core";
import { sweepFailedRuns, type RunWatchDeps } from "./run-watch.js";

test("a run the engine failed is marked failed once and its starter is told; healthy and unknown runs are left", async () => {
  const statuses = new Map<string, string>([
    ["run_dead", "RUNNING"],
    ["run_ok", "WAITING"],
    ["run_step_failed", "FAILED"],
    ["run_gone", "RUNNING"],
  ]);
  const events: { runId: string; type: string; payload: unknown }[] = [];
  const notices: NotificationInput[] = [];
  const engineRuns: Record<string, { status: string; error?: string; input?: unknown }> = {
    run_dead: { status: "failed", error: "Workflow run worker died or job expired before completion", input: { startedBy: "person-1", text: "Add a CONTRIBUTING.md\nmore" } },
    run_ok: { status: "paused", input: { startedBy: "person-1", text: "x" } },
    run_step_failed: { status: "failed", error: "Stage command exited 1", input: { text: "CLI run" } },
  };
  const deps: RunWatchDeps = {
    failureCandidates: async () =>
      [...statuses.entries()]
        .filter(([id]) => !events.some((event) => event.runId === id && event.type === "run-failed"))
        .map(([id, status]) => ({ id, status: status as never, spaceId: "space-1" })),
    engine: {
      getRun: async ({ runId }) => {
        const run = engineRuns[runId];
        if (!run) throw new Error("not found");
        return run;
      },
    },
    execution: {
      setStatus: async (id, status) => {
        statuses.set(id, status);
      },
      appendEvent: async (runId, type, payload) => {
        events.push({ runId, type, payload });
      },
    },
    notify: async (notice) => {
      notices.push(notice);
    },
  };

  const found = await sweepFailedRuns(deps);
  assert.deepEqual(found.map((run) => [run.runId, run.notified]), [
    ["run_dead", true],
    ["run_step_failed", false],
  ]);
  assert.equal(statuses.get("run_dead"), "FAILED");
  assert.equal(statuses.get("run_ok"), "WAITING");
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.kind, "run-failed");
  assert.equal(notices[0]?.key, "run_dead:run-failed");
  assert.match(notices[0]?.body ?? "", /^Add a CONTRIBUTING\.md · Workflow run worker died/);

  // A second pass finds nothing new: the failure is recorded once.
  assert.deepEqual(await sweepFailedRuns(deps), []);
  assert.equal(events.filter((event) => event.type === "run-failed").length, 2);
});
