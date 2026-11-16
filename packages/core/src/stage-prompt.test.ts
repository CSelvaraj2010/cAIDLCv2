import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleStagePrompt, stageHeader, stageRuleRefs } from "./stage-prompt.js";

const requirementsAnalysis = `---
slug: requirements-analysis
phase: inception
lead_agent: aidlc-product-agent
support_agents: []
produces:
  - requirements
  - requirements-analysis-questions
optional_produces:
  - traceability
consumes:
  - artifact: intent-statement
    required: false
sensors:
  - required-sections
---

# Requirements Analysis

Gather the requirements.
`;

test("stage header reads phase, agents, and produces from the vendored front matter", () => {
  assert.deepEqual(stageHeader(requirementsAnalysis), {
    phase: "inception",
    leadAgent: "aidlc-product-agent",
    supportAgents: [],
    produces: ["requirements", "requirements-analysis-questions"],
  });
});

test("support agents as a block list and inline list are both read", () => {
  const block = stageHeader("---\nlead_agent: a\nsupport_agents:\n  - b\n  - c\nphase: construction\n---\n");
  assert.deepEqual(block.supportAgents, ["b", "c"]);
  const inline = stageHeader("---\nsupport_agents: [b, c]\n---\n");
  assert.deepEqual(inline.supportAgents, ["b", "c"]);
  assert.deepEqual(stageHeader("no front matter").supportAgents, []);
});

test("a stage gets the org, team, and project rules and only its own phase rule", () => {
  const refs = [
    { layer: "org", ruleId: "aidlc-org" },
    { layer: "team", ruleId: "aidlc-team" },
    { layer: "project", ruleId: "aidlc-project" },
    { layer: "phase", ruleId: "aidlc-phase-inception" },
    { layer: "phase", ruleId: "aidlc-phase-construction" },
  ] as const;
  assert.deepEqual(
    stageRuleRefs(refs, "inception").map((ref) => ref.ruleId),
    ["aidlc-org", "aidlc-team", "aidlc-project", "aidlc-phase-inception"],
  );
  assert.deepEqual(
    stageRuleRefs(refs, null).map((ref) => ref.ruleId),
    ["aidlc-org", "aidlc-team", "aidlc-project"],
  );
});

test("the prompt holds the intent, the output protocol, personas without front matter, rules, then the stage", () => {
  const prompt = assembleStagePrompt({
    stageId: "requirements-analysis",
    scopeId: "bugfix",
    intentText: "  Fix the login 500  ",
    stageBody: requirementsAnalysis,
    leadAgent: { id: "aidlc-product-agent", body: "---\nname: aidlc-product-agent\n---\n# Product Agent\nYou own requirements." },
    supportAgents: [{ id: "aidlc-architect-agent", body: "# Architect\nYou weigh trade-offs." }],
    rules: [{ layer: "org", id: "aidlc-org", body: "# Org rules\nCite sources." }],
  });
  const order = [
    "# AI-DLC stage: requirements-analysis",
    "## Intent\n\nFix the login 500",
    "## How to work",
    "`unit: <id> <title>`",
    "`<<<`",
    "## Lead agent: aidlc-product-agent\n\n# Product Agent",
    "## Support agent: aidlc-architect-agent",
    "## Rules (org): aidlc-org\n\n# Org rules",
    "## Stage definition: requirements-analysis\n\n---\nslug: requirements-analysis",
  ];
  let at = -1;
  for (const piece of order) {
    const found = prompt.indexOf(piece);
    assert.ok(found > at, `expected "${piece.slice(0, 40)}" after position ${at}`);
    at = found;
  }
  assert.doesNotMatch(prompt, /name: aidlc-product-agent/, "persona front matter is stripped");
});
