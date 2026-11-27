import { cn } from "@workspace/ui/lib/utils"
import Link from "next/link"
import type { ChainRun, Observability, SensorCell, StageTrace } from "@/lib/observe"
import { PHASES, phaseKey, phaseTone } from "@/lib/phase"

export function duration(ms: number): string {
  if (ms <= 0) return "0s"
  if (ms < 1000) return `${Math.round(ms)}ms`
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`
}

const tokens = (count: number) => (count >= 1_000_000 ? `${(count / 1_000_000).toFixed(1)}M` : count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count))
const cost = (usd: number | null) => (usd === null ? "unavailable" : usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`)

const verdictMark: Record<SensorCell["verdict"], { mark: string; className: string; label: string }> = {
  passed: { mark: "✓", className: "bg-phase-operation/15 text-phase-operation", label: "passed" },
  failed: { mark: "✕", className: "bg-destructive/15 text-destructive", label: "failed" },
  could_not_run: { mark: "?", className: "bg-muted text-muted-foreground", label: "inconclusive" },
}

/** Studio-style metrics and traces for one run: where the time went, what it cost, which checks held. */
export function ObservabilityView({
  data,
  stagePhase,
  chain,
}: {
  data: Observability
  stagePhase: Map<string, string>
  /** The intent's restart chain (ADR 0008), when it has more than one run. */
  chain?: { runs: ChainRun[]; costUsd: number | null; unknownCostCalls: number }
}) {
  if (data.stages.length === 0 || data.start === null) {
    return <p className="p-6 text-sm text-muted-foreground">No stage has started, so there is nothing to measure yet.</p>
  }
  const now = Date.now()
  const end = data.end ?? Math.max(now, ...data.stages.map((stage) => stage.end ?? now))
  const span = Math.max(1, end - data.start)
  const wall = end - data.start
  const phaseOf = (stage: StageTrace) => phaseKey(stagePhase.get(stage.stageId)) ?? "initialization"
  const groups = PHASES.map((phase) => ({ phase, stages: data.stages.filter((stage) => phaseOf(stage) === phase) })).filter(
    (group) => group.stages.length > 0,
  )
  const pct = (at: number) => `${((at - data.start!) / span) * 100}%`
  const width = (from: number, to: number) => `${Math.max(0.4, ((to - from) / span) * 100)}%`
  const ticks = [0, 0.25, 0.5, 0.75, 1]

  return (
    <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-5 text-sm">
      <section aria-label="Totals" className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-7">
        <Kpi label="Wall clock" value={duration(wall)} note={data.end ? "start to finish" : "so far"} />
        <Kpi label="Agent time" value={duration(data.totals.agentMs)} note={`${data.stages.length} stages`} />
        <Kpi label="Waiting on people" value={duration(data.totals.waitMs)} note="gates and confirmations" tone="gate" />
        <Kpi
          label="Engine and queue"
          value={duration(Math.max(0, wall - data.totals.agentMs - data.totals.waitMs))}
          note="sandboxes, git, checks, queueing"
        />
        <Kpi label="Input tokens" value={tokens(data.totals.inputTokens)} note={`${tokens(data.totals.cacheReadTokens)} cache reads`} />
        <Kpi label="Output tokens" value={tokens(data.totals.outputTokens)} />
        <Kpi
          label={data.totals.unknownCostCalls > 0 ? "Cost (at least)" : "Cost"}
          value={cost(data.totals.costUsd)}
          note={[
            data.totals.reviewCostUsd !== null ? `${cost(data.totals.reviewCostUsd)} reviewers` : null,
            data.totals.unknownCostCalls > 0
              ? `${data.totals.unknownCostCalls} of ${data.totals.usageCalls} calls unpriced`
              : (data.stages.find((stage) => stage.model)?.model ?? null),
          ]
            .filter(Boolean)
            .join(", ")}
        />
      </section>
      {data.totals.unknownCostCalls > 0 ? (
        <p className="-mt-3 text-xs text-muted-foreground">
          The CLI did not report a price for {data.totals.unknownCostCalls} agent call(s), so the cost shown leaves them out.
          Their tokens are counted.
        </p>
      ) : null}
      {chain && chain.runs.length > 1 ? (
        <section aria-labelledby="chain" className="space-y-2">
          <h2 id="chain" className="font-semibold">
            This intent across restarts
          </h2>
          <p className="text-xs text-muted-foreground">
            A restart is a new run of the same intent, so the intent&apos;s cost is what every run in the chain spent.
          </p>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 text-left font-normal">Run</th>
                  <th className="px-3 py-1.5 text-left font-normal">Restarted from</th>
                  <th className="px-3 py-1.5 text-left font-normal">Status</th>
                  <th className="px-3 py-1.5 text-right font-normal">Cost</th>
                </tr>
              </thead>
              <tbody>
                {chain.runs.map((run) => (
                  <tr key={run.runId} className={cn("border-t", run.current && "bg-brand/5")}>
                    <td className="px-3 py-1.5 font-mono">
                      {run.current ? (
                        <span>{run.runId} (this run)</span>
                      ) : (
                        <Link href={`/intents/${run.runId}?tab=cost`} className="text-brand hover:underline">
                          {run.runId}
                        </Link>
                      )}
                    </td>
                    <td className="px-3 py-1.5">{run.fromStage ?? "first run"}</td>
                    <td className="px-3 py-1.5">{run.status.toLowerCase()}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums">
                      {cost(run.costUsd)}
                      {run.unknownCostCalls > 0 ? ` + ${run.unknownCostCalls} unpriced` : ""}
                    </td>
                  </tr>
                ))}
                <tr className="border-t font-semibold">
                  <td className="px-3 py-1.5" colSpan={3}>
                    Intent total
                  </td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {cost(chain.costUsd)}
                    {chain.unknownCostCalls > 0 ? ` + ${chain.unknownCostCalls} unpriced` : ""}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section aria-labelledby="gantt" className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 id="gantt" className="font-semibold">
            Execution progress
          </h2>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="h-2 w-5 rounded-sm bg-phase-inception" aria-hidden /> stage running, in its phase colour
          </span>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="h-2 w-5 rounded-sm bg-gate" aria-hidden /> waiting on a person
          </span>
        </div>
        <div className="rounded-md border">
          <div className="grid grid-cols-[13rem_minmax(0,1fr)_14rem] border-b bg-muted/40 text-[11px] text-muted-foreground">
            <div className="px-3 py-1.5">Stage</div>
            <div className="relative h-full">
              {ticks.map((tick) => (
                <span
                  key={tick}
                  className={cn("absolute top-1.5 tabular-nums", tick === 1 ? "-translate-x-full" : tick > 0 && "-translate-x-1/2")}
                  style={{ left: `${tick * 100}%` }}
                >
                  {duration(span * tick)}
                </span>
              ))}
            </div>
            <div className="grid grid-cols-3 px-3 py-1.5 text-right">
              <span>Time</span>
              <span>Tokens</span>
              <span>Cost</span>
            </div>
          </div>
          {groups.map(({ phase, stages }) => {
            const tone = phaseTone(phase)
            return (
              <div key={phase} className="border-b last:border-b-0">
                <div className={cn("flex items-center gap-1.5 px-3 pt-2 text-[11px] font-semibold capitalize", tone.text)}>
                  <span className={cn("size-2 rounded-full", tone.dot)} aria-hidden />
                  {phase}
                </div>
                {stages.map((stage) => {
                  const stageEnd = stage.end ?? now
                  return (
                    <div key={stage.stageInstanceId} className="grid grid-cols-[13rem_minmax(0,1fr)_14rem] items-center hover:bg-muted/30">
                      <div className="truncate px-3 py-1.5" title={stage.unit ? `${stage.stageId} for ${stage.unit}` : stage.stageId}>
                        {stage.stageId}
                        {stage.unit ? <span className="ml-1 rounded bg-muted px-1 text-[10px] text-muted-foreground">{stage.unit}</span> : null}
                        {stage.attempt > 1 ? <span className="ml-1 text-xs text-muted-foreground">×{stage.attempt}</span> : null}
                        {stage.failedAttempts > 0 ? (
                          <span className="ml-1 text-xs text-destructive" title="Attempts that failed and were held">
                            {stage.failedAttempts} failed
                          </span>
                        ) : null}
                      </div>
                      <div className="relative h-5">
                        {ticks.slice(1, -1).map((tick) => (
                          <span key={tick} className="absolute inset-y-0 border-l border-dashed border-border" style={{ left: `${tick * 100}%` }} />
                        ))}
                        <div
                          className={cn("absolute inset-y-1 rounded-sm", tone.bar, stage.end === null && "animate-pulse")}
                          style={{ left: pct(stage.start), width: width(stage.start, stageEnd) }}
                          title={`${stage.stageId}: ${duration(stageEnd - stage.start)}`}
                        />
                        {stage.waits.map((wait) => (
                          <div
                            key={wait.gateId}
                            className="absolute inset-y-0.5 rounded-sm bg-gate ring-1 ring-background"
                            style={{ left: pct(wait.from), width: width(wait.from, wait.to ?? now) }}
                            title={`${wait.kind}: waited ${duration((wait.to ?? now) - wait.from)}`}
                          />
                        ))}
                      </div>
                      <div className="grid grid-cols-3 px-3 py-1.5 text-right text-xs tabular-nums text-muted-foreground">
                        <span>{stage.durationMs !== null ? duration(stage.durationMs) : duration(stageEnd - stage.start)}</span>
                        <span>{tokens(stage.inputTokens + stage.outputTokens)}</span>
                        <span
                          title={[
                            stage.reviewCostUsd !== null ? `reviewers ${cost(stage.reviewCostUsd)}` : null,
                            stage.unknownCostCalls > 0 ? `${stage.unknownCostCalls} call(s) unpriced` : null,
                          ]
                            .filter(Boolean)
                            .join(", ") || undefined}
                        >
                          {cost(stage.costUsd)}
                          {stage.unknownCostCalls > 0 ? "+" : ""}
                        </span>
                      </div>
                    </div>
                  )
                })}
              </div>
            )
          })}
        </div>
      </section>

      <section aria-labelledby="sensors" className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 id="sensors" className="font-semibold">
            Sensors
          </h2>
          <span className="text-xs text-muted-foreground">
            Stage × sensor. A heavy border is a blocking sensor; the rest are advisory. Hover a cell for its detail.
          </span>
        </div>
        {data.sensors.length === 0 ? (
          <p className="text-muted-foreground">No sensor has reported for this run.</p>
        ) : (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 text-left font-medium">Stage</th>
                  {data.sensors.map((sensor) => (
                    <th key={sensor} className="px-2 py-1.5 text-center font-medium">
                      {sensor}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.stages.map((stage) => {
                  const cells = data.matrix.get(stage.stageInstanceId)
                  return (
                    <tr key={stage.stageInstanceId} className="border-t">
                      <td className={cn("border-l-4 px-3 py-1", phaseTone(phaseOf(stage)).rule)}>{stage.stageId}{stage.unit ? ` · ${stage.unit}` : ""}</td>
                      {data.sensors.map((sensor) => {
                        const cell = cells?.get(sensor)
                        if (!cell) {
                          return (
                            <td key={sensor} className="px-2 py-1 text-center text-muted-foreground/40">
                              ·
                            </td>
                          )
                        }
                        const mark = verdictMark[cell.verdict]
                        return (
                          <td key={sensor} className="px-2 py-1 text-center">
                            <span
                              className={cn(
                                "inline-flex size-6 items-center justify-center rounded font-semibold",
                                mark.className,
                                cell.severity === "blocking" && "ring-2 ring-current",
                              )}
                              title={`${sensor} ${mark.label} (${cell.severity}): ${cell.detail}`}
                            >
                              {mark.mark}
                            </span>
                          </td>
                        )
                      })}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}

function Kpi({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: "gate" }) {
  return (
    <div className={cn("rounded-md border p-3", tone === "gate" && "border-l-4 border-l-gate")}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {note ? <div className="truncate text-[11px] text-muted-foreground">{note}</div> : null}
    </div>
  )
}
