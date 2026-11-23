import assert from "node:assert/strict";
import test from "node:test";
import { upstreamEvent } from "./audit.js";
import { gateAnswerSchema } from "./event.js";
import {
  MAX_REVISIONS,
  baseGateId,
  decisionOf,
  decisionText,
  gateDecisionSchema,
  gateOptions,
  gateRevision,
} from "./gate-decision.js";
import { pauseSpec, resumeTarget } from "./pause.js";
import { assembleStagePrompt } from "./stage-prompt.js";

test("request-changes needs feedback and skip-to needs a stage", () => {
  assert.equal(gateDecisionSchema.safeParse({ decision: "request-changes" }).success, false);
  assert.equal(gateDecisionSchema.safeParse({ decision: "request-changes", feedback: "  " }).success, false);
  assert.equal(gateDecisionSchema.safeParse({ decision: "request-changes", feedback: "Add tests" }).success, true);
  assert.equal(gateDecisionSchema.safeParse({ decision: "skip-to" }).success, false);
  assert.equal(gateDecisionSchema.safeParse({ decision: "skip-to", skipTo: "Not A Stage" }).success, false);
  assert.equal(gateDecisionSchema.safeParse({ decision: "skip-to", skipTo: "build-and-test" }).success, true);
  assert.equal(gateDecisionSchema.safeParse({ decision: "approve" }).success, true);
});

test("a free-text answer, as the CLI and older runs send, approves", () => {
  const answer = gateAnswerSchema.parse({ text: "Approved. Proceed." });
  assert.deepEqual(decisionOf(answer), { decision: "approve", feedback: undefined });
  assert.equal(decisionOf(undefined).decision, "approve");
  const structured = gateAnswerSchema.parse({ text: "x", decision: { decision: "request-changes", feedback: "Add tests" } });
  assert.equal(decisionOf(structured).decision, "request-changes");
});

test("stage approval offers changes until the third revision, then accept-as-is", () => {
  const later = ["code-generation", "build-and-test"];
  assert.deepEqual(gateOptions({ kind: "stage-approval", revision: 0, laterStages: later }), ["approve", "request-changes", "skip-to"]);
  assert.deepEqual(gateOptions({ kind: "stage-approval", revision: 1, laterStages: later }), [
    "approve",
    "request-changes",
    "accept-as-is",
    "skip-to",
  ]);
  assert.deepEqual(gateOptions({ kind: "stage-approval", revision: MAX_REVISIONS, laterStages: [] }), ["approve", "accept-as-is"]);
  assert.deepEqual(gateOptions({ kind: "summary-confirmation", revision: 0, laterStages: later }), ["approve", "request-changes"]);
  assert.deepEqual(gateOptions({ kind: "summary-confirmation", revision: MAX_REVISIONS, laterStages: later }), ["approve", "accept-as-is"]);
  assert.deepEqual(gateOptions({ kind: "plan-approval", revision: 0, laterStages: later }), ["approve", "skip-to"]);
  assert.deepEqual(gateOptions({ kind: "plan-approval", revision: 0, laterStages: ["only"] }), ["approve"]);
});

test("revision 0 keeps the gate ids parked runs recorded; later revisions get their own", () => {
  assert.deepEqual(pauseSpec("stage-approval", "build-and-test"), pauseSpec("stage-approval", "build-and-test", 0));
  assert.equal(pauseSpec("stage-approval", "build-and-test").gateId, "approve:build-and-test");
  const second = pauseSpec("stage-approval", "build-and-test", 2);
  assert.equal(second.gateId, "approve:build-and-test#r2");
  assert.equal(second.eventName, "approve-answered:build-and-test#r2");
  assert.deepEqual(resumeTarget(second.gateId), second);
  assert.deepEqual(resumeTarget("summary:intent-capture#r1"), pauseSpec("summary-confirmation", "intent-capture", 1));
  assert.equal(pauseSpec("plan-approval", undefined, 3).gateId, "plan-approval");
  assert.equal(gateRevision(second.gateId), 2);
  assert.equal(gateRevision("approve:build-and-test"), 0);
  assert.equal(baseGateId(second.gateId), "approve:build-and-test");
});

