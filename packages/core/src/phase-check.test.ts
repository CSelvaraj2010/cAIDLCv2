import assert from "node:assert/strict";
import test from "node:test";
import { upstreamEvent } from "./audit.js";
import { gateOptions } from "./gate-decision.js";
import { pauseSpec, resumeTarget } from "./pause.js";
import { checkPhase, phaseCheckFeedback, phaseCheckReport, type PhaseCheckStage } from "./phase-check.js";

const done = (stageId: string, extra: Partial<PhaseCheckStage> = {}): PhaseCheckStage => ({
  stageId,
  skipped: false,
  hasArtifact: true,
  sensors: [],
  review: null,
  acceptedAsIs: false,
  ...extra,
});

const item = (type: "requirements" | "stories" | "unit-of-work-story-map", slug: string, props: Record<string, string | string[]> = {}) => ({
  type,
  slug,
  title: slug.toUpperCase(),
  props,
});

test("a phase whose stages all stored a document and whose checks are settled passes", () => {
  const check = checkPhase({
    phase: "initialization",
    nextPhase: "inception",
    stages: [done("workspace-scaffold"), done("workspace-detection"), { ...done("reverse-engineering"), skipped: true, hasArtifact: false }],
    items: [],
  });
  assert.equal(check.verdict, "PASS");
  assert.deepEqual(check.coverage, [{ label: "Stages with documents", covered: 2, total: 2 }]);
  assert.deepEqual(check.findings, []);
  assert.match(phaseCheckReport(check), /\*\*Verdict:\*\* PASS[\s\S]*\| Stages with documents \| 2 \| 2 \| 100% \|[\s\S]*- \[x\] Approved/);
});

test("a missing document blocks; an advisory sensor failure, a NOT-READY review and accept-as-is warn", () => {
  const check = checkPhase({
    phase: "construction",
    nextPhase: "operation",
    stages: [
      done("code-generation", {
        sensors: [{ sensorId: "required-sections", verdict: "failed", severity: "advisory" }],
        review: "NOT-READY",
        acceptedAsIs: true,
      }),
      done("build-and-test", { hasArtifact: false }),
    ],
    items: [],
  });
  assert.equal(check.verdict, "FAIL");
  assert.deepEqual(
    check.findings.map((finding) => [finding.severity, finding.kind, finding.stageId]),
    [
      ["warning", "SENSOR", "code-generation"],
      ["warning", "REVIEW", "code-generation"],
      ["warning", "ACCEPTED", "code-generation"],
      ["blocking", "MISSING", "build-and-test"],
    ],
  );
  assert.match(phaseCheckFeedback(check), /construction phase check failed[\s\S]*\[MISSING\] build-and-test finished without a stored document/);
  assert.doesNotMatch(phaseCheckFeedback(check), /SENSOR/);
});

test("Inception → Construction: requirements need stories, stories name real requirements, units build every story", () => {
  const items = [
    item("requirements", "fr1"),
    item("requirements", "fr2"),
    item("stories", "us1-1", { covers: ["FR1"] }),
    item("stories", "us1-2", { covers: [] }),
    item("stories", "us2-1", { covers: ["FR9"] }),
    item("unit-of-work-story-map", "u1-api", { unit: "u1-api", stories: ["US1.1", "US7.7"] }),
  ];
  const check = checkPhase({ phase: "inception", nextPhase: "construction", stages: [done("user-stories")], items });
  assert.equal(check.verdict, "FAIL");
  assert.deepEqual(check.coverage, [
    { label: "Stages with documents", covered: 1, total: 1 },
    { label: "Requirements with stories", covered: 1, total: 2 },
    { label: "Stories with units", covered: 1, total: 3 },
  ]);
  const messages = check.findings.map((finding) => `${finding.kind} ${finding.message}`);
  assert.deepEqual(messages, [
    "ORPHAN Story us1-2 (US1-2) covers no requirement.",
    "INVALID Story us2-1 (US2-1) covers FR9, which is not a requirement.",
    "GAP Requirement fr2 (FR2) has no story.",
    "INVALID Unit u1-api names story US7.7, which does not exist.",
    "GAP Story us1-2 (US1-2) is not assigned to a unit.",
    "GAP Story us2-1 (US2-1) is not assigned to a unit.",
  ]);
});

test("a phase with requirements but no stories (bugfix) checks presence only", () => {
  const check = checkPhase({
    phase: "inception",
    nextPhase: "construction",
    stages: [done("requirements-analysis")],
    items: [item("requirements", "fr1")],
  });
  assert.equal(check.verdict, "PASS");
  assert.equal(check.coverage.length, 1);
});

test("the phase-boundary gate is its own pause with revisions, and records PHASE_VERIFIED", () => {
  assert.deepEqual(pauseSpec("phase-boundary", "inception"), {
    gateId: "phase:inception",
    eventName: "phase-answered:inception",
    kind: "phase-boundary",
  });
  assert.deepEqual(resumeTarget("phase:inception#r2"), pauseSpec("phase-boundary", "inception", 2));
  assert.equal(resumeTarget("phase:inception").eventName, "phase-answered:inception");
  assert.deepEqual(gateOptions({ kind: "phase-boundary", revision: 0, laterStages: ["a"] }), ["request-changes", "accept-as-is"]);
  assert.deepEqual(gateOptions({ kind: "phase-boundary", revision: 3, laterStages: [] }), ["accept-as-is"]);
  assert.deepEqual(upstreamEvent("phase-verified", { verdict: "PASS" }), { name: "PHASE_VERIFIED", category: "Phase Lifecycle" });
});
