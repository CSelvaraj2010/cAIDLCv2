import "server-only"

import {
  SYSTEM_WORKFLOW_ID,
  blockTypeSchema,
  blockTypes,
  catalogOwnerSchema,
  isBaselineVersion,
  openedBody,
  readStageFields,
  scopeCeremony,
  stageDependencies,
  stagePrompt,
  type BlockType,
  type CatalogOwner,
  type ResolvedBlock,
  type StageFields,
  type StageDependencies,
  type WorkflowHead,
  type WorkflowPin,
  type WorkflowVersion,
} from "@caidlc/core"
import { catalog, publicDatabaseError } from "@/lib/catalog"

export type ComposerView = "composition" | "library"

/** One placement as the editor holds it. Block owner and version are what the viewed version pinned. */
export type EditorPlacement = {
  stageId: string
  phaseId: string
  position: number
  scopes: Record<string, "EXECUTE" | "SKIP">
  blockOwner: CatalogOwner
  blockVersion: number
}

/** A stage block as a save would resolve it: its fork head, else its SYSTEM head. */
export type EditorStage = {
  id: string
  name: string
  declaredPhase: string | null
  /** The scopes the stage's front matter lists: a new placement starts as EXECUTE in these. */
  declaredScopes: string[]
  owner: CatalogOwner
  version: number
  deps: StageDependencies
  /** What the block says about its gates (slice 50), for the autonomy profile. */
  gating: { humanValidation: boolean; summaryConfirmation: boolean; reviewer: string | null; sensors: number }
}

export type VersionOption = {
  owner: CatalogOwner
  version: number
  latest: boolean
  label: string
  detail: string
}

export type EditorDraft = {
  phases: string[]
  /** Names given to phases (slice 50). */
  phaseNames: Record<string, string>
  placements: EditorPlacement[]
  scopeIds: string[]
  ruleRefs: { layer: string; ruleId: string }[]
}

export type BlockPanelModel = {
  owner: CatalogOwner
  type: BlockType
  id: string
  version: number
  sourcePath: string
  text: string
  /** This is the fork's head: it can be edited and reverted. */
  editableFork: boolean
  /** A SYSTEM block with no fork yet: it can be forked. */
  forkable: boolean
  /** For a fork, the SYSTEM version it was forked or reverted from, and the latest SYSTEM version. */
  basedOn: number | null
  systemVersion: number | null
  /** The fork's head version, when the open block is a SYSTEM block that is already forked. */
  forkVersion: number | null
  /** Created from scratch in this tenant (slice 49): no SYSTEM block behind it. */
  scratch: boolean
  /** For an editable stage (slice 49): its settings and prompt, for the stage editor. */
  stage: { fields: StageFields; prompt: string } | null
}

/** One row of the Composer's workflow list (slice 48). */
export type WorkflowRow = {
  workflowId: string
  system: boolean
  latest: number
  versions: number
  origin: string
  savedAt: string | null
}

export type ComposerModel = {
  workflowId: string
  workflows: WorkflowRow[]
  /** Versions any workflow may be forked from: each workflow's latest. */
  forkSources: { value: string; label: string }[]
  viewing: VersionOption
  /** The version a save must start from. */
  base: WorkflowPin
  /** The viewed version is the edit base, so the editor is live. */
  editable: boolean
  versions: VersionOption[]
  draft: EditorDraft
  stages: EditorStage[]
  artifacts: string[]
  rules: string[]
  /** For the stage editor's pickers (slice 49). */
  agents: string[]
  sensors: string[]
  /** Each scope's process pauses (slice 50), for the autonomy profile. */
  scopeGating: Record<string, { planApproval: boolean; stageApproval: boolean; summaryConfirmation: boolean }>
  scopeId: string
  view: ComposerView
  blockType: BlockType
  counts: { type: BlockType; count: number }[]
  listings: ResolvedBlock[]
  selection: { owner: CatalogOwner; type: BlockType; id: string; version: number } | null
  body: BlockPanelModel | null
  bodyMissing: boolean
}

export type ComposerResult =
  | { status: "ready"; model: ComposerModel }
  | { status: "empty"; title: string; description: string }
  | { status: "error"; message: string }

