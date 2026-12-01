"use client"

import { useActionState } from "react"
import { Button } from "@workspace/ui/components/button"
import { acceptIssueAction, type AcceptState } from "@/app/(shell)/intake/actions"

/** Accept: turns a tracker issue into an intent (a draft, or a started run with Auto-start on). */
export function AcceptButton(props: { issueKey: string; kind?: "linear" | "jira"; autoStart: boolean }) {
  const [state, action, pending] = useActionState<AcceptState>(acceptIssueAction.bind(null, props.issueKey, props.kind), {})
  return (
    <form action={action} className="space-y-1 text-right">
      <Button type="submit" size="sm" disabled={pending} title={props.autoStart ? "Auto-start is on: this starts the run now" : "Opens a draft to compose"}>
        {pending ? "Accepting…" : props.autoStart ? "Accept and start" : "Accept"}
      </Button>
      {state.error ? (
        <p role="alert" className="max-w-56 text-xs text-destructive">
          {state.error}
        </p>
      ) : null}
    </form>
  )
}
