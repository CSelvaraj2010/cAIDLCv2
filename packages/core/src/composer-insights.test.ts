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

test("slice 50: the autonomy profile rolls each executed stage up to person, agent or autonomous", async () => {
  const { autonomyProfile } = await import("./composer-insights.js");
  const placements = [
    { stageId: "requirements", phaseId: "inception", position: 0, scopes: { feature: "EXECUTE" } },
    { stageId: "code", phaseId: "construction", position: 0, scopes: { feature: "EXECUTE" } },
    { stageId: "lint", phaseId: "construction", position: 1, scopes: { feature: "EXECUTE" } },
    { stageId: "skipped", phaseId: "construction", position: 2, scopes: { feature: "SKIP" } },
  ];
  const stages = {
    requirements: { humanValidation: true, summaryConfirmation: true, reviewer: "lead", sensors: 1 },
    code: { humanValidation: false, summaryConfirmation: false, reviewer: "architect", sensors: 2 },
    lint: { humanValidation: false, summaryConfirmation: false, reviewer: null, sensors: 1 },
  };
  const profile = autonomyProfile({
    phases: ["inception", "construction"],
    placements,
    scopeId: "feature",
    scope: { planApproval: true, stageApproval: true, summaryConfirmation: true },
    stages,
  });
  assert.equal(profile.planApproval, true);
  assert.deepEqual(profile.rows.map((row) => [row.stageId, row.level, row.gates]), [
    ["requirements", "person", ["stage approval", "summary confirmation"]],
    ["code", "agent", []],
    ["lint", "autonomous", []],
  ]);
  assert.deepEqual(profile.counts, { person: 1, agent: 1, autonomous: 1 });
  // A scope with stage approval off leaves every stage to agents and sensors.
  const off = autonomyProfile({ phases: ["inception", "construction"], placements, scopeId: "feature", scope: { planApproval: false, stageApproval: false, summaryConfirmation: false }, stages });
  assert.deepEqual(off.counts, { person: 0, agent: 2, autonomous: 1 });
});

test("slice 50: phases are any kebab-case id; names apply to phases on the workflow", async () => {
  const { workflowDraftSchema, normalizeDraft, phaseName } = await import("./catalog.js");
  const parent = { owner: "SYSTEM" as const, workflowId: "aidlc-v2", version: 1 };
  const draft = workflowDraftSchema.parse({
    parent,
    phases: ["discovery", "construction"],
    phaseNames: { discovery: "Discovery & framing" },
    placements: [{ stageId: "code", phaseId: "discovery", position: 0, scopes: {} }],
    scopeIds: ["feature"],
  });
  assert.deepEqual(normalizeDraft(draft).phaseNames, { discovery: "Discovery & framing" });
  assert.equal(phaseName("discovery", { discovery: "Discovery & framing" }), "Discovery & framing");
  assert.equal(phaseName("security-review"), "Security Review");
  assert.equal(workflowDraftSchema.safeParse({ ...draft, phases: ["Bad Phase"], placements: [] }).success, false);
  assert.equal(workflowDraftSchema.safeParse({ ...draft, phaseNames: { other: "x" } }).success, false);
});
