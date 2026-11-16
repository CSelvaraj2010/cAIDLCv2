import { z } from "zod";
import type { LearningCandidate, LearningProposal, PracticeAppend } from "./learning.js";

/** The three practice files a space shares. Load order is org, then team, then project. */
export const memoryFiles = ["org.md", "team.md", "project.md"] as const;

export const memoryFileSchema = z.enum(memoryFiles);

export type MemoryFile = z.infer<typeof memoryFileSchema>;

/** team.md and project.md are the files a stage may replace. org.md stays the framework default. */
export const memoryWriteFiles = ["team.md", "project.md"] as const;

export const memoryWriteFileSchema = z.enum(memoryWriteFiles);

export type MemoryWriteFile = z.infer<typeof memoryWriteFileSchema>;

export const memoryDocumentSchema = z.object({
  spaceId: z.string().uuid(),
  file: memoryFileSchema,
  body: z.string().min(1),
  /** Null on a file that still has its seed. A stage write fills all three. */
  intentId: z.string().uuid().nullable(),
  executionId: z.string().min(1).nullable(),
  stageInstanceId: z.string().min(1).nullable(),
});

export type MemoryDocument = z.infer<typeof memoryDocumentSchema>;

export const memoryWriteSchema = memoryDocumentSchema.extend({
  file: memoryWriteFileSchema,
  intentId: z.string().uuid(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
});

export type MemoryWrite = z.infer<typeof memoryWriteSchema>;

export const memoryListingSchema = z.object({
  file: memoryFileSchema,
});

export type MemoryListing = z.infer<typeof memoryListingSchema>;

/** Catalog stage slug. The diary key is this slug, not a filesystem path. */
export const diaryStageIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64);

export const diaryHeadings = ["Interpretations", "Deviations", "Tradeoffs", "Open questions"] as const;

export const diarySchema = z.object({
  intentId: z.string().uuid(),
  stageId: diaryStageIdSchema,
  body: z.string().min(1),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
});

export type Diary = z.infer<typeof diarySchema>;

export const diaryWriteSchema = diarySchema;

export type DiaryWrite = z.infer<typeof diaryWriteSchema>;

export const diaryListingSchema = z.object({
  stageId: diaryStageIdSchema,
});

export type DiaryListing = z.infer<typeof diaryListingSchema>;

export interface Memory {
  migrate(): Promise<void>;
  /** Inserts any missing seed file. A file a stage already replaced stays. */
  ensure(spaceId: string): Promise<void>;
  list(spaceId: string): Promise<MemoryListing[]>;
  get(spaceId: string, file: MemoryFile): Promise<MemoryDocument | undefined>;
  /** Replaces team.md or project.md. org.md and the other file stay. */
  record(input: MemoryWrite): Promise<void>;
  listDiaries(intentId: string): Promise<DiaryListing[]>;
  getDiary(intentId: string, stageId: string): Promise<Diary | undefined>;
  /** Replaces this intent's diary for one stage. Other stages stay. */
  recordDiary(input: DiaryWrite): Promise<void>;
  /** One correction the person stated. The same text on this stage instance stays the first record. */
  proposeLearning(input: LearningProposal): Promise<LearningCandidate>;
  learningCandidates(executionId: string, stageInstanceId: string): Promise<LearningCandidate[]>;
  /**
   * Append one practice line to team.md or project.md.
   * The same learning marker is left as it was. org.md is not a destination.
   */
  appendPractice(input: PracticeAppend): Promise<{ appended: boolean }>;
  /** Inserts pinned template bodies. A template already stored for that id stays. */
  ensureTemplates(spaceId: string, templates: readonly { id: string; body: string }[]): Promise<void>;
  templates(spaceId: string): Promise<{ id: string; body: string }[]>;
}
