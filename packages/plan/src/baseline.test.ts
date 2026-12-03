import assert from "node:assert/strict";
import test from "node:test";
import { stagesForScope, type WorkflowComposition } from "@caidlc/core";
import { compileBaseline } from "./baseline.js";
import { consumedArtifacts } from "./frontmatter.js";
import { loadPlan, vendoredPlanRoot } from "./load.js";

test("the vendored core compiles to one aidlc workflow baseline", () => {
  const baseline = compileBaseline(loadPlan(vendoredPlanRoot()));
  const stages = baseline.blocks.filter((block) => block.type === "stage");
  const scopes = baseline.blocks.filter((block) => block.type === "scope");
  assert.equal(stages.length, 33);
  assert.equal(scopes.length, 11);
  assert.equal(baseline.blocks.filter((block) => block.type === "agent").length, 14);
  assert.equal(baseline.blocks.filter((block) => block.type === "sensor").length, 6);
  assert.equal(baseline.blocks.filter((block) => block.type === "rule").length, 7);
  assert.equal(baseline.blocks.filter((block) => block.type === "artifact").length, 122);
  assert.equal(baseline.blocks.filter((block) => block.type === "knowledge").length, 61);
  assert.equal(baseline.blocks.filter((block) => block.type === "skill").length, 5);
  assert.equal(baseline.blocks.filter((block) => block.type === "template").length, 2);
  assert.deepEqual(baseline.phases, [
    "initialization",
    "ideation",
    "inception",
    "construction",
    "operation",
  ]);
  const initialization = baseline.placements
    .filter((placement) => placement.phaseId === "initialization")
    .sort((left, right) => left.position - right.position)
    .map((placement) => placement.stageId);
  assert.deepEqual(initialization, ["workspace-scaffold", "workspace-detection", "state-init"]);
  const capture = baseline.placements.find((placement) => placement.stageId === "intent-capture");
  const code = baseline.placements.find((placement) => placement.stageId === "code-generation");
  assert.equal(capture?.scopes.bugfix, "SKIP");
  assert.equal(code?.scopes.bugfix, "EXECUTE");
  const composition: WorkflowComposition = {
    pin: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
    phases: baseline.phases.map((phaseId, position) => ({ phaseId, position, name: null })),
    placements: baseline.placements,
    scopeIds: baseline.scopeIds,
    ruleRefs: [],
  };
  assert.deepEqual(
    stagesForScope(composition, "bugfix").map((stage) => stage.stageId),
    [
      "workspace-scaffold",
      "workspace-detection",
      "state-init",
      "reverse-engineering",
      "requirements-analysis",
      "code-generation",
      "build-and-test",
      "deployment-pipeline",
      "deployment-execution",
    ],
  );
  const developer = baseline.blocks.find((block) => block.type === "agent" && block.id === "aidlc-developer-agent");
  assert.match(developer?.body ?? "", /^---\r?\nname: aidlc-developer-agent\r?\n/);
  const org = baseline.blocks.find((block) => block.type === "rule" && block.id === "aidlc-org");
  assert.equal(org?.sourcePath, "core/memory/org.md");
  assert.match(org?.body ?? "", /^# Org-Level Rules/);
  assert.deepEqual(baseline.ruleRefs, [
    { layer: "org", ruleId: "aidlc-org" },
    { layer: "team", ruleId: "aidlc-team" },
    { layer: "project", ruleId: "aidlc-project" },
    { layer: "phase", ruleId: "aidlc-phase-construction" },
    { layer: "phase", ruleId: "aidlc-phase-ideation" },
    { layer: "phase", ruleId: "aidlc-phase-inception" },
    { layer: "phase", ruleId: "aidlc-phase-operation" },
  ]);
  const planArtifact = baseline.blocks.find((block) => block.type === "artifact" && block.id === "code-generation-plan");
  assert.equal(planArtifact?.sourcePath, "derived/artifacts/code-generation-plan");
  assert.equal(planArtifact?.body, "produced-by: code-generation\nterminal: false\noptional: false\n");
  const integration = baseline.blocks.find((block) => block.type === "artifact" && block.id === "integration-test-instructions");
  assert.equal(integration?.body, "produced-by: build-and-test\nterminal: true\noptional: true\n");
  const shared = baseline.blocks.find((block) => block.type === "knowledge" && block.id === "shared-adding-a-repo");
  assert.equal(shared?.sourcePath, "core/knowledge/aidlc-shared/adding-a-repo.md");
  const guide = baseline.blocks.find((block) => block.type === "knowledge" && block.id === "developer-agent-code-generation-guide");
  assert.equal(guide?.sourcePath, "core/knowledge/aidlc-developer-agent/code-generation-guide.md");
  const skill = baseline.blocks.find((block) => block.type === "skill" && block.id === "aidlc-knowledge");
  assert.equal(skill?.sourcePath, "core/skills/aidlc-knowledge/SKILL.md");
  const template = baseline.blocks.find((block) => block.type === "template" && block.id === "onboarding");
  assert.equal(template?.sourcePath, "core/templates/onboarding.md");
  const sensor = baseline.blocks.find((block) => block.type === "sensor" && block.id === "required-sections");
  assert.equal(sensor?.sourcePath, "core/sensors/aidlc-required-sections.md");
  assert.equal(baseline.blocks.some((block) => block.sourcePath.startsWith("core/tools/")), false);
  assert.equal(baseline.blocks.some((block) => block.sourcePath.startsWith("core/memory/templates/")), false);
});

test("consumed artifacts are the names under consumes", () => {
  const body = [
    "---",
    "slug: demo",
    "produces:",
    "  - kept",
    "consumes:",
    "  - artifact: kept",
    "    required: true",
    "  - artifact: other",
    "---",
    "",
  ].join("\n");
  assert.deepEqual(consumedArtifacts(body), ["kept", "other"]);
  assert.deepEqual(consumedArtifacts("---\nconsumes: []\n---\n"), []);
});
