import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDelivery,
  environmentsFromOutput,
  pullRequestsFor,
  readEnvironment,
  snapshotStageDelivery,
  traceFiles,
  unitsFromOutput,
} from "./delivery.js";

test("intent-pr is one pull request and pr-per-unit is one per unit", () => {
  const units = unitsFromOutput("unit: api API service\nunit: web Web client\nunit: api again\n");
  assert.deepEqual(units, [
    { id: "api", title: "API service" },
    { id: "web", title: "Web client" },
  ]);
  assert.deepEqual(pullRequestsFor("intent-pr", units), [{ id: "intent", unitIds: ["api", "web"] }]);
  assert.deepEqual(pullRequestsFor("pr-per-unit", units), [
    { id: "api", unitIds: ["api"] },
    { id: "web", unitIds: ["web"] },
  ]);
});

test("a changed git path is traced to the unit that declared it", () => {
  const files = traceFiles(
    [
      { id: "api", paths: ["src/api.ts"] },
      { id: "web", paths: ["src/web.ts", "src/missing.ts"] },
    ],
    ["src/api.ts", "README.md"],
  );
  assert.deepEqual(files, [{ unitId: "api", path: "src/api.ts" }]);
});

test("an environment is recorded from a deployment stage and read back", () => {
  const environments = environmentsFromOutput(
    "deployment-execution",
    "notes\nenvironment: staging\nenvironment: staging\nenvironment: prod\n",
  );
  const record = buildDelivery({
    units: [{ id: "api", title: "API service" }],
    strategy: "intent-pr",
    files: [{ unitId: "api", path: "src/api.ts" }],
    environments,
  });
  assert.deepEqual(readEnvironment(record, "deployment-execution"), ["staging", "prod"]);
  assert.equal(record.pullRequests.length, 1);
  assert.equal(record.pullRequests[0]?.head, "pr-intent");
  assert.deepEqual(record.files, [{ unitId: "api", path: "src/api.ts" }]);
  assert.deepEqual(readEnvironment(record, "deployment-pipeline"), []);
});

test("a stage output snapshots unit file bodies and environments", () => {
  const snap = snapshotStageDelivery(
    "deployment-execution",
    [
      "unit: api API service",
      "unit: web Web client",
      "environment: staging",
      "file: api src/api.ts",
      "export const api = 1;",
      "<<<",
      "file: web src/web.ts",
      "export const web = 1;",
      "<<<",
    ].join("\n"),
  );
  assert.deepEqual(
    snap.units.map((unit) => unit.id),
    ["api", "web"],
  );
  assert.equal(snap.units[0]?.files[0]?.path, "src/api.ts");
  assert.equal(snap.units[0]?.files[0]?.body, "export const api = 1;\n");
  assert.equal(snap.units[1]?.files[0]?.body, "export const web = 1;\n");
  assert.deepEqual(
    snap.environments.map((environment) => environment.name),
    ["staging"],
  );
  assert.throws(
    () => snapshotStageDelivery("code-generation", "unit: api API service\nfile: api src/api.ts\nexport const api = 1;\n"),
    /has no end/,
  );
  assert.throws(
    () => snapshotStageDelivery("code-generation", "unit: api API service\nfile: missing src/api.ts\nexport const api = 1;\n<<<\n"),
    /not in the output/,
  );
  assert.throws(
    () => snapshotStageDelivery("code-generation", "unit: api API service\nfile: api ../secret.ts\nexport const api = 1;\n<<<\n"),
    /Refusing path/,
  );
});
