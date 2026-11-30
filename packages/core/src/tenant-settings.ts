import { z } from "zod";
import { cliIdSchema, cliIds, modelIdPattern, type CliId } from "./space.js";

/**
 * Tenant settings (slice 31, per tenant since ADR 0010): what the tenant's spaces may use. A tenant admin edits
 * them; a space's own settings choose within them. Tenant keys live in the credential store, not here.
 */

/** The image every stage ran before toolchains existed. It holds the three CLIs, git, tsc and eslint. */
export const STANDARD_TOOLCHAIN_ID = "standard";

/** A Docker image reference: registry/name:tag or name@sha256:digest. */
export const imageRefSchema = z
  .string()
  .trim()
  .max(255)
  .regex(/^[a-z0-9]+(?:[._/:@-][a-z0-9]+)*$/i, "Use an image reference like registry.example.com/team/stage:1.2");

/**
 * A published toolchain image a space can pick for its stages. An image other than the standard one should be
 * built FROM caidlc-stage so the CLIs and the stage scripts are there.
 */
export const toolchainImageSchema = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and dashes").max(40),
  name: z.string().trim().min(1).max(80),
  image: imageRefSchema,
  description: z.string().trim().max(500).default(""),
});

export type ToolchainImage = z.infer<typeof toolchainImageSchema>;

/** The CLIs and models spaces may choose (Space settings > Agent). An empty model list allows any model id. */
export const agentPolicySchema = z
  .object({
    clis: z.array(cliIdSchema).min(1, "Offer at least one CLI"),
    models: z.array(z.string().regex(modelIdPattern)).max(50).default([]),
    /** The model each CLI runs by default in this tenant's spaces (slice 39); a space may override it per CLI. */
    defaultModels: z.partialRecord(cliIdSchema, z.string().regex(modelIdPattern)).optional(),
  })
  .superRefine((policy, context) => {
    if (new Set(policy.clis).size !== policy.clis.length) context.addIssue({ code: "custom", path: ["clis"], message: "A CLI appears twice" });
    if (new Set(policy.models).size !== policy.models.length) context.addIssue({ code: "custom", path: ["models"], message: "A model appears twice" });
  });

export type AgentPolicy = z.infer<typeof agentPolicySchema>;

export const tenantSettingsSchema = z
  .object({
    agents: agentPolicySchema,
    /** Toolchains besides the standard one. */
    toolchains: z.array(toolchainImageSchema).max(30).default([]),
    /** The toolchain a space uses when it has not picked one. */
    defaultToolchain: z.string().default(STANDARD_TOOLCHAIN_ID),
  })
  .superRefine((settings, context) => {
    const ids = settings.toolchains.map((toolchain) => toolchain.id);
    if (ids.includes(STANDARD_TOOLCHAIN_ID)) context.addIssue({ code: "custom", path: ["toolchains"], message: "standard is the built-in toolchain's id" });
    if (new Set(ids).size !== ids.length) context.addIssue({ code: "custom", path: ["toolchains"], message: "A toolchain id appears twice" });
    if (settings.defaultToolchain !== STANDARD_TOOLCHAIN_ID && !ids.includes(settings.defaultToolchain)) {
      context.addIssue({ code: "custom", path: ["defaultToolchain"], message: `No toolchain ${settings.defaultToolchain}` });
    }
  });

export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

/** Kiro stays out (docs/features.md), so the CLIs a fresh platform offers are the three a stage can run. */
export const defaultTenantSettings: TenantSettings = {
  agents: { clis: cliIds.filter((cli) => cli !== "kiro"), models: [], defaultModels: {} },
  toolchains: [],
  defaultToolchain: STANDARD_TOOLCHAIN_ID,
};

/** A stored value; anything missing or malformed is the default. */
export function parseTenantSettings(value: unknown): TenantSettings {
  const parsed = tenantSettingsSchema.safeParse(value);
  return parsed.success ? parsed.data : defaultTenantSettings;
}

/** Why a space's CLI and model are not offered, or null when they are. */
export function agentPolicyProblem(policy: AgentPolicy, choice: { cli: CliId; model: string }): string | null {
  if (!policy.clis.includes(choice.cli)) return `The platform does not offer the ${choice.cli} CLI. Offered: ${policy.clis.join(", ")}.`;
  if (policy.models.length > 0 && !policy.models.includes(choice.model)) {
    return `The platform does not offer the model ${choice.model}. Offered: ${policy.models.join(", ")}.`;
  }
  return null;
}

/** The toolchains a space can pick, the standard one first. */
export function toolchainsOf(settings: TenantSettings, standardImage: string): ToolchainImage[] {
  return [
    { id: STANDARD_TOOLCHAIN_ID, name: "Standard", image: standardImage, description: "Node 22 with the claude, codex and opencode CLIs, git, tsc and eslint." },
    ...settings.toolchains,
  ];
}

/** The toolchain a space runs: its own pick if the platform still publishes it, else the platform default. */
export function chooseToolchain(settings: TenantSettings, standardImage: string, picked: string | null): ToolchainImage {
  const all = toolchainsOf(settings, standardImage);
  return all.find((toolchain) => toolchain.id === picked) ?? all.find((toolchain) => toolchain.id === settings.defaultToolchain) ?? (all[0] as ToolchainImage);
}

export interface TenantSettingsStore {
  migrate(): Promise<void>;
  get(tenantId: string): Promise<TenantSettings>;
  /** The settings of the tenant a space belongs to. */
  forSpace(spaceId: string): Promise<TenantSettings>;
  save(tenantId: string, settings: TenantSettings, by: string): Promise<TenantSettings>;
}
