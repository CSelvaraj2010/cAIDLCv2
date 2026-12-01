"use client"

import { useState, useTransition } from "react"
import { Button } from "@workspace/ui/components/button"
import { importIssueAction, retryImportAction, type DraftActionState } from "@/app/(shell)/intents/new/actions"

/** Use this issue (slice 44): imports it into the draft and returns to Compose. */
export function ImportIssueButton(props: { draftId: string; issueKey: string; kind?: "linear" | "jira" }) {
  const [state, setState] = useState<DraftActionState>({})
  const [pending, start] = useTransition()
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      <Button
        type="button"
        size="sm"
        disabled={pending}
        onClick={() => start(async () => setState((await importIssueAction(props.draftId, props.issueKey, props.kind)) ?? {}))}
      >
        {pending ? "Importing…" : "Use this issue"}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-destructive">
          {state.error}
        </span>
      ) : null}
    </span>
  )
}

/** Retry import (slice 44, as the sample): attaches the source issue's files still missing. */
export function RetryImportButton(props: { draftId: string }) {
  const [state, setState] = useState<DraftActionState>({})
  const [pending, start] = useTransition()
  return (
    <span className="inline-flex items-center gap-2">
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={() => start(async () => setState(await retryImportAction(props.draftId)))}>
        {pending ? "Retrying…" : "Retry import"}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs text-destructive">
          {state.error}
        </span>
      ) : state.saved ? (
        <span className="text-xs text-muted-foreground">{state.saved}</span>
      ) : null}
    </span>
  )
}
