import Link from "next/link"
import { NeedsApproval, StatusPill } from "@/components/shell/status"
import { shellContext } from "@/lib/current-space"
import { intentsOf, needsAttention } from "@/lib/runs"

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
              <li key={`${item.runId}:${item.gateId}`} className="flex flex-wrap items-center gap-3 p-3 text-sm">
                <NeedsApproval />
                <Link href={`/intents/${item.runId}`} className="font-medium hover:underline">
                  {item.title}
                </Link>
                <span className="text-muted-foreground">
                  {item.kind}
                  {item.stageId ? `: ${item.stageId}` : ""}
                </span>
                <span className="ml-auto text-xs text-muted-foreground">{item.spaceName}</span>
              </li>
            ))}
            {attention.failed.map((card) => (
              <li key={card.runId} className="flex flex-wrap items-center gap-3 p-3 text-sm">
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
