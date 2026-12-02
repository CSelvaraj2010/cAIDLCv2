"use client"

import { useActionState, useState, useTransition } from "react"
import { PlusIcon, Trash2Icon } from "lucide-react"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { createWorkflowAction, deleteWorkflowAction, type BlockState } from "@/app/(shell)/tenant/workflows/actions"

function Problem({ state }: { state: BlockState }) {
  return state.error ? (
    <p role="alert" className="text-xs font-medium text-destructive">
      {state.error}
    </p>
  ) : null
}

/** Start blank or fork an existing workflow (slice 48, as the sample). Ids are kebab-case. */
export function NewWorkflowForm({ sources }: { sources: { value: string; label: string }[] }) {
  const [state, action, pending] = useActionState(createWorkflowAction, {})
  return (
    <form action={action} className="flex flex-col gap-2 rounded-lg border p-3">
      <p className="text-sm font-medium">New workflow</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Id</span>
          <Input
            name="workflowId"
            required
            minLength={3}
            maxLength={60}
            pattern="[a-z][a-z0-9]*(-[a-z0-9]+)*"
            title="Lowercase letters, digits and single dashes, starting with a letter"
            placeholder="release-train"
            className="h-8 w-56 font-mono"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium">Start from</span>
          <select name="from" defaultValue="blank" className="h-8 rounded-md border bg-background px-2 text-sm">
            <option value="blank">Start blank (phase skeleton, no stages)</option>
            {sources.map((source) => (
              <option key={source.value} value={source.value}>
                Fork {source.label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" size="sm" disabled={pending}>
          <PlusIcon /> {pending ? "Creating…" : "Create workflow"}
        </Button>
      </div>
      <Problem state={state} />
    </form>
  )
}

/** Deletes a tenant workflow after a confirm. Runs keep their versions; blocks stay in the library. */
export function DeleteWorkflowButton({ workflowId }: { workflowId: string }) {
  const [confirming, setConfirming] = useState(false)
  const [state, setState] = useState<BlockState>({})
  const [pending, start] = useTransition()
  if (!confirming) {
    return (
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Delete ${workflowId}`}>
        <Trash2Icon />
      </Button>
    )
  }
  return (
    <span className="flex flex-col items-end gap-1 text-xs">
      <span className="text-muted-foreground">Delete {workflowId}? Runs keep their versions.</span>
      <span className="flex gap-2">
        <button
          type="button"
          disabled={pending}
          className="font-medium text-destructive"
          onClick={() => start(async () => setState((await deleteWorkflowAction(workflowId)) ?? {}))}
        >
          {pending ? "Deleting…" : "Yes, delete"}
        </button>
        <button type="button" className="text-muted-foreground" onClick={() => setConfirming(false)}>
          Keep
        </button>
      </span>
      <Problem state={state} />
    </span>
  )
}
