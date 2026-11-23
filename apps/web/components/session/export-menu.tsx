"use client"

import { useActionState, useEffect, useRef, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { exportLinkAction, type ExportLinkState } from "@/app/(shell)/intents/[runId]/actions"

const choices = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "kiro-cli", label: "Kiro CLI" },
  { id: "kiro-ide", label: "Kiro IDE" },
  { id: "opencode", label: "OpenCode" },
] as const

/**
 * Export (slice 23): the intent's workspace as a ZIP for one CLI, to continue outside cAIDLC. The link
 * lasts 15 minutes. A running run exports its latest completed checkpoint.
 */
export function ExportMenu(props: { runId: string; running: boolean }) {
  const [open, setOpen] = useState(false)
  const [state, action, pending] = useActionState<ExportLinkState, FormData>(exportLinkAction.bind(null, props.runId), {})
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      if (panel.current && !panel.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", close)
    return () => document.removeEventListener("mousedown", close)
  }, [open])
  return (
    <div className="relative" ref={panel}>
      <Button type="button" variant="outline" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        Export
      </Button>
      {open ? (
        <div className="absolute right-0 z-20 mt-2 w-[min(22rem,calc(100vw-2rem))] space-y-3 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md">
          <p className="text-xs text-muted-foreground">
            Download this intent&apos;s workspace to continue in a coding CLI: its state, completed artifacts, questions and
            answers, audit trail and the workflow&apos;s agents and rules.
            {props.running ? " The run is working, so the latest completed checkpoint is exported." : ""} Source code,
            credentials and raw logs are not included, and nothing syncs back.
          </p>
          <form action={action} className="space-y-2">
            <fieldset className="grid grid-cols-2 gap-1.5">
              <legend className="mb-1 text-xs font-medium">Export for</legend>
              {choices.map((choice, index) => (
                <label key={choice.id} className="flex items-center gap-2 text-xs">
                  <input type="radio" name="harness" value={choice.id} defaultChecked={index === 0} className="size-3.5" />
                  {choice.label}
                </label>
              ))}
            </fieldset>
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Preparing…" : "Create download link"}
            </Button>
          </form>
          {state.error ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {state.error}
            </p>
          ) : state.url ? (
            <p role="status" className="text-xs">
              <a href={state.url} className="font-medium text-brand hover:underline" download>
                Download the {choices.find((choice) => choice.id === state.harness)?.label ?? ""} ZIP
              </a>{" "}
              <span className="text-muted-foreground">
                (valid until {state.expires ? new Date(state.expires).toLocaleTimeString() : "15 minutes from now"})
              </span>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
