import { z } from "zod";

export const artifactWriteSchema = z.object({
  sessionId: z.string().uuid(),
  stage: z.string().min(1),
  body: z.string(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  artifactType: z.string().min(1).nullish(),
  title: z.string().nullish(),
  props: z.record(z.string(), z.string()).optional(),
});

export type ArtifactWrite = z.infer<typeof artifactWriteSchema>;

export const artifactSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  stage: z.string().min(1),
  version: z.number().int().positive(),
  body: z.string(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  createdAt: z.string().datetime(),
  supersededAt: z.string().datetime().nullable(),
  artifactType: z.string().min(1).nullable(),
  title: z.string().nullable(),
  props: z.record(z.string(), z.string()),
});

export type Artifact = z.infer<typeof artifactSchema>;

export const artifactEventPayloadSchema = z.object({
  artifactId: z.string().uuid(),
  stage: z.string().min(1),
  version: z.number().int().positive(),
});

export type ArtifactEventPayload = z.infer<typeof artifactEventPayloadSchema>;

export interface ArtifactStore {
  write(input: ArtifactWrite): Promise<Artifact>;
  get(id: string): Promise<Artifact | undefined>;
  /** Current head for one agent-chosen id. That id is the stage column. */
  currentByStage(sessionId: string, stage: string): Promise<Artifact | undefined>;
  /** Current heads. Pass artifactType to keep one methodology type. */
  listCurrent(sessionId: string, artifactType?: string): Promise<Artifact[]>;
  /**
   * Marks the current artifact of every stage not in keep as superseded, so it stops counting as current
   * (a restart, ADR 0008). Returns the stages retired. Stores without it cannot restart a run.
   */
  retireExcept?(sessionId: string, keep: readonly string[]): Promise<string[]>;
}
