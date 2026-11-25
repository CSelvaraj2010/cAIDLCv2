"use client"

import { useState, useTransition } from "react"
import { Button } from "@workspace/ui/components/button"
import { checkDeliveryAction, retryDeliveryAction, syncTrackerAction, type ReviewActionState } from "@/app/(shell)/review/actions"

/** A Review card's buttons: Check delivery for an open pull request, Retry delivery for a failed one. */
export function ReviewActions(props: { runId: string; kind: "check" | "retry" | "tracker"; canAct: boolean }) {
  const [pending, start] = useTransition()
  const [state, setState] = useState<ReviewActionState>({})
  if (!props.canAct) return null
  const run = () =>
    start(async () => {
      setState(
        await (props.kind === "check"
          ? checkDeliveryAction(props.runId)
          : props.kind === "tracker"
            ? syncTrackerAction(props.runId)
            : retryDeliveryAction(props.runId)),
      )
    })
  return (
    <div className="space-y-1">
      <Button type="button" size="sm" variant={props.kind === "retry" ? "default" : "outline"} disabled={pending} onClick={run}>
        {pending
          ? props.kind === "check"
            ? "Checking…"
            : "Retrying…"
          : props.kind === "check"
            ? "Check delivery"
            : props.kind === "tracker"
              ? "Retry tracker sync"
              : "Retry delivery"}
      </Button>
      {state.error ? (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      ) : state.done ? (
        <p role="status" className="text-xs text-muted-foreground">
          {state.done}
        </p>
      ) : null}
    </div>
  )
}
