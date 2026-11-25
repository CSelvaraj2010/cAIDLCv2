/**
 * Upstream AI-DLC's audit taxonomy, as far as an engine-run platform produces it.
 * Stored execution events keep their own types, so earlier runs and their metrics stay readable.
 * The Timeline, the Audit view, and the aidlc-state export read events through upstreamEvent().
 */

/**
 * The engine version a run starts under. A run parked under an older version is not resumed.
 * 3: structured gate decisions, the revision loop, and skip-to.
 * 4: stage reviewers (review step in the stage loop).
 * 5: phase-boundary verification (verify-phase step and gate in the stage loop).
 * 6: stage questions (ask_question, question gates, and resuming the CLI conversation).
 * 7: write-mode sensors (sense-writes step in the stage loop).
 * 8: a failed stage holds at a stage-failed gate (retry or skip) instead of failing the run.
 * 9: composed intents (depth, test strategy, stages turned off, attachments in the run input).
 * 10: construction lanes (per-unit stages in parallel lane runs, integrated with --no-ff), slice 32.
 */
export const ENGINE_VERSION = 10;

/**
 * The oldest engine a run may resume under. Version 10 (construction lanes, slice 32) adds steps only for runs
 * pinned at 10, so a run pinned at 9 replays exactly as before and may still be resumed.
 */
export const RESUMABLE_ENGINE_VERSION = 9;

/** The upstream event names this platform emits, by upstream category. */
export const upstreamEvents = {
  "Workflow Lifecycle": ["WORKFLOW_STARTED", "WORKFLOW_COMPLETED", "WORKFLOW_PARKED", "INTENT_CHECKOUTS_CHANGED"],
  "Phase Lifecycle": ["PHASE_STARTED", "PHASE_COMPLETED", "PHASE_VERIFIED"],
  "Stage Lifecycle": ["STAGE_STARTED", "STAGE_AWAITING_APPROVAL", "STAGE_COMPLETED", "STAGE_SKIPPED"],
  Interaction: [
    "GATE_APPROVED",
    "GATE_REJECTED",
    "REVIEW_REQUESTED",
    "REVIEW_COMPLETED",
    "QUESTION_ASKED",
    "QUESTION_ANSWERED",
    "SUMMARY_CONFIRMATION_RECORDED",
    "PLAN_APPROVAL_RECORDED",
    "PLAN_APPROVAL_SKIPPED",
  ],
  Artifact: ["ARTIFACT_CREATED"],
  Documents: ["DOCUMENT_UPDATED"],
  "Error/Recovery": ["ERROR_LOGGED"],
  Sensors: ["SENSOR_PASSED", "SENSOR_FAILED", "SENSOR_COULD_NOT_RUN"],
  "Learning Loop": ["MEMORY_EMPTY", "RULE_LEARNED"],
  "Commit Provenance": ["SOURCE_COMMITTED"],
} as const;

export type UpstreamCategory = keyof typeof upstreamEvents;
export type UpstreamEventName = (typeof upstreamEvents)[UpstreamCategory][number];

export type UpstreamEvent = { name: UpstreamEventName; category: UpstreamCategory };

const categoryOf = new Map<string, UpstreamCategory>(
  (Object.entries(upstreamEvents) as [UpstreamCategory, readonly string[]][]).flatMap(([category, names]) =>
    names.map((name) => [name, category] as const),
  ),
);

function named(name: UpstreamEventName): UpstreamEvent {
  return { name, category: categoryOf.get(name) as UpstreamCategory };
}

function field(payload: unknown, key: string): unknown {
  return payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>)[key] : undefined;
}

/**
 * The upstream name for one stored execution event, or null for a platform record with no upstream
 * counterpart (usage, delivery, lanes, waits, metrics, cancel).
 */
export function upstreamEvent(type: string, payload: unknown): UpstreamEvent | null {
  switch (type) {
    case "workflow-pinned":
      return named("WORKFLOW_STARTED");
    case "workflow-completed":
      return named("WORKFLOW_COMPLETED");
    case "park-released":
      return named("WORKFLOW_PARKED");
    case "branch-opened":
      return named("INTENT_CHECKOUTS_CHANGED");
    case "phase-started":
      return named("PHASE_STARTED");
    case "phase-completed":
      return named("PHASE_COMPLETED");
    case "phase-verified":
      return named("PHASE_VERIFIED");
    case "stage-started":
      return named("STAGE_STARTED");
    case "stage-completed":
      return named("STAGE_COMPLETED");
    case "stage-skipped":
      return named("STAGE_SKIPPED");
    case "stage-finished":
      return named("ARTIFACT_CREATED");
    case "stage-failed":
    case "delivery-failed":
      return named("ERROR_LOGGED");
    case "stage-committed":
      return named("SOURCE_COMMITTED");
    case "codekb-published":
      return named("DOCUMENT_UPDATED");
    case "memory-empty":
      return named("MEMORY_EMPTY");
    case "rule-learned":
      return named("RULE_LEARNED");
    case "learning-opened":
    case "gate-opened":
      return named("QUESTION_ASKED");
    case "gate-answered":
      return named("GATE_APPROVED");
    case "pause-opened":
      return field(payload, "kind") === "stage-approval" ? named("STAGE_AWAITING_APPROVAL") : named("QUESTION_ASKED");
    case "pause-answered": {
      const gateId = String(field(payload, "gateId") ?? "");
      if (gateId === "plan-approval") return named("PLAN_APPROVAL_RECORDED");
      if (gateId.startsWith("summary:")) return named("SUMMARY_CONFIRMATION_RECORDED");
      if (gateId.startsWith("question:")) return named("QUESTION_ANSWERED");
      if (field(payload, "decision") === "request-changes") return named("GATE_REJECTED");
      return named("GATE_APPROVED");
    }
    case "plan-approval-skipped":
      return named("PLAN_APPROVAL_SKIPPED");
    case "review-requested":
      return named("REVIEW_REQUESTED");
    case "review-completed":
      return named("REVIEW_COMPLETED");
    case "sensor-verdict": {
      const verdict = field(payload, "verdict");
      if (verdict === "passed") return named("SENSOR_PASSED");
      if (verdict === "failed") return named("SENSOR_FAILED");
      return named("SENSOR_COULD_NOT_RUN");
    }
    default:
      return null;
  }
}
