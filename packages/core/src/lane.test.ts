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
