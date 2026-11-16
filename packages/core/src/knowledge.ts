import { z } from "zod";

/** A markdown path inside the space. It is not a file on the sandbox. */
export const knowledgePathSchema = z
  .string()
  .regex(/^([A-Za-z0-9][A-Za-z0-9._-]*\/)*[A-Za-z0-9][A-Za-z0-9._-]*\.md$/)
  .max(256);

export const knowledgeWriteSchema = z.object({
  spaceId: z.string().uuid(),
  path: knowledgePathSchema,
  body: z.string().min(1),
  intentId: z.string().uuid(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
});

export type KnowledgeWrite = z.infer<typeof knowledgeWriteSchema>;

export const knowledgeDocumentSchema = knowledgeWriteSchema;

export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;

export const knowledgeListingSchema = z.object({
  path: knowledgePathSchema,
});

export type KnowledgeListing = z.infer<typeof knowledgeListingSchema>;

export interface DomainKnowledge {
  migrate(): Promise<void>;
  list(spaceId: string): Promise<KnowledgeListing[]>;
  get(spaceId: string, path: string): Promise<KnowledgeDocument | undefined>;
  /** Replaces the document at this path. Other documents in the space stay. */
  record(input: KnowledgeWrite): Promise<void>;
}
