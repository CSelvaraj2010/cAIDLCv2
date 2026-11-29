import assert from "node:assert/strict";
import test from "node:test";
import { snapshotStageDelivery } from "./delivery.js";
import { constructionLanes } from "./lane.js";

test("a unit with no dependency is ready and a dependent unit is blocked", () => {
  const snap = snapshotStageDelivery(
    "units-generation",
    [
      "unit: api API service",
      "unit: web Web client",
      "```yaml",
      "units:",
      "  - name: api",
      "    depends_on: []",
      "  - name: web",
      "    kind: ui",
      "    depends_on: [api]",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(snap.units[0]?.dependsOn, []);
  assert.deepEqual(snap.units[1]?.dependsOn, ["api"]);
  const lanes = constructionLanes(snap.units);
  assert.deepEqual(
    lanes.map((lane) => ({ id: lane.laneId, slug: lane.unitSlug, status: lane.status, dependsOn: lane.dependsOn })),
    [
      { id: "api", slug: "api", status: "READY", dependsOn: [] },
      { id: "web", slug: "web", status: "BLOCKED", dependsOn: ["api"] },
    ],
  );
});

test("a depends line and a yaml list record the same lane board", () => {
  const fromLine = snapshotStageDelivery(
    "units-generation",
    "unit: api API service\nunit: web Web client\nunit: billing Billing\ndepends: web api\ndepends: billing api web\n",
  );
  const fromList = snapshotStageDelivery(
    "units-generation",
    [
      "unit: api API service",
      "unit: web Web client",
      "unit: billing Billing",
      "```yaml",
      "units:",
      "  - name: api",
      "    depends_on: []",
      "  - name: web",
      "    depends_on:",
      "      - api",
      "  - name: billing",
      "    depends_on: [api, web]",
      "```",
    ].join("\n"),
  );
  assert.deepEqual(constructionLanes(fromLine.units), constructionLanes(fromList.units));
  assert.equal(constructionLanes(fromList.units)[1]?.status, "BLOCKED");
  assert.deepEqual(constructionLanes(fromList.units)[2]?.dependsOn, ["api", "web"]);
});

test("a lane plan rejects a missing unit, a self dependency, a cycle, and two forms", () => {
  const units = [
    { id: "api", dependsOn: ["missing"] },
    { id: "web", dependsOn: ["web"] },
    { id: "billing", dependsOn: ["api"] },
  ];
  assert.throws(() => constructionLanes([units[0]!]), /missing unit missing/);
  assert.throws(() => constructionLanes([units[1]!]), /depends on itself/);
  assert.throws(
    () =>
      constructionLanes([
        { id: "api", dependsOn: ["web"] },
        { id: "web", dependsOn: ["api"] },
      ]),
    /Lane cycle includes api, web, api/,
  );
  assert.throws(
    () =>
      snapshotStageDelivery(
        "units-generation",
        "unit: api API service\nunit: web Web client\ndepends: web api\n```yaml\nunits:\n  - name: api\n    depends_on: []\n  - name: web\n    depends_on: [api]\n```\n",
      ),
    /two forms/,
  );
  assert.throws(
    () =>
      snapshotStageDelivery(
        "units-generation",
        "unit: api API service\nunit: web Web client\n```yaml\nunits:\n  - name: api\n    depends_on: []\n```\n",
      ),
    /Unit web is missing from the lane plan/,
  );
});

test("lanes: the walking skeleton runs alone, then up to parallelism; dependents wait; a failure halts new starts", async () => {
  const { scheduleLanes, laneBranch, isPerUnitStage } = await import("./lane.js");
  const lane = (laneId: string, status: string, dependsOn: string[] = []) => ({ laneId, status: status as never, dependsOn });
  // Skeleton: only the first ready lane, and nothing else until it is integrated.
  assert.deepEqual(scheduleLanes([lane("api", "READY"), lane("ui", "READY"), lane("db", "READY")], 4).start, ["api"]);
  assert.deepEqual(scheduleLanes([lane("api", "RUNNING"), lane("ui", "READY")], 4).start, []);
  // After it: parallelism minus running, and a lane whose dependency merged is unblocked and may start.
  const after = scheduleLanes([lane("api", "MERGED"), lane("ui", "READY"), lane("db", "READY"), lane("web", "BLOCKED", ["api"]), lane("ops", "BLOCKED", ["ui"])], 2);
  assert.deepEqual(after.unblock, ["web"]);
  assert.deepEqual(after.start, ["ui", "db"]);
  assert.deepEqual(scheduleLanes([lane("api", "MERGED"), lane("ui", "RUNNING"), lane("db", "READY")], 1).start, []);
  // A failed lane halts new starts; done once nothing runs or starts.
  const halted = scheduleLanes([lane("api", "MERGED"), lane("ui", "FAILED"), lane("db", "READY")], 4);
  assert.deepEqual([halted.start, halted.halted, halted.done], [[], true, true]);
  assert.equal(scheduleLanes([lane("api", "MERGED"), lane("ui", "MERGED")], 4).done, true);
  assert.equal(laneBranch("aidlc/fix-login-abc123", 2, "billing-api"), "aidlc/fix-login-abc123--s2-unit-billing-api");
  assert.equal(isPerUnitStage("---\nslug: code-generation\nfor_each: unit-of-work\n---\n# x"), true);
  assert.equal(isPerUnitStage("---\nslug: build-and-test\n---\nfor_each: unit-of-work"), false);
});

test("`depends: none` means no dependencies, as `environment: none` does", () => {
  const units = snapshotStageDelivery("units-generation", "unit: greet-module Greeting helper\nunit: farewell-module Farewell helper\ndepends: none\n").units;
  assert.deepEqual(units.map((unit) => [unit.id, unit.dependsOn]), [["greet-module", []], ["farewell-module", []]]);
});

test("lane gates: batches wait for the batch to settle; skipping a failed lane skips what depends on it", async () => {
  const { scheduleLanes, lanesToSkip, laneState } = await import("./lane.js");
  const lane = (laneId: string, status: string, dependsOn: string[] = [], wave: number | null = null) => ({ laneId, status: status as never, dependsOn, wave });
  const lanes = [lane("api", "MERGED", [], 1), lane("ui", "RUNNING", [], 2), lane("db", "READY"), lane("web", "READY")];
  assert.deepEqual(scheduleLanes(lanes, 4).start, ["db", "web"], "autonomous: start as room allows");
  assert.deepEqual(scheduleLanes(lanes, 4, { batch: true }).start, [], "gated: the next batch waits for this one");
  assert.deepEqual(scheduleLanes([lane("api", "MERGED"), lane("db", "READY"), lane("web", "READY")], 4, { batch: true }).start, ["db", "web"]);
  const tree = [lane("api", "FAILED"), lane("ui", "BLOCKED", ["api"]), lane("web", "BLOCKED", ["ui"]), lane("db", "READY"), lane("ops", "MERGED", ["api"])];
  assert.deepEqual(lanesToSkip(tree, ["api"]), ["api", "ui", "web"]);
  assert.deepEqual(laneState([...tree, lane("x", "RUNNING", [], 3)]), { running: 1, failed: ["api"], pending: 3, integrated: 1, lastWave: 3 });
});

test("a lane revision (slice 37) runs only the lanes sent back, together, before anything new starts", async () => {
  const { scheduleLanes } = await import("./lane.js");
  const lane = (laneId: string, status: string, dependsOn: string[] = []) => ({ laneId, status, dependsOn }) as never;
  // The skeleton sent back: nothing is integrated, other ready lanes wait, and dependents stay blocked.
  const skeleton = scheduleLanes([lane("ui", "READY"), lane("api", "READY"), lane("web", "BLOCKED", ["api"])], 4, { batch: true, only: ["api"] });
  assert.deepEqual(skeleton.start, ["api"]);
  assert.deepEqual(skeleton.unblock, []);
  // A batch sent back: its lanes run together even under gate every batch, and the next batch waits.
  const batch = scheduleLanes([lane("api", "MERGED"), lane("ui", "READY"), lane("db", "READY"), lane("ops", "READY")], 4, { batch: true, only: ["ui", "db"] });
  assert.deepEqual(batch.start, ["ui", "db"]);
  assert.deepEqual(scheduleLanes([lane("api", "MERGED"), lane("ui", "RUNNING"), lane("db", "READY")], 4, { only: ["db"] }).start, []);
});
