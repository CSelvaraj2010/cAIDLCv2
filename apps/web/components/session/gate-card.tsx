"use client"

import { useActionState, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { answerGateAction, type GateFormState } from "@/app/(shell)/intents/[runId]/actions"

type Option = "approve" | "request-changes" | "accept-as-is" | "skip-to" | "retry" | "skip" | "autonomous" | "gated" | "abort"

const kindLabel: Record<string, { title: string; ask: string }> = {
  "plan-approval": {
    title: "Plan approval",
    ask: "Approve the plan to start the stages. Notes you add here go to every stage.",
  },
  "summary-confirmation": {
    title: "Summary confirmation",
    ask: "Is this stage's summary right? Ask for changes and the stage runs again with your note.",
  },
  "stage-approval": {
    title: "Stage approval",
    ask: "Approve the stage's work, or ask for changes and it runs again with your feedback.",
  },
  "human-gate": { title: "Final approval", ask: "Approve to finish the run." },
  "stage-failed": {
    title: "Stage failed",
    ask: "This attempt failed, so the run is holding here. Retry runs the stage again as its next attempt; Skip marks it skipped and carries on. Cancel run stops the whole run.",
  },
  "delivery-failed": {
    title: "Delivery failed",
    ask: "The pull requests could not be opened, so the run is holding here. Retry delivery tries again; Finish without it skips delivery and goes to final approval.",
  },
  "lane-skeleton": {
    title: "Walking skeleton integrated",
    ask: "The first unit is built and integrated. Continue the other lanes autonomously, or open a gate after every batch so you can look at each one. Request changes runs it again with your feedback, up to 3 times. Abort stops the run here.",
  },
  "lane-batch": {
    title: "Batch integrated",
    ask: "This batch of lanes is integrated into the intent branch. Approve to start the next batch, request changes to run these lanes again with your feedback (up to 3 times), or abort the run.",
  },
  "lane-halt": {
    title: "A lane failed",
    ask: "New lanes are on hold. Retry runs the failed lanes again; Skip drops them and every lane that depends on them; Abort stops the run.",
  },
  "phase-boundary": {
    title: "Phase check",
    ask: "The phase check found blocking gaps, so the next phase has not started. Send the stage that closed the phase back with the findings, or carry on and record them.",
  },
}

/**
 * The Collaborative gate card: what is being decided, which revision this is, and the decisions the
 * gate offers. Request changes needs feedback; skip-to picks a later stage.
 */
export function GateCard(props: {
  runId: string
  kind: string
  stageId?: string
  revision: number
  maxRevisions: number
  options: Option[]
  laterStages: string[]
  canAnswer: boolean
  /** A stage-failed gate: the error the attempt ended with. */
  error?: string
  /** A NOT-READY review's required actions, offered as change-request feedback. */
  suggestedFeedback?: string | null
  /** Plan approval: stages not run yet, which approving can turn off (Reshape, slice 21). */
  reshapeStages?: string[]
}) {
  const [state, action, pending] = useActionState<GateFormState, FormData>(answerGateAction.bind(null, props.runId), {})
  const [skipTo, setSkipTo] = useState(props.laterStages[0] ?? "")
  const [feedback, setFeedback] = useState("")
  const label = kindLabel[props.kind] ?? { title: "Question", ask: "Answer to continue." }
  const offers = (option: Option) => props.options.includes(option)
  const lastRevision = props.revision >= props.maxRevisions

  return (
    <section
      id="gate"
      aria-label={label.title}
      className="rounded-md border border-l-4 border-gate/50 border-l-gate bg-gate/10 p-4 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-gate px-2 py-0.5 text-xs font-semibold text-gate-foreground">
          <span aria-hidden>◆</span> {label.title}
        </span>
        {props.stageId ? <span className="font-medium">{props.stageId}</span> : null}
        {props.kind !== "plan-approval" && props.kind !== "human-gate" && !props.kind.startsWith("lane-") ? (
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground" title="Revisions used">
            {props.revision === 0 ? "First run" : `Revision ${props.revision} of ${props.maxRevisions}`}
            <span className="flex gap-0.5" aria-hidden>
              {Array.from({ length: props.maxRevisions }, (_, index) => (
                <span key={index} className={cn("h-1.5 w-3 rounded-full", index < props.revision ? "bg-gate" : "bg-muted-foreground/25")} />
              ))}
            </span>
          </span>
        ) : null}
      </header>
      <p className="mt-2 text-muted-foreground">{label.ask}</p>
      {props.error ? (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap rounded border border-destructive/30 bg-destructive/5 p-2 font-mono text-xs text-destructive">
          {props.error}
        </pre>
      ) : null}
      {lastRevision && offers("accept-as-is") ? (
        <p className="mt-1 text-xs text-muted-foreground">
          This stage has used all {props.maxRevisions} revisions. Approve it, or accept it as-is with a note on what is still open.
        </p>
      ) : null}

      {!props.canAnswer ? (
        <p className="mt-3 text-xs text-muted-foreground">Your role in this space can read this run but not answer its gates.</p>
      ) : state.answered ? (
        <p className="mt-3 text-xs font-medium" role="status">
          Answered. The run is resuming…
        </p>
      ) : (
        <form action={action} className="mt-3 space-y-3">
          <label className="block space-y-1">
            <span className="text-xs font-medium">
              {offers("request-changes") ? "Feedback (needed to request changes)" : "Note (optional)"}
            </span>
            <textarea
              name="feedback"
              value={feedback}
              onChange={(event) => setFeedback(event.target.value)}
              rows={3}
              maxLength={4000}
              placeholder={offers("request-changes") ? "What should change? Be specific: the agent revises from this." : "Anything the next stages should know"}
              className="w-full rounded-md border bg-background p-2 text-sm"
            />
          </label>
          {props.suggestedFeedback && offers("request-changes") ? (
            <button
              type="button"
              onClick={() => setFeedback(props.suggestedFeedback ?? "")}
              className="text-xs font-medium text-brand hover:underline"
            >
              {props.kind === "phase-boundary" ? "Use the phase check's findings as feedback" : "Use the review’s findings as feedback"}
            </button>
          ) : null}
          {offers("skip-to") ? <input type="hidden" name="skipTo" value={skipTo} /> : null}
          {props.kind === "plan-approval" && (props.reshapeStages?.length ?? 0) > 1 ? (
            <details className="rounded-md border bg-background/60 p-2">
              <summary className="cursor-pointer text-xs font-medium">Reshape: turn off stages</summary>
              <p className="mt-1 text-xs text-muted-foreground">
                Ticked stages are skipped when you approve the plan. Everything else runs in order.
              </p>
              <div className="mt-2 grid gap-1 sm:grid-cols-2">
                {props.reshapeStages?.map((stage) => (
                  <label key={stage} className="flex items-center gap-2 text-xs">
                    <input type="checkbox" name="skipStages" value={stage} className="size-3.5" />
                    {stage}
                  </label>
                ))}
              </div>
            </details>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {offers("approve") ? (
              <Button type="submit" name="decision" value="approve" disabled={pending}>
                {props.kind === "plan-approval" ? "Approve plan" : "Approve"}
              </Button>
            ) : null}
            {offers("autonomous") ? (
              <Button type="submit" name="decision" value="autonomous" disabled={pending}>
                Continue autonomously
              </Button>
            ) : null}
            {offers("gated") ? (
              <Button type="submit" name="decision" value="gated" variant="outline" disabled={pending}>
                Gate every batch
              </Button>
            ) : null}
            {offers("retry") ? (
              <Button type="submit" name="decision" value="retry" disabled={pending}>
                {props.kind === "delivery-failed" ? "Retry delivery" : props.kind === "lane-halt" ? "Retry failed lanes" : "Retry stage"}
              </Button>
            ) : null}
            {offers("skip") ? (
              <Button type="submit" name="decision" value="skip" variant="outline" disabled={pending}>
                {props.kind === "delivery-failed" ? "Finish without it" : props.kind === "lane-halt" ? "Skip failed lanes" : "Skip stage"}
              </Button>
            ) : null}
            {offers("abort") ? (
              <Button type="submit" name="decision" value="abort" variant="destructive" disabled={pending}>
                Abort run
              </Button>
            ) : null}
            {offers("request-changes") ? (
              <Button type="submit" name="decision" value="request-changes" variant="outline" disabled={pending}>
                Request changes
              </Button>
            ) : null}
            {offers("accept-as-is") ? (
              <Button type="submit" name="decision" value="accept-as-is" variant="outline" disabled={pending}>
                {props.kind === "phase-boundary" ? "Carry on anyway" : "Accept as-is"}
              </Button>
            ) : null}
            {offers("skip-to") && props.laterStages.length > 0 ? (
              <span className="ml-auto flex items-center gap-1.5">
                <select
                  aria-label={props.kind === "plan-approval" ? "Start from" : "Skip to"}
                  value={skipTo}
                  onChange={(event) => setSkipTo(event.target.value)}
                  className="h-8 rounded-md border bg-background px-2 text-xs"
                >
                  {props.laterStages.map((stage) => (
                    <option key={stage} value={stage}>
                      {stage}
                    </option>
                  ))}
                </select>
                <Button type="submit" name="decision" value="skip-to" variant="ghost" size="sm" disabled={pending}>
                  {props.kind === "plan-approval" ? "Start there" : "Skip to it"}
                </Button>
              </span>
            ) : null}
          </div>
          {pending ? (
            <p className="text-xs text-muted-foreground" role="status">
              Sending…
            </p>
          ) : null}
          {state.error ? (
            <p className="text-xs font-medium text-destructive" role="alert">
              {state.error}
            </p>
          ) : null}
        </form>
      )}
    </section>
  )
}
