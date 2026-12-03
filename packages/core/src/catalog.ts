import { z } from "zod";
import { PLAN_REPOSITORY } from "./plan.js";

/**
 * Who owns a block or a workflow version (ADR 0004, ADR 0010). SYSTEM is the imported baseline, install-wide.
 * A tenant's forks and saved versions are owned by that tenant's id and shadow SYSTEM for its spaces only.
 */
export const SYSTEM_OWNER = "SYSTEM";

export const catalogOwnerSchema = z.union([z.literal(SYSTEM_OWNER), z.string().uuid()]);

export type CatalogOwner = z.infer<typeof catalogOwnerSchema>;

/** Whether an owner is a tenant (a fork or a saved version) rather than the SYSTEM baseline. */
export function isTenantOwner(owner: string): boolean {
  return owner !== SYSTEM_OWNER;
}

/** Block types in the sample library. A stage is one of them, not a separate store. */
export const blockTypes = [
  "stage",
  "agent",
  "scope",
  "rule",
  "sensor",
  "artifact",
  "knowledge",
  "skill",
  "template",
] as const;

export const blockTypeSchema = z.enum(blockTypes);

export type BlockType = z.infer<typeof blockTypeSchema>;

/**
 * Phase tree order used by aidlc-workflows: the default phase skeleton. Phases are inline on the workflow, not
 * blocks. Slice 50 (as the sample's Composer): a workflow may add, rename, reorder and remove phases, so a phase id
 * is any kebab-case id; the default ones keep their meaning (initialization stages, phase checks).
 */
export const phaseIds = ["initialization", "ideation", "inception", "construction", "operation"] as const;

export const phaseIdSchema = z
  .string()
  .max(40)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "Name phases with lowercase letters, digits and single dashes");

export type PhaseId = z.infer<typeof phaseIdSchema>;

