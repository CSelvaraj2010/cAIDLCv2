import assert from "node:assert/strict";
import test from "node:test";
import { learningEventName, learningGateId } from "./learning.js";
import { answerPause, openPauses, pauseSpec, resumeTarget, scopeCeremony } from "./pause.js";

const stageId = "requirements-analysis";

function opened() {
  return openPauses({
    planApproval: true,
    summaryConfirmation: true,
    stageApproval: true,
    stageId,
  });
}

test("plan approval, summary confirmation, and stage approval resume only themselves", () => {
  const state = opened();
  assert.deepEqual(
    state.pending.map((pause) => pause.gateId),
    ["plan-approval", `summary:${stageId}`, `approve:${stageId}`],
  );
  assert.deepEqual(
    state.pending.map((pause) => pause.eventName),
    ["plan-approval-answered", `summary-answered:${stageId}`, `approve-answered:${stageId}`],
  );
  assert.equal(state.pending.some((pause) => pause.eventName === pauseSpec("human-gate").eventName), false);
  assert.equal(state.pending.some((pause) => pause.eventName === learningEventName(stageId)), false);
  assert.equal(pauseSpec("human-gate").gateId, "human-gate");
  assert.equal(pauseSpec("human-gate").eventName, "gate-answered");
  assert.equal(learningGateId(stageId), `learning:${stageId}`);

  const afterPlan = answerPause(state, "plan-approval", "approved");
  assert.equal(resumeTarget("plan-approval").eventName, "plan-approval-answered");
  assert.deepEqual(
    afterPlan.pending.map((pause) => pause.kind),
    ["summary-confirmation", "stage-approval"],
  );
  assert.equal(afterPlan.answered[0]?.answer, "approved");

  const afterSummary = answerPause(afterPlan, `summary:${stageId}`, "confirmed");
  assert.equal(resumeTarget(`summary:${stageId}`).eventName, `summary-answered:${stageId}`);
  assert.deepEqual(
    afterSummary.pending.map((pause) => pause.gateId),
    [`approve:${stageId}`],
  );

  const afterStage = answerPause(afterSummary, `approve:${stageId}`, "yes");
  assert.equal(resumeTarget(`approve:${stageId}`).eventName, `approve-answered:${stageId}`);
  assert.equal(resumeTarget(`learning:${stageId}`).eventName, learningEventName(stageId));
  assert.deepEqual(afterStage.pending, []);
  assert.deepEqual(
    afterStage.answered.map((pause) => pause.gateId),
    ["plan-approval", `summary:${stageId}`, `approve:${stageId}`],
  );
});

test("answering one pause leaves the end gate and the learnings question untouched", () => {
  const state = opened();
  assert.throws(() => answerPause(state, "human-gate", "done"), /not open/);
  assert.throws(() => answerPause(state, learningGateId(stageId), "keep"), /not open/);
  const answered = answerPause(state, `approve:${stageId}`, "ship");
  assert.equal(
    answered.pending.some((pause) => pause.gateId === "plan-approval"),
    true,
  );
  assert.equal(
    answered.pending.some((pause) => pause.gateId === `summary:${stageId}`),
    true,
  );
  assert.equal(
    answered.pending.some((pause) => pause.gateId === `approve:${stageId}`),
    false,
  );
});

test("a scope turns the three process pauses on or off apart from each other", () => {
  const flags = scopeCeremony(
    "---\nlearnings: off\nsummary_confirmation: on\nplan_approval: off\n---\n",
  );
  assert.deepEqual(flags, {
    learnings: false,
    summaryConfirmation: true,
    planApproval: false,
    stageApproval: true,
    collaborators: false,
  });
  assert.equal(
    scopeCeremony("---\nlearnings: off\nsummary_confirmation: off\nplan_approval: on\ncollaborators: on\n---\n").collaborators,
    true,
  );
  assert.throws(
    () => scopeCeremony("---\nlearnings: on\nsummary_confirmation: maybe\nplan_approval: on\n---\n"),
    /summary confirmation/,
  );
});

test("lane gates have their own ids and events, and resume from their ids (slice 33)", async () => {
  const { pauseSpec, resumeTarget } = await import("./pause.js");
  const { gateOptions } = await import("./gate-decision.js");
  assert.deepEqual(pauseSpec("lane-skeleton"), { gateId: "lanes:skeleton", eventName: "lanes-answered:skeleton", kind: "lane-skeleton" });
  assert.deepEqual(pauseSpec("lane-batch", undefined, 0, 3), { gateId: "lanes:batch@3", eventName: "lanes-answered:batch@3", kind: "lane-batch" });
  for (const spec of [pauseSpec("lane-skeleton"), pauseSpec("lane-batch", undefined, 0, 2), pauseSpec("lane-halt", undefined, 0, 1)]) {
    assert.deepEqual(resumeTarget(spec.gateId), spec);
  }
  assert.deepEqual(gateOptions({ kind: "lane-skeleton", revision: 0, laterStages: [] }), ["autonomous", "gated", "request-changes", "abort"]);
  assert.deepEqual(gateOptions({ kind: "lane-halt", revision: 0, laterStages: [] }), ["retry", "skip", "abort"]);
});

test("a skeleton sent back for changes (slice 37) opens again under its next number, and lane gates offer request changes", async () => {
  const { gateOptions } = await import("./gate-decision.js");
  assert.deepEqual(pauseSpec("lane-skeleton", undefined, 0, 2), { gateId: "lanes:skeleton@2", eventName: "lanes-answered:skeleton@2", kind: "lane-skeleton" });
  assert.deepEqual(pauseSpec("lane-skeleton", undefined, 0, 1), pauseSpec("lane-skeleton"));
  assert.deepEqual(resumeTarget("lanes:skeleton@2"), pauseSpec("lane-skeleton", undefined, 0, 2));
  assert.deepEqual(gateOptions({ kind: "lane-skeleton", revision: 0, laterStages: [] }), ["autonomous", "gated", "request-changes", "abort"]);
  assert.deepEqual(gateOptions({ kind: "lane-batch", revision: 0, laterStages: [] }), ["approve", "request-changes", "abort"]);
});
