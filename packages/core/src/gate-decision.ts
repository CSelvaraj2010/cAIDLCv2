import { z } from "zod";
import type { PauseKind } from "./pause.js";

/** AI-DLC's revision cap: a stage can be sent back for changes this many times. */
export const MAX_REVISIONS = 3;

export const gateDecisions = ["approve", "request-changes", "accept-as-is", "skip-to", "retry", "skip", "autonomous", "gated", "abort"] as const;
export type GateDecisionKind = (typeof gateDecisions)[number];

const stageIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A person's structured answer to a gate.
 * - approve: the work stands; carry on. Plan approval may carry notes for every stage.
 * - request-changes: run the stage again with this feedback (revision N of 3).
 * - accept-as-is: carry on although changes were asked for or a check failed; recorded as such.
 * - skip-to: carry on from a later stage; the stages between are skipped.
 * - retry: a stage failed; run it again as its next attempt (shares the revision cap).
 * - skip: a stage failed; mark it skipped and carry on with the next stage.
 * - autonomous / gated: after the walking skeleton (ADR 0005), lanes continue on their own, or a gate opens
 *   after every batch. retry and skip also answer a lane halt; abort stops the run there.
 */
export const gateDecisionSchema = z
  .object({
    decision: z.enum(gateDecisions),
    feedback: z.string().trim().max(4000).optional(),
    skipTo: z.string().regex(stageIdPattern).optional(),
    /** Reshape (slice 21): stages not yet run that approving the plan turns off. */
    skipStages: z.array(z.string().regex(stageIdPattern)).max(50).optional(),
  })
  .superRefine((value, context) => {
    if (value.decision === "request-changes" && !value.feedback) {
      context.addIssue({ code: "custom", path: ["feedback"], message: "Say what should change." });
    }
    if (value.decision === "skip-to" && !value.skipTo) {
      context.addIssue({ code: "custom", path: ["skipTo"], message: "Pick the stage to continue from." });
    }
  });

export type GateDecision = z.infer<typeof gateDecisionSchema>;

/** What a gate offers, given its kind, its revision, and the stages still ahead. */
export function gateOptions(input: {
  kind: PauseKind;
  revision: number;
  laterStages: string[];
}): GateDecisionKind[] {
  if (input.kind === "plan-approval") {
    return input.laterStages.length > 1 ? ["approve", "skip-to"] : ["approve"];
  }
  if (input.kind === "summary-confirmation") {
    return input.revision < MAX_REVISIONS ? ["approve", "request-changes"] : ["approve", "accept-as-is"];
  }
  if (input.kind === "stage-approval") {
    const options: GateDecisionKind[] = ["approve"];
    if (input.revision < MAX_REVISIONS) options.push("request-changes");
    if (input.revision > 0) options.push("accept-as-is");
    if (input.laterStages.length > 0) options.push("skip-to");
    return options;
  }
  if (input.kind === "delivery-failed") {
    // Retry opens the pull requests again; skip finishes the run without them.
    return input.revision < MAX_REVISIONS ? ["retry", "skip"] : ["skip"];
  }
  if (input.kind === "stage-failed") {
    // Cancel is the run's own action (Cancel run), not a gate decision.
    return input.revision < MAX_REVISIONS ? ["retry", "skip"] : ["skip"];
  }
  // Request changes (slice 37, as the sample): the lanes just integrated run again with the feedback.
  if (input.kind === "lane-skeleton") return ["autonomous", "gated", "request-changes", "abort"];
  if (input.kind === "lane-batch") return ["approve", "request-changes", "abort"];
  // A failed lane halts new starts (ADR 0005): retry the failed lanes, skip them (and what depends on them), or abort.
  if (input.kind === "lane-halt") return ["retry", "skip", "abort"];
  if (input.kind === "question") {
    // Answered with the question modes, not a decision; approve carries the answers.
    return ["approve"];
  }
  if (input.kind === "phase-boundary") {
    // The check failed: a person sends the closing stage back, or carries on with the findings recorded.
    return input.revision < MAX_REVISIONS ? ["request-changes", "accept-as-is"] : ["accept-as-is"];
  }
  return ["approve"];
}

/** The answer text kept on the gate row and shown in history. */
export function decisionText(decision: GateDecision): string {
  switch (decision.decision) {
    case "approve":
      return decision.feedback ? `Approved. ${decision.feedback}` : "Approved. Proceed.";
    case "request-changes":
      return `Changes requested: ${decision.feedback ?? ""}`.trim();
    case "accept-as-is":
      return decision.feedback ? `Accepted as-is. ${decision.feedback}` : "Accepted as-is.";
    case "skip-to":
      return `Skip to ${decision.skipTo}.${decision.feedback ? ` ${decision.feedback}` : ""}`;
    case "retry":
      return decision.feedback ? `Retry. ${decision.feedback}` : "Retry the stage.";
    case "skip":
      return decision.feedback ? `Skip the failed stage. ${decision.feedback}` : "Skip the failed stage.";
    case "autonomous":
      return decision.feedback ? `Continue autonomously. ${decision.feedback}` : "Continue autonomously.";
    case "gated":
      return decision.feedback ? `Gate every batch. ${decision.feedback}` : "Gate every batch.";
    case "abort":
      return decision.feedback ? `Abort. ${decision.feedback}` : "Abort the run.";
  }
}

/** A gate answer as the engine receives it. Free text alone (the CLI, older runs) means approve. */
export function decisionOf(answer: { text: string; decision?: GateDecision } | undefined): GateDecision {
  return answer?.decision ?? { decision: "approve", feedback: undefined };
}

/** The revision a gate id belongs to: `approve:build-and-test#r2` is revision 2. */
export function gateRevision(gateId: string): number {
  const match = /#r(\d+)$/.exec(gateId);
  return match ? Number(match[1]) : 0;
}

/** A gate id without its revision suffix. */
export function baseGateId(gateId: string): string {
  return gateId.replace(/#r\d+$/, "");
}