/** A phase's name for people: its given name, else its id in title case. */
export function phaseName(phaseId: string, names: Readonly<Record<string, string>> = {}): string {
  return names[phaseId] ?? phaseId.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

export const scopeMembershipSchema = z.enum(["EXECUTE", "SKIP"]);

/** Rule layers on the workflow. Phase rules share the phase layer and differ by rule id. */
export const ruleLayers = ["org", "team", "project", "phase"] as const;

export const ruleLayerSchema = z.enum(ruleLayers);

export type RuleLayer = z.infer<typeof ruleLayerSchema>;

export const ruleRefSchema = z.object({
  layer: ruleLayerSchema,
  ruleId: z.string().min(1),
});

export type RuleRef = z.infer<typeof ruleRefSchema>;

export type ScopeMembership = z.infer<typeof scopeMembershipSchema>;

/** Their default workflow id. Runs pin a numbered version of this composition. */
export const SYSTEM_WORKFLOW_ID = "aidlc-v2";

export const workflowPinSchema = z.object({
  owner: catalogOwnerSchema,
  workflowId: z.string().min(1),
  version: z.number().int().positive(),
});

export type WorkflowPin = z.infer<typeof workflowPinSchema>;

/** An imported baseline version: the upstream repository and commit it came from. */
export const baselineVersionSchema = workflowPinSchema.extend({
  owner: z.literal("SYSTEM"),
  latest: z.boolean(),
  repository: z.literal(PLAN_REPOSITORY),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  sourceDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});

/** How a tenant's workflow began (slice 48): forked from another workflow's version, or started blank. */
export const workflowStarts = ["fork", "blank"] as const;
export type WorkflowStart = (typeof workflowStarts)[number];

/** A tenant's saved version (ADR 0004, ADR 0010): it names the version it was saved from instead of a commit. */
export const savedVersionSchema = workflowPinSchema.extend({
  owner: z.string().uuid(),
  latest: z.boolean(),
  parent: workflowPinSchema,
  savedBy: z.string().nullable(),
  savedAt: z.string(),
  note: z.string().nullable(),
  /** On a workflow's first version (slice 48): how it began. Null on later saves and on aidlc-v2 saves. */
  started: z.enum(workflowStarts).nullable().default(null),
});

export const workflowVersionSchema = z.union([baselineVersionSchema, savedVersionSchema]);

export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;

export type BaselineVersion = z.infer<typeof baselineVersionSchema>;

export type SavedVersion = z.infer<typeof savedVersionSchema>;

/** An imported SYSTEM version, rather than a tenant's saved one. */
export function isBaselineVersion(version: WorkflowVersion): version is BaselineVersion {
  return version.owner === SYSTEM_OWNER && "commit" in version;
}

export const baselineBlockSchema = z.object({
  type: blockTypeSchema,
  id: z.string().min(1),
  body: z.string(),
  sourcePath: z.string().min(1),
});

export type BaselineBlock = z.infer<typeof baselineBlockSchema>;

export const baselinePlacementSchema = z.object({
  stageId: z.string().min(1),
  phaseId: phaseIdSchema,
  position: z.number().int().nonnegative(),
  scopes: z.record(z.string(), scopeMembershipSchema),
});

export type BaselinePlacement = z.infer<typeof baselinePlacementSchema>;

/** In-memory form of one imported baseline, before it is stored as shared catalog rows. */
export const systemBaselineSchema = z.object({
  repository: z.literal(PLAN_REPOSITORY),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  sourceDigest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  blocks: z.array(baselineBlockSchema).min(1),
  phases: z.array(phaseIdSchema).min(1),
  placements: z.array(baselinePlacementSchema).min(1),
  scopeIds: z.array(z.string().min(1)).min(1),
  ruleRefs: z.array(ruleRefSchema),
});

export type SystemBaseline = z.infer<typeof systemBaselineSchema>;

export const blockRefSchema = z.object({
  owner: catalogOwnerSchema,
  type: blockTypeSchema,
  id: z.string().min(1),
  version: z.number().int().positive(),
});

export type BlockRef = z.infer<typeof blockRefSchema>;

/** A block head. The body stays in the blob store. */
export const blockListingSchema = z.object({
  type: blockTypeSchema,
  id: z.string().min(1),
  version: z.number().int().positive(),
  sourcePath: z.string().min(1),
});

export type BlockListing = z.infer<typeof blockListingSchema>;

/** A block head as a workflow owner resolves it: a tenant's fork shadows the SYSTEM block of the same id. */
export const resolvedBlockSchema = blockListingSchema.extend({
  owner: catalogOwnerSchema,
  /** For a fork, the SYSTEM version it was forked or reverted from. */
  basedOn: z.number().int().positive().nullable(),
});

export type ResolvedBlock = z.infer<typeof resolvedBlockSchema>;

/** A fork head: the tenant's block plus the SYSTEM version it started from. */
export type ForkListing = BlockListing & { basedOn: number | null };

/**
 * The heads a workflow owner sees (ADR 0004, ADR 0010). SYSTEM sees its own blocks. A tenant sees its forks,
 * and the SYSTEM block wherever it has no fork. One tenant never sees another's forks.
 */
export function overlayBlocks(
  owner: CatalogOwner,
  system: readonly BlockListing[],
  forks: readonly ForkListing[],
): ResolvedBlock[] {
  const resolved = new Map<string, ResolvedBlock>();
  for (const head of system) resolved.set(`${head.type}:${head.id}`, { ...head, owner: "SYSTEM", basedOn: null });
  if (isTenantOwner(owner)) {
    for (const fork of forks) resolved.set(`${fork.type}:${fork.id}`, { ...fork, owner, basedOn: fork.basedOn });
  }
  return [...resolved.values()].sort((left, right) => left.type.localeCompare(right.type) || left.id.localeCompare(right.id));
}

/** The resolved head for one block, or undefined when neither owner has it. */
export function resolvedHead(heads: readonly ResolvedBlock[], type: BlockType, id: string): ResolvedBlock | undefined {
  return heads.find((head) => head.type === type && head.id === id);
}

const workflowIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * A new workflow's id (slice 48, as the sample): kebab-case, 3 to 60 characters, starting with a letter. A
 * SYSTEM workflow's id is taken.
 */
export const newWorkflowIdSchema = z
  .string()
  .trim()
  .min(3, "Use at least 3 characters for a workflow id")
  .max(60, "Keep a workflow id to 60 characters")
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single dashes (kebab-case), starting with a letter")
  .refine((id) => id !== SYSTEM_WORKFLOW_ID, `${SYSTEM_WORKFLOW_ID} is the SYSTEM workflow's id`);

/** One workflow in a tenant's list (slice 48): its newest version and how it began. */
export type WorkflowHead = {
  workflowId: string;
  owner: CatalogOwner;
  latest: number;
  versions: number;
  started: WorkflowStart | null;
  /** The version its first version was forked from, when it was forked. */
  origin: WorkflowPin | null;
  savedAt: string | null;
  savedBy: string | null;
};

/**
 * What a Composer save sends (ADR 0004): the whole composition and the version it started from. Positions
 * are renumbered by the store; a scope a placement leaves out is stored as SKIP.
 */
export const workflowDraftSchema = z
  .object({
    workflowId: z.string().regex(workflowIdPattern).max(80).default(SYSTEM_WORKFLOW_ID),
    parent: workflowPinSchema,
    phases: z.array(phaseIdSchema).min(1).max(20),
    /** Names given to phases (slice 50); a phase without one shows its id. */
    phaseNames: z.record(z.string(), z.string().trim().min(1).max(60)).default({}),
    // A blank workflow has no stages yet (slice 48); it cannot start an intent until it has some.
    placements: z.array(baselinePlacementSchema).max(200),
    scopeIds: z.array(z.string().min(1)).min(1).max(50),
    ruleRefs: z.array(ruleRefSchema).max(200).default([]),
    note: z.string().trim().max(500).optional(),
  })
  .superRefine((draft, context) => {
    const issue = (path: (string | number)[], message: string) => context.addIssue({ code: "custom", path, message });
    if (new Set(draft.phases).size !== draft.phases.length) issue(["phases"], "A phase appears twice");
    for (const phaseId of Object.keys(draft.phaseNames)) {
      if (!draft.phases.includes(phaseId)) issue(["phaseNames", phaseId], `Phase ${phaseId} is named but not on the workflow`);
    }
    if (new Set(draft.scopeIds).size !== draft.scopeIds.length) issue(["scopeIds"], "A scope appears twice");
    const seen = new Set<string>();
    draft.placements.forEach((placement, index) => {
      if (seen.has(placement.stageId)) issue(["placements", index, "stageId"], `Stage ${placement.stageId} is placed twice`);
      seen.add(placement.stageId);
      if (!draft.phases.includes(placement.phaseId)) {
        issue(["placements", index, "phaseId"], `Stage ${placement.stageId} is in phase ${placement.phaseId}, which the workflow does not have`);
      }
      for (const scopeId of Object.keys(placement.scopes)) {
        if (!draft.scopeIds.includes(scopeId)) issue(["placements", index, "scopes"], `Stage ${placement.stageId} names unknown scope ${scopeId}`);
      }
    });
    const rules = new Set<string>();
    draft.ruleRefs.forEach((ref, index) => {
      const key = `${ref.layer}:${ref.ruleId}`;
      if (rules.has(key)) issue(["ruleRefs", index], `Rule ${ref.ruleId} is on the ${ref.layer} layer twice`);
      rules.add(key);
    });
  });

export type WorkflowDraft = z.input<typeof workflowDraftSchema>;

export type ParsedWorkflowDraft = z.output<typeof workflowDraftSchema>;

/**
 * A draft in stored form: phases in the given order, placements renumbered 0..n within each phase by their
 * given position (ties keep the given order), and every scope's membership present.
 */
export function normalizeDraft(draft: ParsedWorkflowDraft): {
  phases: PhaseId[];
  phaseNames: Record<string, string>;
  placements: BaselinePlacement[];
  scopeIds: string[];
  ruleRefs: RuleRef[];
} {
  const placements: BaselinePlacement[] = [];
  for (const phaseId of draft.phases) {
    const inPhase = draft.placements
      .map((placement, index) => ({ placement, index }))
      .filter((item) => item.placement.phaseId === phaseId)
      .sort((left, right) => left.placement.position - right.placement.position || left.index - right.index);
    inPhase.forEach(({ placement }, position) => {
      const scopes: Record<string, ScopeMembership> = {};
      for (const scopeId of draft.scopeIds) scopes[scopeId] = placement.scopes[scopeId] === "EXECUTE" ? "EXECUTE" : "SKIP";
      placements.push({ stageId: placement.stageId, phaseId, position, scopes });
    });
  }
  const phaseNames = Object.fromEntries(Object.entries(draft.phaseNames).filter(([phaseId]) => draft.phases.includes(phaseId)));
  return { phases: [...draft.phases], phaseNames, placements, scopeIds: [...draft.scopeIds], ruleRefs: [...draft.ruleRefs] };
}

/**
 * Which workflow version a space's new intents walk (ADR 0004, slice 30). The baseline is the latest SYSTEM
 * version and is the default. latest follows the newest version its tenant saved (else the baseline). pinned
 * names one version, SYSTEM's or its tenant's. A run keeps the version it started on.
 */
export const spaceWorkflowSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("baseline") }),
  // Slice 48: the latest version of one of the tenant's workflows; absent, aidlc-v2.
  z.object({ mode: z.literal("latest"), workflowId: z.string().regex(workflowIdPattern).max(80).optional() }),
  z.object({ mode: z.literal("pinned"), pin: workflowPinSchema }),
]);

