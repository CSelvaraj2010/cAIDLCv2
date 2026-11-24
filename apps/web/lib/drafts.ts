import "server-only"

import {
  SYSTEM_WORKFLOW_ID,
  chooseWorkflow,
  describeWorkflowChoice,
  scopeDepth,
  scopeMembership,
  type Depth,
  type SpaceWorkflow,
  type WorkflowPin,
} from "@caidlc/core"
import { PostgresDrafts } from "@caidlc/space"
import { catalog } from "@/lib/catalog"
import { pool } from "@/lib/db"
import { spaceStore } from "@/lib/settings"

let migrated: Promise<void> | null = null

/** Draft intents (ADR 0002). The table is created on first use. */
export async function drafts(): Promise<PostgresDrafts> {
  const store = new PostgresDrafts(pool())
  if (!migrated) {
    migrated = store.migrate().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
  return store
}

export type ScopeOption = { id: string; name: string; description: string; depth: Depth; keywords: string[] }

export type ComposeCatalog = {
  scopes: ScopeOption[]
  /** For each scope, the stages it runs, by phase in order. */
  stages: Record<string, { phaseId: string; stageIds: string[] }[]>
  /** The version these come from: the space's choice (slice 30), else the SYSTEM baseline. */
  workflow: { pin: WorkflowPin; label: string; choice: SpaceWorkflow } | null
}

/**
 * The workflow version's scopes and the stages each one runs, for the Compose screen. With a space, it is the
 * version that space's new intents walk; without one, the SYSTEM baseline.
 */
export async function composeCatalog(spaceId?: string): Promise<ComposeCatalog> {
  const store = catalog()
  const spaces = await spaceStore()
  const choice: SpaceWorkflow = spaceId ? await spaces.workflow(spaceId) : { mode: "baseline" }
  // Within the space's tenant only (ADR 0010); with no space, the SYSTEM baseline.
  const tenantId = spaceId ? await spaces.tenantOf(spaceId) : undefined
  const pin = tenantId
    ? await chooseWorkflow(choice, store, tenantId, SYSTEM_WORKFLOW_ID)
    : await store.latestPin("SYSTEM", SYSTEM_WORKFLOW_ID)
  const composition = pin ? await store.getComposition(pin) : undefined
  if (!pin || !composition) return { scopes: [], stages: {}, workflow: null }
  const heads = await store.resolveBlocks(pin.owner)
  const scopes: ScopeOption[] = []
  for (const scopeId of composition.scopeIds) {
    const head = heads.find((block) => block.type === "scope" && block.id === scopeId)
    const body = head ? await store.getBlock({ owner: head.owner, type: "scope", id: head.id, version: head.version }) : undefined
    scopes.push({
      id: scopeId,
      name: frontmatter(body, "name") ?? scopeId,
      description: frontmatter(body, "description") ?? "",
      depth: body ? scopeDepth(body) : "Standard",
      keywords: keywords(body),
    })
  }
  const phases = composition.phases.slice().sort((left, right) => left.position - right.position)
  const stages: ComposeCatalog["stages"] = {}
  for (const scope of scopes) {
    stages[scope.id] = phases
      .map((phase) => ({
        phaseId: phase.phaseId,
        stageIds: composition.placements
          .filter((placement) => placement.phaseId === phase.phaseId && scopeMembership(placement.scopes, scope.id) === "EXECUTE")
          .sort((left, right) => left.position - right.position)
          .map((placement) => placement.stageId),
      }))
      .filter((phase) => phase.stageIds.length > 0)
  }
  return { scopes, stages, workflow: { pin, label: describeWorkflowChoice(choice, pin), choice } }
}

function frontmatter(body: string | undefined, key: string): string | undefined {
  const text = body ? /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)?.[1] : undefined
  const value = text ? new RegExp(`^${key}:\\s*(.+?)\\s*$`, "m").exec(text)?.[1] : undefined
  return value?.replace(/^["']|["']$/g, "")
}

function keywords(body: string | undefined): string[] {
  const text = body ? /^---\r?\n([\s\S]*?)\r?\n---/.exec(body)?.[1] : undefined
  const block = text ? /^keywords:\s*\n((?:\s+-\s+.+\n?)+)/m.exec(text)?.[1] : undefined
  return block ? [...block.matchAll(/-\s+(.+)/g)].map((match) => (match[1] ?? "").trim()).filter(Boolean) : []
}
