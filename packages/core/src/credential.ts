import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";

/**
 * Credentials (slice 19). A key is stored at one of three levels and a run uses the first one it finds:
 * the member who started it (personal), then the space, then the platform: one a platform admin stored
 * (slice 31), else the worker's environment.
 * Values are encrypted at rest with AES-256-GCM under CAIDLC_SECRET_KEY. No value is ever returned to a
 * browser: listings carry the last four characters and who set it. Values never reach a stage's prompt,
 * a step result, or a log; the stage command gets the model key in its environment only.
 */

export const credentialKinds = ["anthropic", "openai", "github", "azure-devops", "linear", "jira"] as const;
export type CredentialKind = (typeof credentialKinds)[number];

export const credentialLevels = ["personal", "space", "platform"] as const;
export type CredentialLevel = (typeof credentialLevels)[number];

export const credentialKindSchema = z.enum(credentialKinds);

/** What each kind is for, and the non-secret fields it carries. */
export const credentialInfo: Record<CredentialKind, { label: string; usedBy: string; fields: readonly string[] }> = {
  anthropic: { label: "Anthropic API key", usedBy: "the claude and opencode CLIs, reviewers, and Compose with AI", fields: [] },
  openai: { label: "OpenAI API key", usedBy: "the codex CLI", fields: [] },
  github: { label: "GitHub token", usedBy: "cloning, pushing and pull requests on a GitHub repository", fields: [] },
  "azure-devops": { label: "Azure DevOps PAT", usedBy: "cloning, pushing and pull requests on an Azure DevOps repository", fields: ["organization"] },
  linear: { label: "Linear API key", usedBy: "Intake from Linear teams, delivery comments, and closing issues on merge", fields: [] },
  jira: { label: "Jira API token", usedBy: "Intake from a Jira Cloud project and its delivery comments", fields: ["site", "email"] },
};

/** A stored credential as a browser may see it: never the value. */
export const credentialListingSchema = z.object({
  kind: credentialKindSchema,
  level: z.enum(credentialLevels),
  /** The space or person it belongs to; null at platform level. */
  ownerId: z.string().nullable(),
  last4: z.string().max(4),
  meta: z.record(z.string(), z.string()),
  setBy: z.string().nullable(),
  updatedAt: z.string().datetime(),
});

export type CredentialListing = z.infer<typeof credentialListingSchema>;

/** The owner id a platform-level credential is stored under. */
export const PLATFORM_OWNER = "platform";

export interface CredentialStore {
  migrate(): Promise<void>;
  /** Encrypts and stores a value, replacing any at the same level and owner. Platform level uses PLATFORM_OWNER. */
  set(input: { kind: CredentialKind; level: CredentialLevel; ownerId: string; value: string; meta?: Record<string, string>; setBy: string }): Promise<CredentialListing>;
  remove(input: { kind: CredentialKind; level: CredentialLevel; ownerId: string }): Promise<void>;
  /** Listings for a space and one person, and the platform's: values are never included. */
  list(input: { spaceId: string; personId: string | null }): Promise<CredentialListing[]>;
  /** The platform-level listings only (Platform settings). */
  listPlatform(): Promise<CredentialListing[]>;
  /**
   * The value a run uses: personal, then space, then the one a platform admin stored. Undefined means fall
   * back to the worker's environment.
   */
  resolve(input: { kind: CredentialKind; spaceId: string; personId: string | null }): Promise<{ value: string; level: CredentialLevel; meta: Record<string, string> } | undefined>;
}

/** The 32-byte key from CAIDLC_SECRET_KEY (any string of 32+ characters, hashed to a key). */
export function secretKey(raw: string | undefined): Buffer {
  if (!raw || raw.length < 32) {
    throw new Error("CAIDLC_SECRET_KEY (at least 32 characters) is required to store credentials");
  }
  return createHash("sha256").update(raw, "utf8").digest();
}

/** AES-256-GCM. The output is base64url of iv (12) | tag (16) | ciphertext. */
export function sealSecret(value: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function openSecret(sealed: string, key: Buffer): string {
  const raw = Buffer.from(sealed, "base64url");
  if (raw.length < 29) throw new Error("A stored credential is unreadable");
  const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/** A credential value as entered: trimmed, one line, of a sane length. */
export const credentialValueSchema = z
  .string()
  .trim()
  .min(8, "That is too short to be a key")
  .max(4000)
  .refine((value) => !/[\r\n]/.test(value), "A key is one line");

/** The platform credential the worker's environment holds for a kind, if any. */
export function platformCredential(kind: CredentialKind, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const name = platformEnv[kind];
  const value = name ? env[name] : undefined;
  return value && value.length > 0 ? value : undefined;
}

/** The environment variable that sets each kind at platform level. */
export const platformEnv: Record<CredentialKind, string> = {
  anthropic: "CAIDLC_MODEL_TOKEN",
  openai: "CAIDLC_OPENAI_TOKEN",
  github: "CAIDLC_GITHUB_TOKEN",
  "azure-devops": "CAIDLC_AZURE_DEVOPS_TOKEN",
  linear: "CAIDLC_LINEAR_TOKEN",
  jira: "CAIDLC_JIRA_TOKEN",
};