export type SpaceWorkflow = z.infer<typeof spaceWorkflowSchema>;

/** A stored choice; anything missing or malformed is the baseline. */
export function parseSpaceWorkflow(value: unknown): SpaceWorkflow {
  const parsed = spaceWorkflowSchema.safeParse(value);
  return parsed.success ? parsed.data : { mode: "baseline" };
}

/** Whether a space of this tenant may run this version: SYSTEM's, or its own tenant's (ADR 0010). */
export function workflowVisibleTo(pin: Pick<WorkflowPin, "owner">, tenantId: string): boolean {
  return pin.owner === SYSTEM_OWNER || pin.owner === tenantId;
}

/**
 * The version a space's choice names now, or undefined when the catalog does not hold it or it belongs to
 * another tenant.
 */
export async function chooseWorkflow(
  choice: SpaceWorkflow,
  catalog: Pick<Catalog, "latestPin" | "editBase" | "getWorkflow">,
  tenantId: string,
  workflowId: string = SYSTEM_WORKFLOW_ID,
): Promise<WorkflowPin | undefined> {
  if (choice.mode === "baseline") return catalog.latestPin(SYSTEM_OWNER, workflowId);
  if (choice.mode === "latest") return catalog.editBase(tenantId, choice.workflowId ?? workflowId);
  if (!workflowVisibleTo(choice.pin, tenantId)) return undefined;
  return (await catalog.getWorkflow(choice.pin)) ? workflowPinSchema.parse(choice.pin) : undefined;
}

