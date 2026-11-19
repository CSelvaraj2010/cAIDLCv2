"use client"

import { useActionState, type ReactNode } from "react"
import type { SettingsState } from "@/app/(shell)/settings/actions"

/** A settings form that shows "Saved" or the error under its fields. Server actions do the checking. */
export function ActionForm(props: {
  action: (previous: SettingsState, form: FormData) => Promise<SettingsState>
  children: ReactNode
  className?: string
}) {
  const [state, action, pending] = useActionState(props.action, {})
  return (
    <form action={action} className={props.className} aria-busy={pending}>
      <fieldset disabled={pending} className="contents">
        {props.children}
      </fieldset>
      {state.error ? (
        <p className="mt-2 text-xs font-medium text-destructive" role="alert">
          {state.error}
        </p>
      ) : state.saved ? (
        <p className="mt-2 text-xs text-muted-foreground" role="status">
          Saved.
        </p>
      ) : null}
    </form>
  )
}
