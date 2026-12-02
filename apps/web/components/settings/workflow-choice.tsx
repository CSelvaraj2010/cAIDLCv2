"use client"

import { useState } from "react"

const modes = [
  { value: "baseline", label: "SYSTEM baseline", note: "The imported AI-DLC workflow, unedited." },
  { value: "latest", label: "Latest version of a workflow", note: "Follows each new save of the workflow you pick in the Composer." },
  { value: "pinned", label: "One version", note: "Stays on the version you pick until you change it." },
] as const

/** The space's workflow choice: the baseline, the latest saved version, or one pinned version (slice 30). */
export function WorkflowChoice(props: {
  mode: "baseline" | "latest" | "pinned"
  pinned: string | null
  /** For latest (slice 48): which workflow; aidlc-v2 is this tenant's saves of the SYSTEM workflow. */
  workflowId: string
  workflows: string[]
  versions: { value: string; label: string }[]
  canEdit: boolean
}) {
  const [mode, setMode] = useState(props.mode)
  return (
    <fieldset disabled={!props.canEdit} className="space-y-2">
      <legend className="sr-only">Workflow version for new intents</legend>
      {modes.map((item) => (
        <label key={item.value} className="flex items-start gap-2 text-sm">
          <input
            type="radio"
            name="mode"
            value={item.value}
            checked={mode === item.value}
            onChange={() => setMode(item.value)}
            className="mt-1 size-4"
          />
          <span>
            <span className="font-medium">{item.label}</span>
            <span className="block text-xs text-muted-foreground">{item.note}</span>
          </span>
        </label>
      ))}
      {mode === "latest" ? (
        <select
          name="workflowId"
          defaultValue={props.workflowId}
          aria-label="Workflow to follow"
          className="ml-6 h-9 w-full max-w-md rounded-md border bg-background px-2 text-sm"
        >
          {props.workflows.map((workflow) => (
            <option key={workflow} value={workflow}>
              {workflow === "aidlc-v2" ? "aidlc-v2 (this tenant's saves, else SYSTEM)" : workflow}
            </option>
          ))}
        </select>
      ) : null}
      {mode === "pinned" ? (
        <select
          name="version"
          defaultValue={props.pinned ?? props.versions[0]?.value ?? ""}
          aria-label="Version to pin"
          className="ml-6 h-9 w-full max-w-md rounded-md border bg-background px-2 text-sm"
        >
          {props.versions.map((version) => (
            <option key={version.value} value={version.value}>
              {version.label}
            </option>
          ))}
        </select>
      ) : null}
    </fieldset>
  )
}