/** A version's name for people: SYSTEM vN, or the tenant's own (`saved vN`); another workflow's id leads. */
export function workflowLabel(pin: Pick<WorkflowPin, "owner" | "version"> & { workflowId?: string }): string {
  const name = pin.owner === SYSTEM_OWNER ? `SYSTEM v${pin.version}` : `saved v${pin.version}`;
  return pin.workflowId && pin.workflowId !== SYSTEM_WORKFLOW_ID ? `${pin.workflowId} ${name}` : name;
}

/** How a choice reads in settings and on Compose. */
export function describeWorkflowChoice(choice: SpaceWorkflow, pin: WorkflowPin | undefined): string {
  const name = pin ? workflowLabel(pin) : "a version the catalog does not hold";
  if (choice.mode === "baseline") return `the SYSTEM baseline (${name})`;
  if (choice.mode === "latest") {
    return choice.workflowId && choice.workflowId !== SYSTEM_WORKFLOW_ID
      ? `the latest version of ${choice.workflowId} (${name})`
      : `the latest saved version (${name})`;
  }
  return name;
}

/** A save or block edit that started from a version that is no longer the latest (ADR 0004). */
export class CatalogConflict extends Error {
  constructor(
    message: string,
    readonly latest: number | null,
  ) {
    super(message);
    this.name = "CatalogConflict";
  }
}

