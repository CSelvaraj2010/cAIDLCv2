import { z } from "zod";
import { intentTrackerSchema } from "./tracker.js";
import { MAX_ATTACHMENTS, attachmentSchema, depthSchema, testStrategySchema } from "./draft.js";
import { questionAnswerSchema } from "./question.js";
import { gateDecisionSchema } from "./gate-decision.js";
import { workflowPinSchema } from "./catalog.js";
import { imageRefSchema } from "./tenant-settings.js";
import { cliIdSchema, modelIdPattern } from "./space.js";
import { intentRepositorySchema } from "./repository.js";

export const eventTypes = ["user", "assistant", "tool_call", "tool_result", "artifact", "plan"] as const;

export const eventTypeSchema = z.enum(eventTypes);

export type EventType = z.infer<typeof eventTypeSchema>;

export const eventSchema = z.object({
  sessionId: z.string().uuid(),
  seq: z.number().int().positive(),
  at: z.string().datetime(),
  type: eventTypeSchema,
  payload: z.unknown(),
});

export type Event = z.infer<typeof eventSchema>;

const restartStageIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A restart of an earlier run from one of its stages (ADR 0008). The new run carries the stages before
 * fromStage, runs fromStage onward with the guidance, and uses revised answers in place of the old ones.
 */
export const restartSchema = z.object({
  of: z.string().min(1).max(200),
  fromStage: z.string().regex(restartStageIdPattern),
  guidance: z.string().trim().min(1).max(4000),
  revisedAnswers: z
    .array(z.object({ stageId: z.string().regex(restartStageIdPattern), text: z.string().min(1).max(2000), answer: z.string().trim().min(1).max(4000) }))
    .max(20)
    .default([]),
});

export type Restart = z.infer<typeof restartSchema>;

/**
 * A lane run's input (ADR 0005, slice 32): one unit's per-unit stages, run on the lane engine. Its records go
 * to the parent run's execution. The parent hands over what its own steps decided, so a lane repeats none of them.
 */
/** One repository's branch for a lane. */
const laneBranchSchema = z.object({
  repository: z.string(),
  url: z.string(),
  base: z.string(),
  name: z.string(),
  host: z.string(),
  /** The intent's repository directories (slice 41): the lane checks out only these. */
  directories: z.array(z.string()).default([]),
});

export const laneInputSchema = z.object({
  parentRunId: z.string().min(1),
  laneId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().max(300).default(""),
  wave: z.number().int().positive(),
  /** 1 for a lane's first run; a retry after halt-and-ask is the next (slice 33). */
  attempt: z.number().int().positive().default(1),
  /** The lane's branch, made from `base` (the intent branch once it exists). Null without a repository. */
  branch: laneBranchSchema
    .extend({
      /** The lane's branch in each further repository of the space (slice 42). */
      extras: z.array(laneBranchSchema).default([]),
    })
    .nullable(),
  stages: z
    .array(z.object({ stageId: z.string().min(1), phaseId: z.string().min(1), blockOwner: z.string().min(1), blockVersion: z.number().int().positive() }))
    .min(1),
  /** The parent's pin-workflow and scope-ceremony results. */
  pinned: z.record(z.string(), z.unknown()),
  ceremony: z.record(z.string(), z.unknown()),
  ruleRefs: z.array(z.object({ layer: z.string(), ruleId: z.string() })).default([]),
  /** What a person asked to change at the skeleton or batch gate (slice 37): the lane revises its integrated work. */
  feedback: z.string().max(4000).nullable().default(null),
});

export type LaneInput = z.infer<typeof laneInputSchema>;

export const intentInputSchema = z.object({
  sessionId: z.string().uuid(),
  text: z.string().min(1),
  scopeId: z.string().min(1).default("bugfix"),
  spaceId: z.string().uuid(),
  /** From the Compose screen (slice 16). Absent on CLI starts. */
  depth: depthSchema.optional(),
  testStrategy: testStrategySchema.optional(),
  /** Stages the scope runs that this intent turned off in the stage grid. */
  skipStages: z.array(z.string()).default([]),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS).default([]),
  /** The draft this run started from. */
  draftId: z.string().uuid().optional(),
  /** The member who started the run: their personal credentials come first (slice 19). Never a key. */
  startedBy: z.string().min(1).max(200).optional(),
  /** Started by the space's Auto-start toggle with its default scope, not from Compose (slice 20b). */
  autoStarted: z.boolean().optional(),
  /** Set when this run restarts an earlier run of the same intent from a stage (slice 21). */
  restart: restartSchema.optional(),
  /** The tracker issue this intent was accepted from in Intake (slice 27). */
  tracker: intentTrackerSchema.optional(),
  /** The workflow version this run walks (ADR 0004). Absent runs walk the baseline the worker imported. */
  workflow: workflowPinSchema.optional(),
  /** Set on a lane run (slice 32): the unit and stages it runs for its parent. */
  lane: laneInputSchema.optional(),
  /** The published toolchain image the space picked (slice 31). Absent, stages run in the standard image. */
  toolchain: z.object({ id: z.string().min(1).max(40), image: imageRefSchema }).optional(),
  /** Per-repository choices for this intent (slice 41): a base branch, and directories for a sparse checkout. */
  repositories: z.array(intentRepositorySchema).max(20).optional(),
  /** The CLI and model chosen for this intent in Compose (slice 39); absent, the run uses the space's recommended CLI. */
  agent: z.object({ cli: cliIdSchema, model: z.string().regex(modelIdPattern) }).optional(),
});

export type IntentInput = z.infer<typeof intentInputSchema>;

export const gateAnswerSchema = z.object({
  text: z.string().min(1),
  /** The structured decision. Absent on free-text answers (the CLI, older runs), which approve. */
  decision: gateDecisionSchema.optional(),
  /** A question gate's answers, in the mode the person chose. */
  questions: questionAnswerSchema.optional(),
  /** The member who answered (slice 33): recorded with the answer, as the autonomy choice needs. */
  by: z.object({ id: z.string().min(1).max(200), name: z.string().max(200) }).optional(),
});

export type GateAnswer = z.infer<typeof gateAnswerSchema>;

export const toolCallPayloadSchema = z.object({
  name: z.string().min(1),
  sandboxId: z.string().min(1),
  command: z.string().min(1),
});

export type ToolCallPayload = z.infer<typeof toolCallPayloadSchema>;

export const toolResultPayloadSchema = z.object({
  name: z.string().min(1),
  sandboxId: z.string().min(1),
  output: z.string(),
});

export type ToolResultPayload = z.infer<typeof toolResultPayloadSchema>;