type Search = Record<string, string | string[] | undefined>

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function positiveInteger(value: string | undefined): number | undefined {
  if (value === undefined || !/^[1-9]\d*$/.test(value)) return undefined
  return Number(value)
}

function frontmatterValue(body: string, key: string): string | null {
  const match = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(body.split(/\r?\n---/)[0] ?? "")
  return match?.[1]?.trim() ?? null
}

function frontmatterList(body: string, key: string): string[] {
  const head = body.startsWith("---") ? (body.split(/\r?\n---/)[0] ?? "") : ""
  const lines = head.split(/\r?\n/)
  const start = lines.findIndex((line) => line.startsWith(`${key}:`))
  if (start < 0) return []
  const items: string[] = []
  for (const line of lines.slice(start + 1)) {
    const item = /^\s+-\s+([A-Za-z0-9._-]+)\s*$/.exec(line)
    if (!item?.[1]) break
    items.push(item[1])
  }
  return items
}

function versionOption(version: WorkflowVersion): VersionOption {
  if (isBaselineVersion(version)) {
    return {
      owner: "SYSTEM",
      version: version.version,
      latest: version.latest,
      label: `SYSTEM v${version.version}`,
      detail: `Imported baseline, commit ${version.commit.slice(0, 12)}`,
    }
  }
  const when = version.savedAt ? new Date(version.savedAt).toISOString().slice(0, 16).replace("T", " ") : ""
  return {
    owner: version.owner,
    version: version.version,
    latest: version.latest,
    label: `saved v${version.version}`,
    detail:
      [
        version.started === "blank"
          ? "Started blank"
          : version.started === "fork"
            ? `Forked from ${version.parent.workflowId} ${version.parent.owner === "SYSTEM" ? "SYSTEM" : "saved"} v${version.parent.version}`
            : `Saved from ${version.parent.owner === "SYSTEM" ? "SYSTEM" : "saved"} v${version.parent.version}`,
        version.savedBy ? `by ${version.savedBy}` : null,
        when ? `on ${when} UTC` : null,
      ]
        .filter(Boolean)
        .join(" ") + (version.note ? `: ${version.note}` : ""),
  }
}

function originOf(head: WorkflowHead): string {
  if (head.owner === "SYSTEM") return "Imported AI-DLC baseline"
  if (head.started === "blank") return "Started blank"
  if (head.origin) return `Forked from ${head.origin.workflowId} ${head.origin.owner === "SYSTEM" ? "SYSTEM" : "saved"} v${head.origin.version}`
  return "Saves of the SYSTEM workflow"
}