/** A catalog write that names a block or version the catalog does not hold. */
export class CatalogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CatalogError";
  }
}

/** A placement plus the block version it was pinned to. Bodies stay in the blob store. */
export const compositionPlacementSchema = baselinePlacementSchema.extend({
  blockOwner: catalogOwnerSchema.optional(),
  blockVersion: z.number().int().positive().optional(),
});

export type CompositionPlacement = z.infer<typeof compositionPlacementSchema>;

/** One frozen workflow version: the composition a run walks, without block bodies. */
export const workflowCompositionSchema = z.object({
  pin: workflowPinSchema,
  phases: z.array(z.object({
    phaseId: phaseIdSchema,
    position: z.number().int().nonnegative(),
    /** The name given in the Composer (slice 50), or null. */
    name: z.string().nullable().default(null),
  })).min(1),
  placements: z.array(compositionPlacementSchema),
  scopeIds: z.array(z.string().min(1)).min(1),
  ruleRefs: z.array(ruleRefSchema).default([]),
});

export type WorkflowComposition = z.infer<typeof workflowCompositionSchema>;

/** EXECUTE or SKIP stays that label. Any other value is missing. */
export function scopeMembership(
  scopes: Readonly<Record<string, string | undefined>>,
  scopeId: string,
): "EXECUTE" | "SKIP" | "missing" {
  const membership = scopes[scopeId];
  if (membership === "EXECUTE" || membership === "SKIP") return membership;
  return "missing";
}

/** Display label for a placement. EXECUTE and SKIP are not labeled Missing. */
export function membershipLabel(membership: "EXECUTE" | "SKIP" | "missing"): string {
  return membership === "missing" ? "Missing" : membership;
}

/** A stored block body opens. An absent body does not. */
export function openedBody(text: string | undefined): string | undefined {
  if (text === undefined || text.length === 0) return undefined;
  return text;
}

/** EXECUTE placements in phase order. SKIP is not a stage. */
export function stagesForScope(composition: WorkflowComposition, scopeId: string): CompositionPlacement[] {
  const parsed = workflowCompositionSchema.parse(composition);
  if (!parsed.scopeIds.includes(scopeId)) {
    throw new Error(
      `Scope ${scopeId} is not on workflow ${parsed.pin.workflowId} version ${parsed.pin.version}`,
    );
  }
  const phasePosition = new Map(parsed.phases.map((phase) => [phase.phaseId, phase.position]));
  const ordered = [...parsed.placements].sort((left, right) => {
    const phase = (phasePosition.get(left.phaseId) ?? 0) - (phasePosition.get(right.phaseId) ?? 0);
    return phase === 0 ? left.position - right.position : phase;
  });
  const executable: CompositionPlacement[] = [];
  for (const placement of ordered) {
    const membership = placement.scopes[scopeId];
    if (membership !== "EXECUTE" && membership !== "SKIP") {
      throw new Error(`Stage ${placement.stageId} has no ${scopeId} membership`);
    }
    if (membership === "EXECUTE") {
      executable.push(placement);
    }
  }
  return executable;
}

