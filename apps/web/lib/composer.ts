import "server-only"

import {
  SYSTEM_WORKFLOW_ID,
  blockTypeSchema,
  blockTypes,
  catalogOwnerSchema,
  openedBody,
  scopeMembership,
  type BlockListing,
  type BlockType,
  type CatalogOwner,
} from "@caidlc/core"
import { catalog, publicDatabaseError } from "@/lib/catalog"

export type ComposerView = "composition" | "library"

export type PlacementRow = {
  stageId: string
  position: number
  membership: "EXECUTE" | "SKIP" | "missing"
  blockOwner: CatalogOwner
  blockVersion: number
}

export type PhaseBoard = {
  phaseId: string
  position: number
  placements: PlacementRow[]
}

export type ComposerModel = {
  workflowId: string
  version: number
  latest: boolean
  commit: string
  scopeId: string
  scopeIds: string[]
  view: ComposerView
  ruleRefs: { layer: string; ruleId: string }[]
  phases: PhaseBoard[]
  executeCount: number
  skipCount: number
  blockType: BlockType
  counts: { type: BlockType; count: number }[]
  listings: BlockListing[]
  selection: {
    owner: CatalogOwner
    type: BlockType
    id: string
    version: number
  } | null
  body: {
    owner: CatalogOwner
    type: BlockType
    id: string
    version: number
    sourcePath: string
    text: string
  } | null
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
  if (value === undefined || !/^[1-9]\d*$/.test(value)) {
    return undefined
  }
  return Number(value)
}

export async function loadComposer(params: Search): Promise<ComposerResult> {
  try {
    const store = catalog()
    const pin = await store.latestPin("SYSTEM", SYSTEM_WORKFLOW_ID)
    if (!pin) {
      return {
        status: "empty",
        title: "No pinned workflow",
        description: "SYSTEM aidlc-v2 is not in the catalog.",
      }
    }
    const workflow = await store.getWorkflow(pin)
    const composition = await store.getComposition(pin)
    if (!workflow || !composition) {
      return {
        status: "empty",
        title: "No pinned workflow",
        description: "SYSTEM aidlc-v2 has a version marker and no composition.",
      }
    }
    const listings = await store.listBlocks("SYSTEM")
    const scopeId = composition.scopeIds.includes(one(params.scope) ?? "")
      ? (one(params.scope) as string)
      : composition.scopeIds.includes("bugfix")
        ? "bugfix"
        : composition.scopeIds[0]
    if (!scopeId) {
      return {
        status: "empty",
        title: "No scopes",
        description: "This workflow version has no scope refs.",
      }
    }
    const view: ComposerView = one(params.view) === "library" ? "library" : "composition"
    const typeParam = one(params.type)
    const requestedType = blockTypeSchema.safeParse(typeParam ?? "stage")
    const blockType: BlockType = requestedType.success ? requestedType.data : "stage"
    const phases = composition.phases
      .slice()
      .sort((left, right) => left.position - right.position)
      .map((phase) => {
        const placements = composition.placements
          .filter((placement) => placement.phaseId === phase.phaseId)
          .slice()
          .sort((left, right) => left.position - right.position)
          .map((placement) => {
            const owner = catalogOwnerSchema.safeParse(placement.blockOwner)
            return {
              stageId: placement.stageId,
              position: placement.position,
              membership: scopeMembership(placement.scopes, scopeId),
              blockOwner: owner.success ? owner.data : "SYSTEM",
              blockVersion: placement.blockVersion ?? 1,
            } satisfies PlacementRow
          })
        return { phaseId: phase.phaseId, position: phase.position, placements }
      })
    const rows = phases.flatMap((phase) => phase.placements)
    const counts = blockTypes.map((type) => ({
      type,
      count: listings.filter((block) => block.type === type).length,
    }))
    const requestedId = one(params.id)
    const requestedVersion = positiveInteger(one(params.version))
    const ownerParam = one(params.owner)
    const requestedOwner = catalogOwnerSchema.safeParse(ownerParam ?? "SYSTEM")
    let body: ComposerModel["body"] = null
    let bodyMissing = false
    let selection: ComposerModel["selection"] = null
    if (requestedId && requestedId.length > 0) {
      if (!requestedType.success || !requestedOwner.success) {
        bodyMissing = true
      }
    }
    if (requestedId && requestedId.length > 0 && requestedType.success && requestedOwner.success) {
      const head = listings.find((block) => block.type === blockType && block.id === requestedId)
      const version = requestedVersion ?? head?.version
      const owner = requestedOwner.data
      if (version === undefined) {
        bodyMissing = true
      } else {
        selection = { owner, type: blockType, id: requestedId, version }
        const text = openedBody(await store.getBlock({ owner, type: blockType, id: requestedId, version }))
        if (text === undefined) {
          bodyMissing = true
        } else {
          body = {
            owner,
            type: blockType,
            id: requestedId,
            version,
            sourcePath: head?.sourcePath ?? "catalog",
            text,
          }
        }
      }
    }
    return {
      status: "ready",
      model: {
        workflowId: workflow.workflowId,
        version: workflow.version,
        latest: workflow.latest,
        commit: workflow.owner === "SYSTEM" ? workflow.commit : `saved from ${workflow.parent.owner} version ${workflow.parent.version}`,
        scopeId,
        scopeIds: composition.scopeIds,
        view,
        ruleRefs: composition.ruleRefs.map((rule) => ({ layer: rule.layer, ruleId: rule.ruleId })),
        phases,
        executeCount: rows.filter((row) => row.membership === "EXECUTE").length,
        skipCount: rows.filter((row) => row.membership === "SKIP").length,
        blockType,
        counts,
        listings: listings.filter((block) => block.type === blockType),
        selection,
        body,
        bodyMissing,
      },
    }
  } catch (error) {
    return { status: "error", message: publicDatabaseError(error) }
  }
}
