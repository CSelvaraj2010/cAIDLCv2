"use client"

import { useState, useTransition } from "react"
import { Button } from "@workspace/ui/components/button"
import type { PlatformState } from "@/app/(shell)/platform/settings/actions"

/** One button that runs a bound server action and shows its refusal under it. */
export function ActionButton(props: {
  action: () => Promise<PlatformState>
  label: string
  pendingLabel?: string
  variant?: "default" | "outline" | "ghost" | "destructive"
  ariaLabel?: string
}) {
  const [state, setState] = useState<PlatformState>({})
  const [pending, start] = useTransition()
  return (
    <span className="inline-flex flex-col items-end gap-0.5">
      <Button
        type="button"
        size="sm"
        variant={props.variant ?? "outline"}
        disabled={pending}
        aria-label={props.ariaLabel}
        onClick={() => start(async () => setState(await props.action()))}
      >
        {pending ? (props.pendingLabel ?? "Saving…") : props.label}
      </Button>
      {state.error ? (
        <span role="alert" className="text-xs font-medium text-destructive">
          {state.error}
        </span>
      ) : null}
    </span>
  )
}
