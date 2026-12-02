import { z } from "zod";
import type { RepositoryBinding } from "./repository.js";
import type { SpaceWorkflow } from "./catalog.js";
import { stageCommand } from "./stage-cli.js";

/** Headless CLIs the sample offers. This loop runs claude, codex, and opencode. kiro fails the run. */
export const cliIds = ["claude", "kiro", "opencode", "codex"] as const;

export const cliIdSchema = z.enum(cliIds);

export type CliId = z.infer<typeof cliIdSchema>;

/** Intent PR is one pull request for the run. PR per unit is one pull request for each unit. */
export const prStrategies = ["intent-pr", "pr-per-unit"] as const;

export const prStrategySchema = z.enum(prStrategies);

export type PrStrategy = z.infer<typeof prStrategySchema>;

/** One Work board toggle (ADR 0007): whether it is on, and the Owner who last set it. */
export const boardToggleSchema = z.object({
  on: z.boolean(),
  setBy: z.object({ id: z.string().min(1).max(200), name: z.string().min(1).max(200) }).nullable(),
});

export type BoardToggle = z.infer<typeof boardToggleSchema>;

export const boardToggles = ["autoStart", "autoApprovePlans"] as const;

export type BoardToggleId = (typeof boardToggles)[number];

/**
 * Work board automation (ADR 0007, slice 20b). Both toggles are off by default. Auto-start starts a new
 * intent with the space's default scope; auto-approve answers the plan approval gate and nothing else.
 */
export const boardAutomationSchema = z.object({
  autoStart: boardToggleSchema,
  autoApprovePlans: boardToggleSchema,
  /** The scope an auto-started intent runs. Auto-start cannot be on without one. */
  defaultScopeId: z.string().min(1).max(100).nullable(),
});

export type BoardAutomation = z.infer<typeof boardAutomationSchema>;

export const defaultBoardAutomation: BoardAutomation = {
  autoStart: { on: false, setBy: null },
  autoApprovePlans: { on: false, setBy: null },
  defaultScopeId: null,
};

/** Reads a stored automation value; anything missing or malformed is the off default. */
export function parseBoardAutomation(value: unknown): BoardAutomation {
  const parsed = boardAutomationSchema.safeParse(value);
  return parsed.success ? parsed.data : defaultBoardAutomation;
}

/** The runtime choices a space holds for runs that open after a change. */
export const runtimeSettingsSchema = z.object({
  /** The space's recommended CLI (slice 39): Compose marks it, Auto-start and CLI starts use it. */
  cli: cliIdSchema,
  /** The model for the recommended CLI. On a run's snapshot: the model the run uses. */
  model: z.string().min(1),
  /** Model override per CLI for this space (slice 39, as the sample); a CLI without one uses the tenant default. */
  models: z.partialRecord(cliIdSchema, z.string().min(1).max(128)).optional(),
  parkReleaseSeconds: z.number().int().min(0).max(2_147_483_647),
  parallelism: z.number().int().min(1).max(32),
  prStrategy: prStrategySchema,
  /** Copied into each run's settings snapshot when it opens; a later change leaves the run as it was. */
  automation: boardAutomationSchema.default(defaultBoardAutomation),
});

export type RuntimeSettings = z.infer<typeof runtimeSettingsSchema>;

/**
 * Defaults this loop can run.
 * A run copies them. The stage command reads the model from that copy.
 */
export const defaultRuntimeSettings = {
  cli: "claude",
  model: "claude-opus-5-5",
  parkReleaseSeconds: 300,
  parallelism: 1,
  prStrategy: "intent-pr",
  automation: defaultBoardAutomation,
} as const satisfies RuntimeSettings;

/** A model id safe to pass into the stage command. The harness accepts the same pattern. */
export const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

const harnessEnv = ["CAIDLC_MODEL_TOKEN", "CAIDLC_MODEL", "CAIDLC_MCP_URL", "CAIDLC_MCP_TOKEN", "CAIDLC_MCP_HOST"] as const;

/**
 * What this loop can run from a stored snapshot.
 * kiro and parallelism above 1 stay valid records and fail the run that opens with them.
 */
export function assertHonoredSettings(settings: RuntimeSettings): void {
  if (settings.cli === "kiro") {
    throw new Error(`CLI ${settings.cli} is not runnable in this loop`);
  }
  if (settings.cli !== "claude" && settings.cli !== "codex" && settings.cli !== "opencode") {
    throw new Error(`CLI ${settings.cli} is not runnable in this loop`);
  }
  // Parallelism 1 to 32 is honored by construction lanes (ADR 0005, slice 32); the schema bounds it.
  if (!modelIdPattern.test(settings.model)) {
    throw new Error("Model id is not runnable in this loop");
  }
}

/** The stage command for a snapshot CLI, and the env names that command may receive. */
export function stageHarness(cli: CliId, resume?: string): { command: string; env: readonly string[] } {
  assertHonoredSettings({ ...defaultRuntimeSettings, cli });
  if (cli === "kiro") {
    throw new Error("CLI kiro is not runnable in this loop");
  }
  return { command: stageCommand(cli, resume), env: harnessEnv };
}

/**
 * Env for one stage command. The database url is not a member of the allowlist.
 */
