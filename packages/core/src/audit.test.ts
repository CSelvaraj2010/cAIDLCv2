import assert from "node:assert/strict";
import { test } from "node:test";
import { upstreamEvent, upstreamEvents } from "./audit.js";
import { stageCheckbox, stageStatuses } from "./execution.js";

test("each stage state has its upstream checkbox, and a failure stays in progress", () => {
  assert.deepEqual(
    Object.fromEntries(stageStatuses.map((status) => [status, stageCheckbox(status)])),
    {
      PENDING: "[ ]",
      RUNNING: "[-]",
      AWAITING_APPROVAL: "[?]",
      REVISING: "[R]",
      SUCCEEDED: "[x]",
      SKIPPED: "[S]",
      FAILED: "[-]",
    },
  );
});

test("stored events map to upstream names and categories", () => {
  const cases: [string, unknown, string | null][] = [
    ["workflow-pinned", {}, "WORKFLOW_STARTED"],
    ["stage-started", {}, "STAGE_STARTED"],
    ["stage-finished", {}, "ARTIFACT_CREATED"],
    ["stage-completed", {}, "STAGE_COMPLETED"],
    ["pause-opened", { kind: "stage-approval" }, "STAGE_AWAITING_APPROVAL"],
    ["pause-opened", { kind: "plan-approval" }, "QUESTION_ASKED"],
    ["pause-answered", { gateId: "plan-approval" }, "PLAN_APPROVAL_RECORDED"],
    ["pause-answered", { gateId: "summary:code-generation" }, "SUMMARY_CONFIRMATION_RECORDED"],
    ["pause-answered", { gateId: "approve:code-generation" }, "GATE_APPROVED"],
    ["sensor-verdict", { verdict: "passed" }, "SENSOR_PASSED"],
    ["sensor-verdict", { verdict: "failed" }, "SENSOR_FAILED"],
    ["sensor-verdict", { verdict: "could_not_run" }, "SENSOR_COULD_NOT_RUN"],
    ["stage-committed", {}, "SOURCE_COMMITTED"],
    ["stage-failed", {}, "ERROR_LOGGED"],
    ["park-released", {}, "WORKFLOW_PARKED"],
    ["stage-usage", {}, null],
    ["run-cancelled", {}, null],
    ["plan-approval-skipped", { gateId: "plan-approval", toggle: "auto-approve-plans" }, "PLAN_APPROVAL_SKIPPED"],
    ["auto-started", { toggle: "auto-start" }, null],
  ];
  for (const [type, payload, name] of cases) {
    assert.equal(upstreamEvent(type, payload)?.name ?? null, name, type);
  }
  assert.equal(upstreamEvent("sensor-verdict", { verdict: "passed" })?.category, "Sensors");
  assert.equal(upstreamEvent("stage-committed", {})?.category, "Commit Provenance");
});

test("every name the mapping can return is listed in its category", () => {
  const listed = new Set(Object.values(upstreamEvents).flat());
  for (const type of ["workflow-completed", "phase-started", "phase-completed", "stage-skipped", "gate-opened",
    "gate-answered", "branch-opened", "codekb-published", "memory-empty", "rule-learned", "learning-opened", "delivery-failed"]) {
    const mapped = upstreamEvent(type, {});
    assert.ok(mapped && listed.has(mapped.name), type);
  }
});
