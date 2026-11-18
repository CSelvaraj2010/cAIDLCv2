import "server-only"

import { SYSTEM_WORKFLOW_ID, scopeDepth, scopeMembership, type Depth } from "@caidlc/core"
import { PostgresDrafts } from "@caidlc/space"
import { catalog } from "@/lib/catalog"
import { pool } from "@/lib/db"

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
}

/** The pinned workflow's scopes and the stages each one runs, for the Compose screen. */
export async function composeCatalog(): Promise<ComposeCatalog> {
  const store = catalog()
  const pin = await store.latestPin("SYSTEM", SYSTEM_WORKFLOW_ID)
  const composition = pin ? await store.getComposition(pin) : undefined
  if (!composition) return { scopes: [], stages: {} }
  const heads = await store.listBlocks("SYSTEM")
  const scopes: ScopeOption[] = []
  for (const scopeId of composition.scopeIds) {
    const head = heads.find((block) => block.type === "scope" && block.id === scopeId)
    const body = head ? await store.getBlock({ owner: "SYSTEM", type: "scope", id: head.id, version: head.version }) : undefined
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
  return { scopes, stages }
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