export interface Catalog {
  migrate(): Promise<void>;
  /** Import the SYSTEM baseline. The same commit keeps its workflow version and its stage and scope bytes. */
  seedSystemBaseline(baseline: SystemBaseline): Promise<WorkflowPin>;
  /** The latest numbered version of one workflow. */
  latestPin(owner: CatalogOwner, workflowId: string): Promise<WorkflowPin | undefined>;
  getWorkflow(pin: WorkflowPin): Promise<WorkflowVersion | undefined>;
  /** The frozen composition for a pin. Bodies stay in the catalog. */
  getComposition(pin: WorkflowPin): Promise<WorkflowComposition | undefined>;
  /** One block body. The caller already holds the pinned version. */
  getBlock(ref: BlockRef): Promise<string | undefined>;
  /** Latest block heads for an owner. Bodies stay in the blob store. */
  listBlocks(owner: CatalogOwner): Promise<BlockListing[]>;
  /** The heads a workflow of this owner resolves: SYSTEM alone, or a tenant's forks over SYSTEM (ADR 0004, 0010). */
  resolveBlocks(owner: CatalogOwner): Promise<ResolvedBlock[]>;
  /** Every version of one workflow owner and id, newest first. */
  listWorkflows(owner: CatalogOwner, workflowId: string): Promise<WorkflowVersion[]>;
  /** Forks a SYSTEM block into a tenant with the same body. Forking a forked block returns its head. */
  forkBlock(input: { tenantId: string; type: BlockType; id: string; by?: string | null }): Promise<BlockRef>;
  /**
   * Writes a new version of a fork. `from` is the fork version the edit started from; a newer head refuses
   * the write. The same bytes as the head write nothing and return the head.
   */
  saveBlock(input: { tenantId: string; type: BlockType; id: string; body: string; from?: number; by?: string | null }): Promise<BlockRef>;
  /**
   * Creates a tenant block from scratch (slice 49): version 1 with no SYSTEM block behind it. An id SYSTEM or the
   * tenant already has for that type is refused (fork a SYSTEM block to change it).
   */
  createBlock?(input: { tenantId: string; type: BlockType; id: string; body: string; by?: string | null }): Promise<BlockRef>;
  /** Writes the latest SYSTEM body as a new version of the tenant's fork. */
  revertBlock(input: { tenantId: string; type: BlockType; id: string; by?: string | null }): Promise<BlockRef>;
  /**
   * Saves a new immutable version owned by the tenant. Each stage, scope, and rule resolves to the tenant's
   * fork head, or the SYSTEM head, and is pinned to that version. A draft whose parent is not the latest is
   * refused, and so is a parent another tenant owns.
   */
  saveWorkflow(tenantId: string, draft: WorkflowDraft, by?: string | null): Promise<WorkflowPin>;
  /**
   * The version a tenant's next save must start from: its latest saved version, else (for a SYSTEM workflow's
   * id) the latest SYSTEM version. A deleted workflow has none.
   */
  editBase(tenantId: string, workflowId: string): Promise<WorkflowPin | undefined>;
  /** The tenant's workflows and SYSTEM's, newest first after SYSTEM (slice 48). Deleted ones are left out. */
  listWorkflowHeads?(tenantId: string): Promise<WorkflowHead[]>;
  /**
   * Creates a tenant workflow (slice 48): forked from a version the tenant can see (its phase tree, placements,
   * scopes and rules), or blank (the default phase skeleton and the SYSTEM scopes, no stages). An id the tenant
   * has used, or SYSTEM's, is refused.
   */
  createWorkflow?(input: { tenantId: string; workflowId: string; from: WorkflowPin | null; by?: string | null; note?: string | null }): Promise<WorkflowPin>;
  /**
   * Deletes a tenant workflow from the list (slice 48). Its versions stay for the runs that pinned them, and its
   * id is not reused; library blocks are never touched.
   */
  deleteWorkflow?(input: { tenantId: string; workflowId: string }): Promise<void>;
}