export function stageEnv(
  cli: CliId,
  values: { modelToken: string; model: string; mcpUrl: string; mcpToken: string },
  resume?: string,
): { command: string; env: Record<string, string> } {
  const harness = stageHarness(cli, resume);
  const env: Record<string, string> = {
    CAIDLC_MODEL_TOKEN: values.modelToken,
    CAIDLC_MODEL: values.model,
    CAIDLC_MCP_URL: values.mcpUrl,
    CAIDLC_MCP_TOKEN: values.mcpToken,
    CAIDLC_MCP_HOST: new URL(values.mcpUrl).hostname,
  };
  const allowed = new Set<string>(harness.env);
  for (const key of Object.keys(env)) {
    if (!allowed.has(key) || key === "DATABASE_URL") {
      throw new Error(`The stage command must not receive ${key}`);
    }
  }
  return { command: harness.command, env };
}

/** When a parked gate releases the stage session. A null snapshot keeps the original wait. */
export type SnapshotPark =
  | { when: "unspecified" }
  | { when: "immediate" }
  | { when: "after"; seconds: number };

export function snapshotPark(settings: RuntimeSettings | null): SnapshotPark {
  if (!settings) return { when: "unspecified" };
  if (settings.parkReleaseSeconds === 0) return { when: "immediate" };
  return { when: "after", seconds: settings.parkReleaseSeconds };
}

export const spaceSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  settings: runtimeSettingsSchema,
});

export type Space = z.infer<typeof spaceSchema>;

export const spaceCreateSchema = z.object({
  name: z.string().min(1),
  /** The tenant that owns it (ADR 0010). Absent, the default tenant. */
  tenantId: z.string().uuid().optional(),
  settings: runtimeSettingsSchema.optional(),
});

export type SpaceCreate = z.infer<typeof spaceCreateSchema>;

export interface SpaceStore {
  migrate(): Promise<void>;
  create(input: SpaceCreate): Promise<Space>;
  get(id: string): Promise<Space | undefined>;
  /**
   * Updates the live space.
   * Executions keep the snapshot copied when they opened.
   */
  saveSettings(id: string, settings: RuntimeSettings): Promise<Space>;
  /** The one space a start uses when the operator does not name one. */
  ensureDefault(): Promise<Space>;
  /** Binds a repository the space's intents work on: a new name adds one, a name it has replaces that one. */
  bindRepository(spaceId: string, binding: RepositoryBinding): Promise<RepositoryBinding>;
  /** The space's first repository. */
  repository(spaceId: string): Promise<RepositoryBinding | undefined>;
  /** Every repository the space binds, first added first (slice 42). Stores before it bind one. */
  repositories?(spaceId: string): Promise<RepositoryBinding[]>;
  removeRepository?(spaceId: string, name: string): Promise<boolean>;
  /** The space's deployment environments (slice 19). */
  environments?(spaceId: string): Promise<DeploymentEnvironment[]>;
  /** The workflow version the space's new intents walk (slice 30). Unset is the baseline. */
  workflow?(spaceId: string): Promise<SpaceWorkflow>;
  /** An attachment's text by its digest (slice 45), or undefined when the space holds none under it. */
  attachmentBody?(spaceId: string, digest: string): Promise<string | undefined>;
}

/** A deployment environment a space's Operation stages may target (Space settings > Environment). */
export const deploymentEnvironmentSchema = z.object({
  name: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Name environments with lowercase letters, digits and dashes"),
  url: z.string().trim().max(300).default(""),
  notes: z.string().trim().max(500).default(""),
  /** A protected environment is named as needing a person's approval before a stage deploys to it. */
  protected: z.boolean().default(false),
});

export type DeploymentEnvironment = z.infer<typeof deploymentEnvironmentSchema>;

export const deploymentEnvironmentsSchema = z
  .array(deploymentEnvironmentSchema)
  .max(10)
  .refine((list) => new Set(list.map((item) => item.name)).size === list.length, "Each environment needs its own name");

/** The prompt lines that tell a stage which environments the space has. */
export function environmentLines(environments: readonly DeploymentEnvironment[]): string[] {
  if (environments.length === 0) return [];
  return [
    `- The space deploys to ${environments.length === 1 ? "one environment" : `${environments.length} environments`}. Name the one a stage targets with \`environment: <name>\`.`,
    ...environments.map(
      (item) =>
        `  - ${item.name}${item.url ? ` (${item.url})` : ""}${item.protected ? ": protected, a person approves before anything deploys here" : ""}${item.notes ? `. ${item.notes}` : ""}`,
    ),
  ];
}

/** The model each CLI runs when neither the space nor its tenant names one (slice 39). */
export const builtinModels: Record<CliId, string> = {
  claude: "claude-opus-5-5",
  // OpenCode is given the Anthropic provider and prefixes the id itself (stage-cli).
  opencode: "claude-opus-5-5",
  codex: "gpt-5.5",
  kiro: "auto",
};

/**
 * The model a run on this CLI uses in this space (slice 39): the space's override for the CLI, then the tenant's
 * default for the CLI, then the built-in one. A space from before slice 39 has one legacy model, for its CLI.
 */
export function modelFor(settings: Pick<RuntimeSettings, "cli" | "model" | "models">, cli: CliId, tenantDefaults: Partial<Record<CliId, string>> = {}): string {
  // A space saved since slice 39 keeps its overrides in models; one from before still has only its legacy model.
  if (settings.models) return settings.models[cli] ?? tenantDefaults[cli] ?? builtinModels[cli];
  return (cli === settings.cli ? settings.model : undefined) ?? tenantDefaults[cli] ?? builtinModels[cli];
}
