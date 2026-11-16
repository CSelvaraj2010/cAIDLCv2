import path from "node:path";
import { z } from "zod";

const refPattern = /^(?!.*\.\.)(?!.*\/\/)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;

/**
 * The repository a space's intents work on. Until hosted providers land (slice 24),
 * the url is an absolute path to a local git repository on the worker host.
 */
export const repositoryBindingSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
  url: z
    .string()
    .min(1)
    .refine((value) => !/^[a-z][a-z0-9+.-]*:\/\//i.test(value) && path.isAbsolute(value), {
      message: "The repository must be an absolute local path; hosted remotes arrive with the PR providers",
    }),
  baseBranch: z.string().regex(refPattern),
});

export type RepositoryBinding = z.infer<typeof repositoryBindingSchema>;

/** The engine's branch for one intent: `aidlc/<slug>-<run suffix>`, as the sample names it from the title. */
export function intentBranch(intentText: string, runId: string): string {
  const slug =
    intentText
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(" ")
      .filter((word) => word.length > 0)
      .slice(0, 6)
      .join("-")
      .slice(0, 48)
      .replace(/-+$/, "") || "intent";
  const suffix = runId.replace(/[^A-Za-z0-9]/g, "").slice(-6).toLowerCase() || "run";
  return `aidlc/${slug}-${suffix}`;
}

export type CheckpointOutcome = "succeeded" | "failed";

/**
 * A Conventional Commit for one stage exit, with the sample's trailers.
 * The summary's first line becomes the subject when it reads as one; otherwise the checkpoint form is used.
 */
export function checkpointMessage(input: {
  stageId: string;
  executionId: string;
  outcome: CheckpointOutcome;
  summary?: string;
  unitId?: string;
}): string {
  const firstLine = (input.summary ?? "").split(/\r?\n/).find((line) => line.trim().length > 0)?.trim() ?? "";
  const usable = firstLine.length > 0 && firstLine.length <= 72 && !/^(unit|file|depends|environment|tracker):/.test(firstLine);
  const subject =
    input.outcome === "failed"
      ? `chore(aidlc): checkpoint failed ${input.stageId} stage`
      : usable
        ? `chore(aidlc): ${input.stageId}: ${firstLine.replace(/[.\s]+$/, "")}`.slice(0, 100)
        : `chore(aidlc): checkpoint ${input.stageId} stage`;
  const trailers = [
    `AIDLC-Stage: ${input.stageId}`,
    ...(input.unitId ? [`AIDLC-Unit: ${input.unitId}`] : []),
    `AIDLC-Execution: ${input.executionId}`,
  ];
  return `${subject}\n\n${trailers.join("\n")}\n`;
}

export const branchRecordSchema = z.object({
  repository: z.string().min(1),
  name: z.string().regex(refPattern),
  base: z.string().regex(refPattern),
  /** The branch tip at delivery. Null when no stage changed a file. */
  head: z.string().regex(/^[0-9a-f]{40}$/).nullable(),
  /** Paths changed between the base and the head. */
  files: z.array(z.string().min(1)),
});

export type BranchRecord = z.infer<typeof branchRecordSchema>;
