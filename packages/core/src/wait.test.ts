import assert from "node:assert/strict";
import test from "node:test";
import { snapshotStageDelivery } from "./delivery.js";
import { integrationWaits, trackersFromOutput } from "./wait.js";

test("an opened pull request and a tracker key are open waits with no next check", () => {
  const snap = snapshotStageDelivery(
    "deployment-execution",
    "unit: api API service\ntracker: ABC-12\ntracker: ABC-12\ntracker: PROJ-7\n",
  );
  assert.deepEqual(snap.trackers, ["ABC-12", "PROJ-7"]);
  const waits = integrationWaits({
    pullRequests: [{ id: "1" }, { id: "2" }],
    trackers: snap.trackers,
  });
  assert.deepEqual(waits, [
    { waitId: "pr:1", kind: "PR", status: "OPEN", nextCheckAt: null },
    { waitId: "pr:2", kind: "PR", status: "OPEN", nextCheckAt: null },
    { waitId: "tracker:ABC-12", kind: "TRACKER", status: "OPEN", nextCheckAt: null },
    { waitId: "tracker:PROJ-7", kind: "TRACKER", status: "OPEN", nextCheckAt: null },
  ]);
});

test("no opened pull request and no tracker records no wait", () => {
  const snap = snapshotStageDelivery("code-generation", "unit: api API service\n");
  assert.deepEqual(snap.trackers, []);
  assert.deepEqual(integrationWaits({ pullRequests: [], trackers: snap.trackers }), []);
});

test("a tracker line that is not a key is skipped; a pull request named twice still fails", () => {
  // A paid bugfix run failed in requirements-analysis on "tracker: none" before this was relaxed.
  assert.deepEqual(snapshotStageDelivery("deployment-execution", "tracker: abc\n").trackers, []);
  assert.throws(() => integrationWaits({ pullRequests: [{ id: "1" }, { id: "1" }], trackers: [] }), /named twice/);
});

test("a tracker line that names no issue key is skipped, not fatal", () => {
  const body = ["tracker: none", "tracker: ENG-12", "tracker: n/a", "tracker: ENG-12"].join("\n");
  assert.deepEqual(trackersFromOutput(body), ["ENG-12"]);
});
