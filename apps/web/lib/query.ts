/** The Composer lives under Workflows in the shell. */
export const WORKFLOWS_PATH = "/platform/workflows"

export function modelQuery(model: {
  scopeId: string
  view: "composition" | "library"
  blockType: string
  selection: { owner: string; type: string; id: string; version: number } | null
  /** The version being viewed, when it is not the edit base: owner:version. */
  at?: string | null
}): string {
  const next = new URLSearchParams()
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
    next.set("owner", model.selection.owner)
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
