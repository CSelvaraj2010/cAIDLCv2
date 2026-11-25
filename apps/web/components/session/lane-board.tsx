"use client"

import { useActionState } from "react"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { repairRunAction, type GateFormState } from "@/app/(shell)/intents/[runId]/actions"
import type { LaneBoard as LaneBoardData, LaneCard } from "@/lib/lanes"

const statusWord: Record<LaneCard["status"], string> = {
  READY: "Ready",
  BLOCKED: "Blocked",
  RUNNING: "Running",
  MERGED: "Integrated",
  COMPLETE: "Integrated",
  FAILED: "Failed",
  SKIPPED: "Skipped",
}

const statusTone: Record<LaneCard["status"], string> = {
  READY: "border-muted-foreground/30 text-muted-foreground",
  BLOCKED: "border-muted-foreground/30 text-muted-foreground",
  RUNNING: "border-brand/50 bg-brand/10 text-brand",
  MERGED: "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  COMPLETE: "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  FAILED: "border-destructive/50 bg-destructive/10 text-destructive",
  SKIPPED: "border-muted-foreground/30 text-muted-foreground line-through",
}

function Lane({ lane, skeleton }: { lane: LaneCard; skeleton: boolean }) {
  return (
    <article className={cn("space-y-1.5 rounded-md border bg-background p-3 text-sm", lane.status === "FAILED" && "border-destructive/40")}>
      <div className="flex items-start justify-between gap-2">
        <span className="font-mono text-xs font-medium">{lane.laneId}</span>
        <span className={cn("rounded-full border px-2 py-0.5 text-[11px] font-medium", statusTone[lane.status])}>{statusWord[lane.status]}</span>
      </div>
      {skeleton ? <Badge variant="secondary">Walking skeleton</Badge> : null}
      {lane.dependsOn.length > 0 ? (
        <p className="text-xs text-muted-foreground">
          Depends on <span className="font-mono">{lane.dependsOn.join(", ")}</span>
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">No dependencies</p>
      )}
      {lane.branch ? <p className="truncate font-mono text-[11px] text-muted-foreground" title={lane.branch}>{lane.branch}</p> : null}
      {lane.failure ? <p className="whitespace-pre-wrap rounded bg-destructive/5 p-1.5 font-mono text-[11px] text-destructive">{lane.failure}</p> : null}
    </article>
  )
}

/**
 * The lane board (ADR 0005): one column per wave, the walking skeleton first, then the lanes still waiting.
 * Each lane shows its state ("Integrated" once merged), its dependencies, its branch, and why it failed.
 */
export function LaneBoard(props: { runId: string; board: LaneBoardData; canRepair: boolean }) {
  const [state, action, pending] = useActionState<GateFormState, FormData>(repairRunAction.bind(null, props.runId), {})
  const waves = [...new Set(props.board.lanes.map((lane) => lane.wave).filter((wave): wave is number => wave !== null))].sort((a, b) => a - b)
  const waiting = props.board.lanes.filter((lane) => lane.wave === null)
  const skeletonWave = waves[0]
  const counts = props.board.lanes.reduce<Record<string, number>>((total, lane) => {
    total[statusWord[lane.status]] = (total[statusWord[lane.status]] ?? 0) + 1
    return total
  }, {})
  return (
    <section aria-label="Lane board" className="space-y-4 p-5 text-sm">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 className="font-semibold">Construction lanes</h2>
        <span className="text-xs text-muted-foreground">
          {Object.entries(counts)
            .map(([word, count]) => `${count} ${word.toLowerCase()}`)
            .join(" · ")}
          {props.board.parallelism ? ` · up to ${props.board.parallelism} at once` : ""}
        </span>
        <span className="text-xs text-muted-foreground">
          {props.board.mode
            ? `${props.board.mode.choice === "gated" ? "Gating every batch" : "Continuing autonomously"}${props.board.mode.by ? `, chosen by ${props.board.mode.by}` : ""}`
            : "Autonomy is chosen once the walking skeleton is integrated"}
        </span>
        {props.canRepair && props.board.repairable ? (
          <form action={action} className="ml-auto flex items-center gap-2">
            <Button type="submit" size="sm" variant="outline" disabled={pending}>
              {pending ? "Repairing…" : "Repair execution"}
            </Button>
          </form>
        ) : null}
      </header>
      {state.answered ? <p role="status" className="text-xs text-muted-foreground">{state.answered}</p> : null}
      {state.error ? <p role="alert" className="text-xs font-medium text-destructive">{state.error}</p> : null}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {waves.map((wave) => (
          <div key={wave} className="w-64 shrink-0 space-y-2 rounded-lg border bg-muted/30 p-2">
            <h3 className="px-1 text-xs font-medium text-muted-foreground">
              Wave {wave}
              {wave === skeletonWave ? " · walking skeleton" : ""}
            </h3>
            {props.board.lanes
              .filter((lane) => lane.wave === wave)
              .map((lane) => (
                <Lane key={lane.laneId} lane={lane} skeleton={wave === skeletonWave} />
              ))}
          </div>
        ))}
        {waiting.length > 0 ? (
          <div className="w-64 shrink-0 space-y-2 rounded-lg border border-dashed p-2">
            <h3 className="px-1 text-xs font-medium text-muted-foreground">Not started</h3>
            {waiting.map((lane) => (
              <Lane key={lane.laneId} lane={lane} skeleton={false} />
            ))}
          </div>
        ) : null}
      </div>
    </section>
  )
}