/** The Composer for one tenant (ADR 0010): SYSTEM, and that tenant's forks and saved versions only. */
export async function loadComposer(params: Search, tenantId: string): Promise<ComposerResult> {
  try {
    const store = catalog()
    // Slice 48: the tenant's workflows and SYSTEM's; ?workflow= opens one, else aidlc-v2.
    const heads = (await store.listWorkflowHeads?.(tenantId)) ?? []
    const workflows: WorkflowRow[] = []
    for (const head of heads) {
      const existing = workflows.find((row) => row.workflowId === head.workflowId)
      // aidlc-v2 lists once: the tenant's saves of it count as its versions.
      if (existing) {
        existing.latest = head.owner !== "SYSTEM" ? head.latest : existing.latest
        existing.versions += head.versions
        if (head.owner !== "SYSTEM") existing.origin = `Saved v${head.latest} over the SYSTEM baseline`
        continue
      }
      workflows.push({
        workflowId: head.workflowId,
        system: head.workflowId === SYSTEM_WORKFLOW_ID,
        latest: head.latest,
        versions: head.versions,
        origin: originOf(head),
        savedAt: head.savedAt,
      })
    }
    const forkSources = heads.map((head) => ({
      value: `${head.owner === "SYSTEM" ? "SYSTEM" : "saved"}:${head.workflowId}:${head.latest}`,
      label: `${head.workflowId} ${head.owner === "SYSTEM" ? "SYSTEM" : "saved"} v${head.latest}`,
    }))
    const wantedWorkflow = one(params.workflow) ?? SYSTEM_WORKFLOW_ID
    const workflowId = workflows.some((row) => row.workflowId === wantedWorkflow) ? wantedWorkflow : SYSTEM_WORKFLOW_ID
    const base = await store.editBase(tenantId, workflowId)
    if (!base) {
      return { status: "empty", title: "No pinned workflow", description: "SYSTEM aidlc-v2 is not in the catalog." }
    }
    const versions = [
      ...(await store.listWorkflows(tenantId, workflowId)),
      ...(workflowId === SYSTEM_WORKFLOW_ID ? await store.listWorkflows("SYSTEM", workflowId) : []),
    ]
    const options = versions.map(versionOption)
    // ?at=saved:2 or ?at=SYSTEM:1 views another version; editing always starts from the base.
    const at = /^(SYSTEM|saved):([1-9]\d*)$/.exec(one(params.at) ?? "")
    const atOwner = at?.[1] === "SYSTEM" ? "SYSTEM" : tenantId
    const wanted = at ? options.find((option) => option.owner === atOwner && option.version === Number(at[2])) : undefined
    const viewing = wanted ?? options.find((option) => option.owner === base.owner && option.version === base.version)
    if (!viewing) {
      return { status: "empty", title: "No pinned workflow", description: "The latest workflow version has no header." }
    }
    const pin: WorkflowPin = { owner: viewing.owner, workflowId, version: viewing.version }
    const composition = await store.getComposition(pin)
    if (!composition) {
      return { status: "empty", title: "No composition", description: `${viewing.label} has a version marker and no composition.` }
    }
    const resolved = await store.resolveBlocks(tenantId)
    const stages: EditorStage[] = []
    for (const head of resolved.filter((block) => block.type === "stage")) {
      const text = (await store.getBlock({ owner: head.owner, type: "stage", id: head.id, version: head.version })) ?? ""
      const fields = readStageFields(text)
      stages.push({
        gating: { humanValidation: fields.humanValidation, summaryConfirmation: fields.summaryConfirmation, reviewer: fields.reviewer, sensors: fields.sensors.length },
        id: head.id,
        name: frontmatterValue(text, "name") ?? head.id,
        declaredPhase: frontmatterValue(text, "phase"),
        declaredScopes: frontmatterList(text, "scopes"),
        owner: head.owner,
        version: head.version,
        deps: stageDependencies(text),
      })
    }
    // Slice 50: each scope's pauses, for the autonomy profile. A scope missing a flag reads as the engine's default.
    const scopeGating: ComposerModel["scopeGating"] = {}
    for (const scope of composition.scopeIds) {
      const head = resolved.find((block) => block.type === "scope" && block.id === scope)
      const text = head ? await store.getBlock({ owner: head.owner, type: "scope", id: head.id, version: head.version }) : undefined
      try {
        const flags = scopeCeremony(text ?? "")
        scopeGating[scope] = { planApproval: flags.planApproval, stageApproval: flags.stageApproval, summaryConfirmation: flags.summaryConfirmation }
      } catch {
        scopeGating[scope] = { planApproval: false, stageApproval: true, summaryConfirmation: false }
      }
    }
    const scopeParam = one(params.scope) ?? ""
    const scopeId = composition.scopeIds.includes(scopeParam)
      ? scopeParam
      : composition.scopeIds.includes("bugfix")
        ? "bugfix"
        : (composition.scopeIds[0] ?? "")
    const view: ComposerView = one(params.view) === "library" ? "library" : "composition"
    const requestedType = blockTypeSchema.safeParse(one(params.type) ?? "stage")
    const blockType: BlockType = requestedType.success ? requestedType.data : "stage"
    const phases = composition.phases.slice().sort((left, right) => left.position - right.position).map((phase) => phase.phaseId)
    const placements: EditorPlacement[] = composition.placements.map((placement) => {
      const owner = catalogOwnerSchema.safeParse(placement.blockOwner)
      const scopes: Record<string, "EXECUTE" | "SKIP"> = {}
      for (const scope of composition.scopeIds) scopes[scope] = placement.scopes[scope] === "EXECUTE" ? "EXECUTE" : "SKIP"
      return {
        stageId: placement.stageId,
        phaseId: placement.phaseId,
        position: placement.position,
        scopes,
        blockOwner: owner.success ? owner.data : "SYSTEM",
        blockVersion: placement.blockVersion ?? 1,
      }
    })

    // The block panel: any owner and version by query, defaulting to the head the editor would resolve.
    const requestedId = one(params.id)
    // ?owner=SYSTEM or ?owner=fork; only this tenant's forks open.
    const ownerParam = one(params.owner)
    const ownerParse = catalogOwnerSchema.safeParse(ownerParam === "fork" ? tenantId : ownerParam === "SYSTEM" ? "SYSTEM" : "")
    let body: BlockPanelModel | null = null
    let bodyMissing = false
    let selection: ComposerModel["selection"] = null
    if (requestedId) {
      const resolvedHead = resolved.find((block) => block.type === blockType && block.id === requestedId)
      const forks = await store.listBlocks(tenantId)
      const systems = await store.listBlocks("SYSTEM")
      const forkHead = forks.find((block) => block.type === blockType && block.id === requestedId)
      const systemHead = systems.find((block) => block.type === blockType && block.id === requestedId)
      const owner: CatalogOwner = ownerParse.success ? ownerParse.data : (resolvedHead?.owner ?? "SYSTEM")
      const head = owner !== "SYSTEM" ? forkHead : systemHead
      const version = positiveInteger(one(params.version)) ?? head?.version
      if (!requestedType.success || version === undefined) {
        bodyMissing = true
      } else {
        selection = { owner, type: blockType, id: requestedId, version }
        const text = openedBody(await store.getBlock({ owner, type: blockType, id: requestedId, version }))
        if (text === undefined) {
          bodyMissing = true
        } else {
          const forkListing = resolved.find((block) => block.owner !== "SYSTEM" && block.type === blockType && block.id === requestedId)
          body = {
            owner,
            type: blockType,
            id: requestedId,
            version,
            sourcePath: head?.sourcePath ?? "catalog",
            text,
            editableFork: owner !== "SYSTEM" && forkHead?.version === version,
            forkable: owner === "SYSTEM" && !forkHead && systemHead !== undefined,
            basedOn: owner !== "SYSTEM" ? (forkListing?.basedOn ?? null) : null,
            systemVersion: systemHead?.version ?? null,
            forkVersion: owner === "SYSTEM" ? (forkHead?.version ?? null) : null,
            scratch: owner !== "SYSTEM" && !systemHead,
            stage:
              blockType === "stage" && owner !== "SYSTEM" && forkHead?.version === version
                ? { fields: readStageFields(text), prompt: stagePrompt(text) }
                : null,
          }
        }
      }
    }
    return {
      status: "ready",
      model: {
        workflowId,
        workflows,
        forkSources,
        viewing,
        base,
        editable: viewing.owner === base.owner && viewing.version === base.version,
        versions: options,
        draft: {
          phases,
          phaseNames: Object.fromEntries(composition.phases.filter((phase) => phase.name).map((phase) => [phase.phaseId, phase.name as string])),
          placements,
          scopeIds: composition.scopeIds,
          ruleRefs: composition.ruleRefs.map((rule) => ({ layer: rule.layer, ruleId: rule.ruleId })),
        },
        stages,
        artifacts: resolved.filter((block) => block.type === "artifact").map((block) => block.id),
        rules: resolved.filter((block) => block.type === "rule").map((block) => block.id),
        agents: resolved.filter((block) => block.type === "agent").map((block) => block.id),
        scopeGating,
        sensors: resolved.filter((block) => block.type === "sensor").map((block) => block.id),
        scopeId,
        view,
        blockType,
        counts: blockTypes.map((type) => ({ type, count: resolved.filter((block) => block.type === type).length })),
        listings: resolved.filter((block) => block.type === blockType),
        selection,
        body,
        bodyMissing,
      },
    }
  } catch (error) {
    return { status: "error", message: publicDatabaseError(error) }
  }
}
