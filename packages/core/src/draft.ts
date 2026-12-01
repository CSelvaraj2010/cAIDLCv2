import { z } from "zod";
import { cliIdSchema } from "./space.js";
import { intentRepositorySchema } from "./repository.js";
import { intentTrackerSchema, type IntentTracker } from "./tracker.js";

/**
 * A draft intent: what members compose before a run starts (ADR 0002). Starting it snapshots the prompt,
 * scope, depth, test strategy, stage choices, and attachments onto the run, as runtime settings are.
 * Depth and test strategy are upstream's per-intent settings (state-template **Depth** / **Test Strategy**).
 */

export const depthLevels = ["Minimal", "Standard", "Comprehensive"] as const;
export const depthSchema = z.enum(depthLevels);
export type Depth = z.infer<typeof depthSchema>;

export const testStrategySchema = z.enum(depthLevels);
export type TestStrategy = z.infer<typeof testStrategySchema>;

/** Attachments are text the stages read; binary files are refused. */
export const MAX_ATTACHMENTS = 5;
export const MAX_ATTACHMENT_BYTES = 256 * 1024;

export const attachmentSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._ -]*$/, "Use letters, digits, dots, dashes, underscores and spaces in attachment names"),
  body: z.string().max(MAX_ATTACHMENT_BYTES),
});

export type Attachment = z.infer<typeof attachmentSchema>;

export const draftStatuses = ["DRAFT", "STARTED", "DISCARDED"] as const;

export const draftSchema = z.object({
  id: z.string().uuid(),
  spaceId: z.string().uuid(),
  text: z.string().max(20_000),
  scopeId: z.string().min(1).nullable(),
  depth: depthSchema.nullable(),
  testStrategy: testStrategySchema.nullable(),
  /** Stages the scope runs that this intent turns off in the stage grid. */
  skipStages: z.array(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)),
  attachments: z.array(attachmentSchema).max(MAX_ATTACHMENTS),
  status: z.enum(draftStatuses),
  runId: z.string().nullable(),
  createdBy: z.string().nullable(),
  updatedAt: z.string().datetime(),
  /** The tracker issue this draft was accepted from in Intake (slice 27). */
  tracker: intentTrackerSchema.nullable().default(null),
  /** The agent CLI this intent runs (slice 39): chosen in Compose, never filled in for the person. */
  cli: cliIdSchema.nullable().default(null),
  /** Per-repository choices (slice 41): another base branch, and repository directories for a sparse checkout. */
  repositories: z.array(intentRepositorySchema).max(20).default([]),
  /**
   * What became of each file on the source issue (slice 44, as the sample's Files from the source issue): imported
   * as an attachment, or linked in the text and why. Retry import adds the ones still missing.
   */
  trackerFiles: z.array(z.object({ title: z.string().max(300), result: z.string().max(500) })).max(50).default([]),
});

export type Draft = z.infer<typeof draftSchema>;

export const draftUpdateSchema = draftSchema
  .pick({ text: true, scopeId: true, depth: true, testStrategy: true, skipStages: true, attachments: true, cli: true, repositories: true, tracker: true, trackerFiles: true })
  .partial();

export type DraftUpdate = z.infer<typeof draftUpdateSchema>;

export interface DraftStore {
  migrate(): Promise<void>;
  /** A seed fills the text and tracker of a draft accepted from Intake (slice 27). */
  create(
    spaceId: string,
    createdBy: string | null,
    seed?: { text: string; tracker: IntentTracker | null; attachments?: readonly Attachment[]; trackerFiles?: readonly { title: string; result: string }[] },
  ): Promise<Draft>;
  get(id: string): Promise<Draft | undefined>;
  /** Open drafts. Untouched empty drafts (never typed in) older than an hour are retired first (slice 37). */
  list(spaceId: string): Promise<Draft[]>;
  /** The person's newest untouched empty draft in the space, which New intent opens instead of another (slice 37). */
  emptyDraftOf?(spaceId: string, createdBy: string): Promise<Draft | undefined>;
  update(id: string, change: DraftUpdate): Promise<Draft>;
  markStarted(id: string, runId: string): Promise<void>;
  discard(id: string): Promise<void>;
}

/** A scope's `depth:` front matter, or Standard. */
export function scopeDepth(scopeBody: string): Depth {
  const text = /^---\r?\n([\s\S]*?)\r?\n---/.exec(scopeBody)?.[1] ?? "";
  const value = /^depth:\s*(\S+)\s*$/m.exec(text)?.[1];
  return depthSchema.safeParse(value).success ? (value as Depth) : "Standard";
}

/** What a draft must hold before it can start. */
export function draftProblems(
  draft: Pick<Draft, "text" | "scopeId" | "status" | "cli">,
  scopeStageCount: number,
  skipped: number,
): string[] {
  const problems: string[] = [];
  if (draft.status !== "DRAFT") problems.push("This draft has already started or was discarded.");
  if (draft.text.trim().length === 0) problems.push("Describe the intent.");
  if (!draft.scopeId) problems.push("Pick a scope.");
  else if (scopeStageCount - skipped <= 0) problems.push("Leave at least one stage on.");
  // As the sample: the person chooses the CLI for each intent; the space's recommendation is not chosen for them.
  if (!draft.cli) problems.push("Choose an agent CLI.");
  return problems;
}

/** The prompt section a stage reads its intent settings from. */
export function intentSettingsLines(input: { depth?: Depth | null; testStrategy?: TestStrategy | null; attachments?: readonly { name: string }[] }): string[] {
  const lines: string[] = [];
  if (input.depth) lines.push(`- Depth: ${input.depth}. Scale the thoroughness of this stage's artifacts to it.`);
  if (input.testStrategy) lines.push(`- Test Strategy: ${input.testStrategy}. Build and Test generates test instructions at this level.`);
  if (input.attachments && input.attachments.length > 0) {
    lines.push(
      `- The person attached ${input.attachments.length === 1 ? "a file" : `${input.attachments.length} files`} to this intent, in the workspace under \`${ATTACHMENTS_DIR}/\`: ${input.attachments
        .map((attachment) => `\`${attachment.name}\``)
        .join(", ")}. Read ${input.attachments.length === 1 ? "it" : "them"} before you write.`,
    );
  }
  return lines;
}

/** Where the engine places an intent's attachments in a stage's workspace (outside the checkout). */
export const ATTACHMENTS_DIR = ".caidlc/attachments";