test("decision text reads as the answer a person gave", () => {
  assert.equal(decisionText({ decision: "approve" }), "Approved. Proceed.");
  assert.equal(decisionText({ decision: "request-changes", feedback: "Add tests" }), "Changes requested: Add tests");
  assert.equal(decisionText({ decision: "skip-to", skipTo: "build-and-test" }), "Skip to build-and-test.");
  assert.equal(decisionText({ decision: "accept-as-is" }), "Accepted as-is.");
});

test("a change request is reported upstream as GATE_REJECTED, not an approval", () => {
  assert.equal(upstreamEvent("pause-answered", { gateId: "approve:build-and-test", decision: "request-changes" })?.name, "GATE_REJECTED");
  assert.equal(upstreamEvent("pause-answered", { gateId: "approve:build-and-test", decision: "approve" })?.name, "GATE_APPROVED");
});

test("a revision prompt quotes the feedback and asks to revise, not restart", () => {
  const prompt = assembleStagePrompt({
    stageId: "requirements-analysis",
    scopeId: "bugfix",
    intentText: "Fix slugify",
    stageBody: "Do the analysis.",
    leadAgent: null,
    supportAgents: [],
    rules: [],
    revision: { number: 2, of: MAX_REVISIONS, feedback: "Cover unicode.\nList edge cases." },
    planNotes: "Keep it small.",
  });
  assert.match(prompt, /## Revision 2 of 3/);
  assert.match(prompt, /> Cover unicode\.\n> List edge cases\./);
  assert.match(prompt, /do not start over/);
  assert.match(prompt, /## Notes from plan approval\n\nKeep it small\./);
  const first = assembleStagePrompt({
    stageId: "requirements-analysis",
    scopeId: "bugfix",
    intentText: "Fix slugify",
    stageBody: "Do the analysis.",
    leadAgent: null,
    supportAgents: [],
    rules: [],
  });
  assert.doesNotMatch(first, /## Revision/);
});

test("a failed stage holds at a stage-failed gate offering retry (within the cap) or skip", async () => {
  const { pauseSpec, resumeTarget } = await import("./pause.js");
  assert.deepEqual(pauseSpec("stage-failed", "code-generation"), {
    gateId: "failed:code-generation",
    eventName: "failed-answered:code-generation",
    kind: "stage-failed",
  });
  assert.equal(pauseSpec("stage-failed", "code-generation", 2).gateId, "failed:code-generation#r2");
  assert.deepEqual(resumeTarget("failed:code-generation#r2"), pauseSpec("stage-failed", "code-generation", 2));
  assert.deepEqual(gateOptions({ kind: "stage-failed", revision: 0, laterStages: ["x"] }), ["retry", "skip"]);
  assert.deepEqual(gateOptions({ kind: "stage-failed", revision: 3, laterStages: [] }), ["skip"]);
  assert.equal(decisionText({ decision: "retry" }), "Retry the stage.");
  assert.equal(decisionText({ decision: "skip", feedback: "flaky" }), "Skip the failed stage. flaky");
  assert.equal(gateDecisionSchema.parse({ decision: "retry" }).decision, "retry");
});

test("approving a plan can reshape it, and a restart needs guidance and a stage (slice 21)", async () => {
  const { gateDecisionSchema } = await import("./gate-decision.js");
  const { restartSchema, intentInputSchema } = await import("./event.js");
  assert.deepEqual(gateDecisionSchema.parse({ decision: "approve", skipStages: ["build-and-test"] }).skipStages, ["build-and-test"]);
  assert.equal(gateDecisionSchema.safeParse({ decision: "approve", skipStages: ["Not A Stage"] }).success, false);
  const restart = restartSchema.parse({ of: "run_1", fromStage: "code-generation", guidance: "  Keep the API.  " });
  assert.equal(restart.guidance, "Keep the API.");
  assert.deepEqual(restart.revisedAnswers, []);
  assert.equal(restartSchema.safeParse({ of: "run_1", fromStage: "code-generation", guidance: "   " }).success, false);
  assert.equal(restartSchema.safeParse({ of: "run_1", fromStage: "../etc", guidance: "x" }).success, false);
  const input = intentInputSchema.parse({
    sessionId: "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a",
    text: "Fix slugify",
    spaceId: "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11",
    restart,
  });
  assert.equal(input.restart?.fromStage, "code-generation");
});
