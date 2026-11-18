"use client"

import { useActionState, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { cancelRunAction, type GateFormState } from "@/app/(shell)/intents/[runId]/actions"

/**
 * Cancel run, as the sample's: for a run that is waiting on a person or has failed. A running stage may
 * hold a live sandbox, so the worker refuses a running run. Asks once inline (no browser dialog).
 */
export function CancelRun({ runId }: { runId: string }) {
  const [state, action, pending] = useActionState<GateFormState, FormData>(cancelRunAction.bind(null, runId), {})
  const [confirming, setConfirming] = useState(false)
  if (state.answered) {
    return (
      <span className="text-xs text-muted-foreground" role="status">
        Cancelled
      </span>
    )
  }
  return (
    <form action={action} className="flex items-center gap-1.5">
      {confirming ? (
        <>
          <span className="text-xs text-muted-foreground">Cancel this run? It cannot be resumed.</span>
          <Button type="submit" size="sm" variant="destructive" disabled={pending}>
            Cancel run
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={pending}>
            Keep it
          </Button>
        </>
      ) : (
        <Button type="button" size="sm" variant="outline" onClick={() => setConfirming(true)}>
          Cancel run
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
