import path from "node:path";
import { z } from "zod";

const refPattern = /^(?!.*\.\.)(?!.*\/\/)(?!\/)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/;

/** Where a repository lives. local is a git repository on the worker host (tests and single-host use). */
export const repositoryHosts = ["local", "github", "azure-devops"] as const;

export type RepositoryHost = (typeof repositoryHosts)[number];

export const repositoryHostSchema = z.enum(repositoryHosts);

const GITHUB_URL = /^https:\/\/([A-Za-z0-9.-]+)\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;

/** owner and repository from a GitHub HTTPS URL; the API lives at api.github.com or <host>/api/v3. */
export function githubRepository(url: string): { owner: string; repo: string; apiBase: string } | null {
  const match = GITHUB_URL.exec(url);
  if (!match) return null;
  const [, host, owner, repo] = match as unknown as [string, string, string, string];
  return { owner, repo, apiBase: host === "github.com" ? "https://api.github.com" : `https://${host}/api/v3` };
}

const AZURE_URL = /^https:\/\/dev\.azure\.com\/([A-Za-z0-9_.-]+)\/([^/?#]+)\/_git\/([^/?#]+?)\/?$/;
const AZURE_LEGACY_URL = /^https:\/\/([A-Za-z0-9-]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/?#]+)\/_git\/([^/?#]+?)\/?$/;

/**
 * organization, project and repository from an Azure DevOps HTTPS clone URL (dev.azure.com or the older
 * <org>.visualstudio.com form). The portal's clone URL carries the organization as a user name
 * (https://org@dev.azure.com/...); that name is not a secret and is dropped.
 */
export function azureDevOpsRepository(url: string): { organization: string; project: string; repo: string; apiBase: string; webBase: string } | null {
  const bare = url.replace(/^https:\/\/[^@/:]+@/, "https://");
  const match = AZURE_URL.exec(bare) ?? AZURE_LEGACY_URL.exec(bare);
  if (!match) return null;
  const [, organization, project, repo] = match as unknown as [string, string, string, string];
  const apiBase = `https://dev.azure.com/${organization}`;
  return {
    organization,
    project: decodeURIComponent(project),
    repo: decodeURIComponent(repo),
    apiBase,
    webBase: `${apiBase}/${project}/_git/${repo}`,
  };
}

/** The clone URL to store: no user name, and never a password. */
export function normalizeRepositoryUrl(host: RepositoryHost, url: string): string {
  if (host !== "azure-devops") return url;
  return /^https:\/\/[^@/:]+@/.test(url) ? url.replace(/^https:\/\/[^@/:]+@/, "https://") : url;
}

/**
 * The repository a space's intents work on (ADR 0003). A local url is an absolute path on the worker
 * host; a GitHub or Azure DevOps url is its HTTPS clone URL, with no credentials in it.
 */
export const repositoryBindingSchema = z
  .object({
    name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/),
    url: z.string().min(1).max(500),
    baseBranch: z.string().regex(refPattern),
    host: repositoryHostSchema.default("local"),
  })
  .superRefine((value, context) => {
    if (value.host === "local" && (/^[a-z][a-z0-9+.-]*:\/\//i.test(value.url) || !path.isAbsolute(value.url))) {
      context.addIssue({ code: "custom", path: ["url"], message: "A local repository must be an absolute path on the worker host" });
    }
    if (value.host === "github") {
      if (/@/.test(value.url.replace(/^https:\/\//, "").split("/")[0] ?? "")) {
        context.addIssue({ code: "custom", path: ["url"], message: "Put the token in Space settings, not in the URL" });
      } else if (!githubRepository(value.url)) {
        context.addIssue({ code: "custom", path: ["url"], message: "Use the repository's HTTPS URL, like https://github.com/owner/repo" });
      }
    }
    if (value.host === "azure-devops") {
      if (/^https:\/\/[^/]*@/.test(value.url)) {
        context.addIssue({ code: "custom", path: ["url"], message: "Store the clone URL without a user name; the token goes in Space settings" });
      } else if (!azureDevOpsRepository(value.url)) {
        context.addIssue({
          code: "custom",
          path: ["url"],
          message: "Use the repository's HTTPS clone URL, like https://dev.azure.com/org/project/_git/repo",
        });
      }
    }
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

/**
 * Repository directories (slice 41, as the sample): a sparse checkout. One repo-relative directory per entry, like
 * `services/api`; a trailing slash is fine; no absolute paths, `./` prefixes, `..`, or globs. Agents see and change
 * only these directories; the full history is still cloned.
 */
export const repositoryDirectorySchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\\/g, "/").replace(/\/+$/, ""))
  .pipe(
    z
      .string()
      .min(1, "A directory cannot be empty")
      .max(300)
      .refine((value) => !value.startsWith("/") && !/^[A-Za-z]:/.test(value), "Use a path inside the repository, not an absolute one")
      .refine((value) => !value.startsWith("./") && value !== ".", "Leave out the ./ prefix")
      .refine((value) => !value.split("/").includes(".."), "A directory cannot contain ..")
      .refine((value) => !/[*?[\]!]/.test(value), "Globs are not supported; name the directory"),
  );

export const repositoryDirectoriesSchema = z
  .array(repositoryDirectorySchema)
  .max(50)
  .transform((dirs) => [...new Set(dirs)]);

/** One repository's choices for an intent (slice 41): its base branch, and the directories to check out. */
export const intentRepositorySchema = z.object({
  name: z.string().min(1).max(200),
  /** Absent: the binding's base branch. */
  baseBranch: z.string().regex(refPattern).optional(),
  directories: repositoryDirectoriesSchema.default([]),
});

export type IntentRepository = z.infer<typeof intentRepositorySchema>;
