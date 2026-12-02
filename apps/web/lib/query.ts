/** The Composer lives under Workflows in the shell. */
export const WORKFLOWS_PATH = "/tenant/workflows"

/** How an owner reads in a Composer URL: SYSTEM, or this tenant's fork (ADR 0010). Tenant ids stay out of URLs. */
export function ownerParam(owner: string): "SYSTEM" | "fork" {
  return owner === "SYSTEM" ? "SYSTEM" : "fork"
}

/** How a version reads in a Composer URL: SYSTEM:n, or saved:n for this tenant's own. */
export function versionParam(version: { owner: string; version: number }): string {
  return `${version.owner === "SYSTEM" ? "SYSTEM" : "saved"}:${version.version}`
}

export function modelQuery(model: {
  /** The workflow open in the Composer (slice 48); aidlc-v2 is left out of the URL. */
  workflowId?: string
  scopeId: string
  view: "composition" | "library"
  blockType: string
  selection: { owner: string; type: string; id: string; version: number } | null
  /** The version being viewed, when it is not the edit base: owner:version. */
  at?: string | null
}): string {
  const next = new URLSearchParams()
  if (model.workflowId && model.workflowId !== "aidlc-v2") next.set("workflow", model.workflowId)
  if (model.at) next.set("at", model.at)
  next.set("scope", model.scopeId)
  if (model.view === "library") {
    next.set("view", "library")
    next.set("type", model.blockType)
  }
  if (model.selection) {
    next.set("type", model.selection.type)
    next.set("id", model.selection.id)
    next.set("version", String(model.selection.version))
    next.set("owner", ownerParam(model.selection.owner))
  }
  return next.toString()
}

export function withQuery(query: string, changes: Record<string, string | null>): string {
  const next = new URLSearchParams(query)
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      next.delete(key)
    } else {
      next.set(key, value)
    }
  }
  const text = next.toString()
  return text.length === 0 ? WORKFLOWS_PATH : `${WORKFLOWS_PATH}?${text}`
}
