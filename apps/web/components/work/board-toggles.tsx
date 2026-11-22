"use client"

import { useState, useTransition } from "react"
import type { BoardToggle, BoardToggleId } from "@caidlc/core"
import { cn } from "@workspace/ui/lib/utils"
import { setBoardToggleAction } from "@/app/(shell)/settings/actions"

const labels: Record<BoardToggleId, { label: string; hint: string }> = {
  autoStart: {
    label: "Auto-start runs",
    hint: "A new intent starts at once with the space's default scope, instead of waiting as a draft.",
  },
  autoApprovePlans: {
    label: "Auto-approve plans",
    hint: "Approves the plan of runs that start from now on. Stage approvals, questions and every other gate still wait for a member.",
  },
}

function setByLine(toggle: BoardToggle): string | null {
  if (!toggle.setBy) return null
  return `${toggle.on ? "Turned on" : "Turned off"} by ${toggle.setBy.name}`
}

/**
 * The Work board's two automation toggles (ADR 0007). An Owner or Admin flips them; everyone else sees
 * their state. Runs already open keep the value they copied when they started.
 */
export function BoardToggles(props: {
  spaceId: string
  canEdit: boolean
  autoStart: BoardToggle
  autoApprovePlans: BoardToggle
  layout?: "inline" | "stacked"
}) {
  const [pending, start] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const stacked = props.layout === "stacked"
  const flip = (toggle: BoardToggleId, on: boolean) => {
    setError(null)
    start(async () => {
      const result = await setBoardToggleAction(props.spaceId, toggle, on)
      if (result.error) setError(result.error)
    })
  }
  return (
    <div className={cn("text-sm", stacked ? "space-y-3" : "flex flex-wrap items-center gap-x-4 gap-y-1")}>
      {(["autoStart", "autoApprovePlans"] as const).map((id) => {
        const toggle = props[id]
        const line = setByLine(toggle)
        return (
          <div key={id} className={cn("flex gap-2", stacked ? "items-start" : "items-center")}>
            <button
              type="button"
              role="switch"
              aria-checked={toggle.on}
              aria-label={labels[id].label}
              title={props.canEdit ? labels[id].hint : `${labels[id].hint} Only an Owner or Admin can change it.`}
              disabled={!props.canEdit || pending}
              onClick={() => flip(id, !toggle.on)}
              className={cn(
                "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed",
                toggle.on ? "border-brand bg-brand" : "border-input bg-muted",
                !props.canEdit && "opacity-70",
                stacked && "mt-0.5",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "inline-block size-3.5 rounded-full bg-background shadow-sm transition-transform",
                  toggle.on ? "translate-x-[18px]" : "translate-x-[2px]",
                )}
              />
            </button>
            <span className={stacked ? "space-y-0.5" : undefined}>
              <span className={cn(stacked ? "block font-medium" : "text-muted-foreground", toggle.on && !stacked && "text-foreground")}>
                {labels[id].label}
              </span>
              {stacked ? (
                <>
                  <span className="block text-xs text-muted-foreground">{labels[id].hint}</span>
                  {line ? <span className="block text-xs text-muted-foreground">{line}.</span> : null}
                </>
              ) : null}
            </span>
          </div>
        )
      })}
      {error ? (
        <p role="alert" className={cn("text-xs font-medium text-destructive", !stacked && "basis-full")}>
          {error}
        </p>
      ) : null}
    </div>
  )
}
