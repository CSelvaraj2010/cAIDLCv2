"use client"

import { useActionState, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { deleteIntentAction, type GateFormState } from "@/app/(shell)/intents/[runId]/actions"

/**
 * Delete intent (slice 38, as the sample): for a space's Owners and Admins, when the run is not mid-stage.
 * Asks once inline (no browser dialog) and says what goes and what stays.
 */
export function DeleteIntent({ runId, runs }: { runId: string; runs: number }) {
  const [state, action, pending] = useActionState<GateFormState, FormData>(deleteIntentAction.bind(null, runId), {})
  const [confirming, setConfirming] = useState(false)
  return (
    <form action={action} className="flex items-center gap-1.5">
      {confirming ? (
        <>
          <span className="max-w-72 text-xs text-muted-foreground">
            Delete this intent{runs > 1 ? ` and its ${runs} runs` : ""}: its artifacts, graph, discussions and history? Branches already
            pushed stay. This cannot be undone.
          </span>
          <Button type="submit" size="sm" variant="destructive" disabled={pending}>
            {pending ? "Deleting…" : "Yes, delete"}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
            Keep it
          </Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(true)}>
          Delete
        </Button>
      )}
      {state.error ? (
        <span className="text-xs font-medium text-destructive" role="alert">
          {state.error}
        </span>
      ) : null}
    </form>
  )
}
