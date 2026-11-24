import assert from "node:assert/strict";
import test from "node:test";
import { stageDependencies, workflowInsights, type StageDependencies } from "./composer-insights.js";

test("a stage's front matter gives what it produces, consumes, and requires", () => {
  const body = [
    "---",
    "slug: build-and-test",
    "produces:",
    "  - build-test-results",
    "optional_produces: [perf-report]",
    "consumes:",
    "  - artifact: code-generation-plan",
    "    required: true",
    "  - artifact: code-summary",
    "    required: false",
    "requires_stage:",
    "  - code-generation",
    "sensors:",
    "  - type-check",
    "---",
    "# Build",
  ].join("\n");
  assert.deepEqual(stageDependencies(body), {
    produces: ["build-test-results"],
    optionalProduces: ["perf-report"],
    consumes: [
      { artifact: "code-generation-plan", required: true },
      { artifact: "code-summary", required: false },
    ],
    requiresStage: ["code-generation"],
  });
  assert.deepEqual(stageDependencies("# no front matter"), { produces: [], optionalProduces: [], consumes: [], requiresStage: [] });
});

const stage = (part: Partial<StageDependencies>): StageDependencies => ({ produces: [], optionalProduces: [], consumes: [], requiresStage: [], ...part });

test("insights flag a stage in no scope, an orphaned artifact, a missing producer, a stage out of order, and a cycle", () => {
  const stages = {
    plan: stage({ produces: ["plan-doc"], consumes: [{ artifact: "tests", required: true }] }),
    code: stage({ produces: ["code"], consumes: [{ artifact: "plan-doc", required: true }], requiresStage: ["plan"] }),
    tests: stage({ produces: ["tests"], consumes: [{ artifact: "code", required: true }, { artifact: "spec", required: true }] }),
    docs: stage({}),
  };
  const insights = workflowInsights({
    phases: ["inception", "construction"],
    placements: [
      { stageId: "code", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } },
      { stageId: "tests", phaseId: "construction", position: 1, scopes: { bugfix: "EXECUTE" } },
      { stageId: "plan", phaseId: "construction", position: 2, scopes: { bugfix: "EXECUTE" } },
      { stageId: "docs", phaseId: "inception", position: 0, scopes: { bugfix: "SKIP" } },
    ],
    scopeIds: ["bugfix"],
    stages,
    artifacts: ["plan-doc", "unused-report"],
  });
  const kinds = insights.map((insight) => `${insight.kind}: ${insight.message}`);
  assert.ok(kinds.includes("no-scope: docs is in no scope, so it never runs"));
  assert.ok(kinds.includes("orphaned-artifact: No placed stage produces or consumes unused-report"));
  assert.ok(kinds.includes("missing-producer: tests needs spec, which no placed stage produces"));
  assert.ok(kinds.includes("out-of-order: code runs before plan, which it depends on"));
  assert.equal(insights.filter((insight) => insight.kind === "cycle").length, 1);
  assert.match(insights.find((insight) => insight.kind === "cycle")!.message, /^Dependency cycle: /);
  assert.ok(!kinds.some((text) => text.includes("plan-doc") && text.startsWith("orphaned")));
});

test("a clean, ordered composition has no insights", () => {
  assert.deepEqual(
    workflowInsights({
      phases: ["construction"],
      placements: [
        { stageId: "a", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } },
        { stageId: "b", phaseId: "construction", position: 1, scopes: { bugfix: "EXECUTE" } },
      ],
      scopeIds: ["bugfix"],
      stages: { a: stage({ produces: ["x"] }), b: stage({ consumes: [{ artifact: "x", required: true }], requiresStage: ["a"] }) },
      artifacts: ["x"],
    }),
    [],
  );
});
