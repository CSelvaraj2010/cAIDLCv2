import { cn } from "@workspace/ui/lib/utils"
import { phaseTone } from "@/lib/phase"

/** One word and one colour per intent state, everywhere in the shell. */
const tone: Record<string, string> = {
  Draft: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200",
  Running: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200",
  "Waiting for input": "bg-gate/20 text-gate-foreground dark:text-gate",
  Completed: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  Failed: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200",
  Cancelled: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
}

export function StatusPill({ status, className }: { status: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", tone[status], className)}>
      {status}
    </span>
  )
}

/** Mastra's card state: an open gate reads as a request to the viewer, not as "running". */
export function NeedsApproval() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-gate px-2 py-0.5 text-xs font-semibold text-gate-foreground">
      <span aria-hidden>◆</span>
      needs your approval
    </span>
  )
}

/** Stage progress, filled in the hue of the phase the run is in. */
export function Progress({ done, total, phase }: { done: number; total: number; phase?: string | null }) {
  const percent = total > 0 ? Math.round((done / total) * 100) : 0
  return (
    <div className="flex items-center gap-2" title={`${done} of ${total} stages done`}>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full", phaseTone(phase).bar)} style={{ width: `${percent}%` }} />
      </div>
      <span className="text-xs tabular-nums text-muted-foreground">
        {done}/{total}
      </span>
    </div>
  )
}
