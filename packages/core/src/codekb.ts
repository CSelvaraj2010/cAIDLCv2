import { z } from "zod";

/** The nine documents reverse engineering publishes for one repository. */
export const codekbSlugs = [
  "business-overview",
  "architecture",
  "code-structure",
  "api-documentation",
  "component-inventory",
  "technology-stack",
  "dependencies",
  "code-quality-assessment",
  "reverse-engineering-timestamp",
] as const;

export const codekbSlugSchema = z.enum(codekbSlugs);

export type CodekbSlug = z.infer<typeof codekbSlugSchema>;

/** A repository name is a single path segment. It is not a git remote. */
export const codekbRepoSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const codekbDocumentSchema = z.object({
  slug: codekbSlugSchema,
  body: z.string().min(1),
});

export type CodekbDocument = z.infer<typeof codekbDocumentSchema>;

/** One published set. The documents are replaced together. */
export const codekbStoreSchema = z
  .object({
    spaceId: z.string().uuid(),
    repo: codekbRepoSchema,
    generation: z.number().int().positive(),
    intentId: z.string().uuid(),
    executionId: z.string().min(1),
    stageInstanceId: z.string().min(1),
    documents: z.array(codekbDocumentSchema).length(codekbSlugs.length),
  })
  .superRefine((value, ctx) => {
    const slugs = new Set(value.documents.map((document) => document.slug));
    if (slugs.size !== codekbSlugs.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A code knowledge base is the nine documents together",
      });
    }
  });

export type CodekbStore = z.infer<typeof codekbStoreSchema>;

export const codekbStageSchema = z.object({
  intentId: z.string().uuid(),
  repo: codekbRepoSchema,
  slug: codekbSlugSchema,
  body: z.string().min(1),
});

export type CodekbStage = z.infer<typeof codekbStageSchema>;

export const codekbPublishSchema = z.object({
  spaceId: z.string().uuid(),
  intentId: z.string().uuid(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
});

export type CodekbPublish = z.infer<typeof codekbPublishSchema>;

export const codekbPublicationSchema = z.object({
  repo: codekbRepoSchema,
  generation: z.number().int().positive(),
});

export type CodekbPublication = z.infer<typeof codekbPublicationSchema>;

export const codekbListingSchema = z.object({
  repo: codekbRepoSchema,
  generation: z.number().int().positive(),
});

export type CodekbListing = z.infer<typeof codekbListingSchema>;

export interface Codekb {
  migrate(): Promise<void>;
  /** One candidate file for this intent. It does not change the shared store. */
  stage(input: CodekbStage): Promise<void>;
  get(spaceId: string, repo: string): Promise<CodekbStore | undefined>;
  list(spaceId: string): Promise<CodekbListing[]>;
  /**
   * Replace the shared store for each repository whose candidate is the complete nine.
   * An unchanged document stays as stored. A changed document is replaced beside it.
   * An incomplete candidate stays staged and is omitted from the result.
   */
  publish(input: CodekbPublish): Promise<CodekbPublication[]>;
}

/**
 * A complete candidate keeps each unchanged stored body and replaces only the bodies that differ.
 * An incomplete candidate does not replace the shared set.
 */
export function focusCodekb(
  stored: readonly CodekbDocument[],
  staged: readonly CodekbDocument[],
):
  | { complete: false }
  | { complete: true; changed: boolean; documents: { slug: CodekbSlug; body: string; changed: boolean }[] } {
  const stagedBy = new Map(staged.map((document) => [document.slug, document.body]));
  if (stagedBy.size !== codekbSlugs.length || !codekbSlugs.every((slug) => stagedBy.has(slug))) {
    return { complete: false };
  }
  const storedBy = new Map(stored.map((document) => [document.slug, document.body]));
  let changed = false;
  const documents = codekbSlugs.map((slug) => {
    const next = stagedBy.get(slug) ?? "";
    const previous = storedBy.get(slug);
    if (previous !== undefined && previous === next) {
      return { slug, body: previous, changed: false as const };
    }
    changed = true;
    return { slug, body: next, changed: true as const };
  });
  return { complete: true, changed, documents };
}
