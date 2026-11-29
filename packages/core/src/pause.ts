import { baseGateId, gateRevision } from "./gate-decision.js";
import { learningEventName, learningGateId } from "./learning.js";

export const pauseKinds = [
  "plan-approval",
  "summary-confirmation",
  "stage-approval",
  "learning",
  "human-gate",
  "phase-boundary",
  "question",
  "stage-failed",
  "delivery-failed",
  // Construction lanes (ADR 0005, slice 33): after the walking skeleton, after a batch, and when a lane fails.
  "lane-skeleton",
  "lane-batch",
  "lane-halt",
] as const;

export type PauseKind = (typeof pauseKinds)[number];

export type PauseSpec = {
  gateId: string;
  eventName: string;
  kind: PauseKind;
};

export type PauseState = {
  pending: PauseSpec[];
  answered: { gateId: string; answer: string }[];
};

const stageIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Gate id and resume event for one pause. The kinds do not share an event.
 * A phase-boundary gate takes the phase it closes in place of a stage id.
 * A revision after the first run of a stage gets its own gate and event (`#r1`, `#r2`, ...), so an
 * earlier answer can never resume a later revision; revision 0 keeps the ids parked runs recorded.
 */
export function pauseSpec(kind: PauseKind, stageId?: string, revision = 0, round = 1): PauseSpec {
  const base = basePauseSpec(kind, stageId, round);
  if (revision === 0 || kind === "plan-approval" || kind === "human-gate" || kind === "learning" || kind.startsWith("lane-")) {
    return base;
  }
  return { ...base, gateId: `${base.gateId}#r${revision}`, eventName: `${base.eventName}#r${revision}` };
}

function basePauseSpec(kind: PauseKind, stageId?: string, round = 1): PauseSpec {
  if (kind === "plan-approval") {
    return { gateId: "plan-approval", eventName: "plan-approval-answered", kind };
  }
  if (kind === "human-gate") {
    return { gateId: "human-gate", eventName: "gate-answered", kind };
  }
  if (kind === "delivery-failed") {
    // Delivery belongs to the run, not a stage (slice 26).
    return { gateId: "delivery-failed", eventName: "delivery-failed-answered", kind };
  }
  // Lane gates belong to the run's lanes, not a stage: the batch is its wave, the halt its count.
  // A skeleton sent back for changes (slice 37) is shown again under the next number: lanes:skeleton@2.
  if (kind === "lane-skeleton") {
    return round > 1
      ? { gateId: `lanes:skeleton@${round}`, eventName: `lanes-answered:skeleton@${round}`, kind }
      : { gateId: "lanes:skeleton", eventName: "lanes-answered:skeleton", kind };
  }
  if (kind === "lane-batch") return { gateId: `lanes:batch@${round}`, eventName: `lanes-answered:batch@${round}`, kind };
  if (kind === "lane-halt") return { gateId: `lanes:halt@${round}`, eventName: `lanes-answered:halt@${round}`, kind };
  const id = requireStage(stageId, kind);
  if (kind === "stage-failed") {
    return { gateId: `failed:${id}`, eventName: `failed-answered:${id}`, kind };
  }
  if (kind === "question") {
    // A stage may ask several rounds; each round is its own gate.
    return { gateId: `question:${id}@${round}`, eventName: `question-answered:${id}@${round}`, kind };
  }
  if (kind === "phase-boundary") {
    return { gateId: `phase:${id}`, eventName: `phase-answered:${id}`, kind };
  }
  if (kind === "summary-confirmation") {
    return { gateId: `summary:${id}`, eventName: `summary-answered:${id}`, kind };
  }
  if (kind === "stage-approval") {
    return { gateId: `approve:${id}`, eventName: `approve-answered:${id}`, kind };
  }
  return { gateId: learningGateId(id), eventName: learningEventName(id), kind: "learning" };
}

