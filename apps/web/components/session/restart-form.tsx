"use client"

import { useActionState, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { restartAction } from "@/app/(shell)/intents/[runId]/actions"
import type { GateFormState } from "@/app/(shell)/intents/[runId]/actions"

/**
 * Restart from this stage (ADR 0008). The stages before it are kept; this stage and everything after it
 * run again in a new run with the guidance. With `revise`, it restarts from the stage that asked the
 * question and the new answer replaces the old one.
 */
export function RestartForm(props: {
  runId: string
  fromStage: string
  /** Stages after fromStage that could run; any can be turned off (Reshape). */
  laterStages: string[]
  /** Whether the run is waiting at a gate: restarting cancels it first. */
  waiting: boolean
  revise?: { text: string; answer: string }
  label?: string
}) {
  const [open, setOpen] = useState(false)
  const [state, action, pending] = useActionState<GateFormState, FormData>(restartAction.bind(null, props.runId), {})
  if (!open) {
    return (
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        {props.label ?? (props.revise ? "Revise answer" : "Restart from this stage")}
      </Button>
    )
  }
  return (
    <form action={action} aria-busy={pending} className="space-y-3 rounded-md border bg-background p-3 text-sm">
      <input type="hidden" name="fromStage" value={props.fromStage} />
      <p className="text-xs text-muted-foreground">
        A new run of this intent keeps the stages before <span className="font-medium text-foreground">{props.fromStage}</span>,
        then runs it and the stages after it again. Their current results are set aside but stay readable on this run.
        {props.waiting ? " This run is waiting, so it is cancelled first." : ""} The new run asks you to approve its plan
        before any stage runs.
      </p>
      {props.revise ? (
        <>
          <input type="hidden" name="revisedText" value={props.revise.text} />
          <div className="space-y-1">
            <span className="block text-xs font-medium">Question</span>
            <p className="text-xs">{props.revise.text}</p>
            <p className="text-xs text-muted-foreground">Answered: {props.revise.answer}</p>
          </div>
          <label className="block space-y-1">
            <span className="block text-xs font-medium">New answer</span>
            <textarea name="revisedAnswer" required rows={2} maxLength={4000} className="w-full rounded-md border bg-background p-2" />
          </label>
        </>
      ) : null}
      <label className="block space-y-1">
        <span className="block text-xs font-medium">
          {props.revise ? "Guidance (optional)" : "What should go differently?"}
        </span>
        <textarea
          name="guidance"
          required={!props.revise}
          rows={3}
          maxLength={4000}
          placeholder="Every restarted stage reads this. Be specific about what to change."
          className="w-full rounded-md border bg-background p-2"
        />
      </label>
      {props.laterStages.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs font-medium">Reshape: turn off later stages</summary>
          <div className="mt-2 grid gap-1 sm:grid-cols-2">
            {props.laterStages.map((stage) => (
              <label key={stage} className="flex items-center gap-2 text-xs">
                <input type="checkbox" name="skipStages" value={stage} className="size-3.5" />
                {stage}
              </label>
            ))}
          </div>
        </details>
      ) : null}
      {state.error ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {state.error}
        </p>
      ) : null}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Restarting…" : props.revise ? "Restart with the new answer" : "Restart"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  )
}
