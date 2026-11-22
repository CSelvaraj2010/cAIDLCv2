"use client"

import { useActionState, useEffect, useRef, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { autoStartAction } from "@/app/(shell)/intents/new/actions"

/**
 * New intent while Auto-start is on: describe the intent and it starts at once with the space's default
 * scope. Compose is still there for anyone who wants to set the scope, depth or attachments by hand.
 */
export function AutoStartForm(props: { scopeId: string; composeAction: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [state, action, pending] = useActionState(autoStartAction, {})
  const text = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (open) text.current?.focus()
  }, [open])
  return (
    <div className="relative">
      <Button type="button" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        + New intent
      </Button>
      {open ? (
        <form
          action={action}
          aria-busy={pending}
          onKeyDown={(event) => {
            if (event.key === "Escape") setOpen(false)
          }}
          className="absolute right-0 z-20 mt-2 w-[min(28rem,calc(100vw-2rem))] space-y-2 rounded-md border bg-popover p-3 text-sm text-popover-foreground shadow-md"
        >
          <label className="block space-y-1">
            <span className="text-xs font-medium">What should this intent do?</span>
            <textarea
              ref={text}
              name="text"
              required
              rows={4}
              maxLength={20_000}
              disabled={pending}
              className="w-full rounded-md border bg-background p-2"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Auto-start is on: this starts now with the <span className="font-medium text-foreground">{props.scopeId}</span> scope.
          </p>
          {state.error ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {state.error}
            </p>
          ) : null}
          <div className="flex items-center gap-2">
            <Button type="submit" size="sm" disabled={pending}>
              {pending ? "Starting…" : "Start intent"}
            </Button>
            <Button type="submit" size="sm" variant="ghost" formAction={props.composeAction} formNoValidate disabled={pending}>
              Compose instead
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}