/** The event that resumes this gate, and no other pause. */
export function resumeTarget(revisionedGateId: string): PauseSpec {
  const revision = gateRevision(revisionedGateId);
  const gateId = baseGateId(revisionedGateId);
  if (revision > 0) {
    if (gateId.startsWith("summary:")) return pauseSpec("summary-confirmation", gateId.slice("summary:".length), revision);
    if (gateId.startsWith("approve:")) return pauseSpec("stage-approval", gateId.slice("approve:".length), revision);
    if (gateId.startsWith("phase:")) return pauseSpec("phase-boundary", gateId.slice("phase:".length), revision);
    if (gateId.startsWith("question:")) return questionTarget(gateId, revision);
    if (gateId.startsWith("failed:")) return pauseSpec("stage-failed", gateId.slice("failed:".length), revision);
    if (gateId === "delivery-failed") return pauseSpec("delivery-failed", undefined, revision);
    throw new Error(`Gate ${revisionedGateId} is not a pause`);
  }
  if (gateId === "lanes:skeleton") return pauseSpec("lane-skeleton");
  const laneGate = /^lanes:(skeleton|batch|halt)@([1-9][0-9]*)$/.exec(gateId);
  if (laneGate?.[1] && laneGate[2]) {
    const kind = laneGate[1] === "skeleton" ? "lane-skeleton" : laneGate[1] === "batch" ? "lane-batch" : "lane-halt";
    return pauseSpec(kind, undefined, 0, Number(laneGate[2]));
  }
  if (gateId === "plan-approval") return pauseSpec("plan-approval");
  if (gateId === "human-gate") return pauseSpec("human-gate");
  if (gateId.startsWith("summary:")) return pauseSpec("summary-confirmation", gateId.slice("summary:".length));
  if (gateId.startsWith("approve:")) return pauseSpec("stage-approval", gateId.slice("approve:".length));
  if (gateId.startsWith("learning:")) return pauseSpec("learning", gateId.slice("learning:".length));
  if (gateId.startsWith("phase:")) return pauseSpec("phase-boundary", gateId.slice("phase:".length));
  if (gateId.startsWith("question:")) return questionTarget(gateId, 0);
  if (gateId.startsWith("failed:")) return pauseSpec("stage-failed", gateId.slice("failed:".length));
  if (gateId === "delivery-failed") return pauseSpec("delivery-failed");
  throw new Error(`Gate ${gateId} is not a pause`);
}

function questionTarget(gateId: string, revision: number): PauseSpec {
  const match = /^question:([a-z0-9]+(?:-[a-z0-9]+)*)@([1-9][0-9]*)$/.exec(gateId);
  if (!match?.[1] || !match[2]) throw new Error(`Gate ${gateId} is not a pause`);
  return pauseSpec("question", match[1], revision, Number(match[2]));
}

/** Opens the process pauses a scope turned on. Each one stays pending until its own answer. */
export function openPauses(input: {
  planApproval: boolean;
  summaryConfirmation: boolean;
  stageApproval: boolean;
  stageId: string;
}): PauseState {
  const pending: PauseSpec[] = [];
  if (input.planApproval) pending.push(pauseSpec("plan-approval"));
  if (input.summaryConfirmation) pending.push(pauseSpec("summary-confirmation", input.stageId));
  if (input.stageApproval) pending.push(pauseSpec("stage-approval", input.stageId));
  return { pending, answered: [] };
}

/** Records the answer for one open pause and leaves every other pause open. */
export function answerPause(state: PauseState, gateId: string, answer: string): PauseState {
  const target = resumeTarget(gateId);
  const open = state.pending.find((pause) => pause.gateId === gateId);
  if (!open) {
    throw new Error(`Gate ${gateId} is not open`);
  }
  if (open.eventName !== target.eventName || open.kind !== target.kind) {
    throw new Error(`Gate ${gateId} resumes on ${target.eventName}`);
  }
  if (answer.trim().length === 0) {
    throw new Error(`Gate ${gateId} needs an answer`);
  }
  return {
    pending: state.pending.filter((pause) => pause.gateId !== gateId),
    answered: [...state.answered, { gateId, answer }],
  };
}

/**
 * Scope frontmatter for the three process pauses, and whether support agents join a stage.
 * Stage approval stays on when the key is absent; collaborators stay off, so a stage runs with its lead agent only.
 */
export function scopeCeremony(scopeBody: string): {
  learnings: boolean;
  summaryConfirmation: boolean;
  planApproval: boolean;
  stageApproval: boolean;
  collaborators: boolean;
} {
  return {
    learnings: scopeFlag(scopeBody, "learnings", "throw"),
    summaryConfirmation: scopeFlag(scopeBody, "summary_confirmation", "throw"),
    planApproval: scopeFlag(scopeBody, "plan_approval", "throw"),
    stageApproval: scopeFlag(scopeBody, "stage_approval", true),
    collaborators: scopeFlag(scopeBody, "collaborators", false),
  };
}

function scopeFlag(scopeBody: string, key: string, absent: boolean | "throw"): boolean {
  const value = scalar(frontmatterText(scopeBody), key);
  if (value === "on") return true;
  if (value === "off") return false;
  if (value === undefined && absent !== "throw") return absent;
  throw new Error(`Scope ${key.replaceAll("_", " ")} must be on or off`);
}

function requireStage(stageId: string | undefined, kind: PauseKind): string {
  if (!stageId || !stageIdPattern.test(stageId)) {
    throw new Error(`Pause ${kind} needs a stage id`);
  }
  return stageId;
}

function frontmatterText(body: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const text = match?.[1];
  if (text === undefined) {
    throw new Error("Missing frontmatter");
  }
  return text;
}

function scalar(text: string, key: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const field = new RegExp(`^${key}:\\s*(.*)$`).exec(line);
    if (!field) continue;
    const value = (field[1] ?? "").trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}
