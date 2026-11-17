import Link from "next/link"
import { NeedsApproval, StatusPill } from "@/components/shell/status"
import { shellContext } from "@/lib/current-space"
import { intentsOf, needsAttention, type IntentCard } from "@/lib/runs"
import { PHASES, phaseKey, phaseTone } from "@/lib/phase"
import { cn } from "@workspace/ui/lib/utils"

export const dynamic = "force-dynamic"

/** Mastra's Overview with "Needs attention" first, then the sample's Dashboard: each space's latest intent. */
export default async function OverviewPage() {
  const { spaces } = await shellContext()
  const attention = await needsAttention(spaces)
  const latest = await Promise.all(
    spaces.map(async (space) => ({ space, intents: await intentsOf(space.id) })),
  )
  // Spaces with active work float to the top, as on the sample's Dashboard.
  latest.sort((a, b) => {
    const activeA = a.intents.some((card) => card.status === "Running" || card.status === "Waiting for input") ? 0 : 1
    const activeB = b.intents.some((card) => card.status === "Running" || card.status === "Waiting for input") ? 0 : 1
    return activeA - activeB || a.space.name.localeCompare(b.space.name)
  })
  const nothing = attention.gates.length === 0 && attention.failed.length === 0
  return (
    <main className="mx-auto max-w-5xl space-y-8 p-6">
      <h1 className="text-xl font-semibold">Overview</h1>

      <section className="space-y-2" aria-labelledby="attention">
        <h2 id="attention" className="text-sm font-medium text-muted-foreground">
          Needs attention
        </h2>
        {nothing ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">Nothing is waiting on you.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {attention.gates.map((item) => (
              <li key={`${item.runId}:${item.gateId}`} className="flex flex-wrap items-center gap-3 border-l-4 border-l-gate p-3 text-sm">
                <NeedsApproval />
                <Link href={`/intents/${item.runId}`} className="font-medium hover:underline">
                  {item.title}
                </Link>
                <span className="text-muted-foreground">
                  {item.kind}
                  {item.stageId ? `: ${item.stageId}` : ""}
                  {item.revision > 0 ? ` · revision ${item.revision} of 3` : ""}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">{item.spaceName}</span>
                <Link
                  href={`/intents/${item.runId}${item.stageId ? `?stage=${item.stageId}` : ""}#gate`}
                  className="rounded-md bg-gate px-2.5 py-1 text-xs font-semibold text-gate-foreground hover:opacity-90"
                >
                  Answer
                </Link>
              </li>
            ))}
            {attention.failed.map((card) => (
              <li key={card.runId} className="flex flex-wrap items-center gap-3 border-l-4 border-l-destructive p-3 text-sm">
                <StatusPill status="Failed" />
                <Link href={`/intents/${card.runId}`} className="font-medium hover:underline">
                  {card.title}
                </Link>
                <span className="text-muted-foreground">{card.currentStage ? `last stage: ${card.currentStage}` : ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="spaces">
        <h2 id="spaces" className="text-sm font-medium text-muted-foreground">
          Spaces
        </h2>
        <ul className="grid gap-3 sm:grid-cols-2">
          {latest.map(({ space, intents }) => {
            const card = intents[0]
            return (
              <li key={space.id} className="rounded-md border p-4 text-sm">
                <div className="flex items-baseline justify-between">
                  <span className="font-medium">{space.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {intents.length} intent{intents.length === 1 ? "" : "s"} · {space.role}
                  </span>
                </div>
                <PhaseStrip intents={intents} />
                {card ? (
                  <div className="mt-2 flex items-center gap-2">
                    <StatusPill status={card.status} />
                    <Link href={`/intents/${card.runId}`} className="truncate hover:underline">
                      {card.title}
                    </Link>
                  </div>
                ) : (
                  <p className="mt-2 text-muted-foreground">No intents yet.</p>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    </main>
  )
}

/** Where a space's intents sit in the AI-DLC lifecycle: one segment per phase, sized by count. */
function PhaseStrip({ intents }: { intents: IntentCard[] }) {
  const counts = PHASES.map((phase) => ({ phase, count: intents.filter((card) => phaseKey(card.column) === phase).length }))
  const total = counts.reduce((sum, entry) => sum + entry.count, 0)
  const completed = intents.filter((card) => card.column === "Completed").length
  return (
    <div className="mt-3 space-y-1.5">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        {counts.map(({ phase, count }) =>
          count > 0 ? <div key={phase} className={phaseTone(phase).bar} style={{ width: `${(count / total) * 100}%` }} /> : null,
        )}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        {counts.map(({ phase, count }) => (
          <li key={phase} className={cn("flex items-center gap-1 capitalize", count > 0 && phaseTone(phase).text)}>
            <span className={cn("size-1.5 rounded-full", count > 0 ? phaseTone(phase).dot : "bg-muted-foreground/30")} aria-hidden />
            {phase} {count}
          </li>
        ))}
        {completed > 0 ? <li className="ml-auto">✓ {completed} completed</li> : null}
      </ul>
    </div>
  )
}
