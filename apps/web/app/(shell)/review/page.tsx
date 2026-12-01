import Link from "next/link"
import { roleAllows } from "@caidlc/core"
import { cn } from "@workspace/ui/lib/utils"
import { ReviewActions } from "@/components/review/review-actions"
import { roleOn } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { reviewCards, type ReviewCard, type ReviewColumn } from "@/lib/review"

export const dynamic = "force-dynamic"

const columns: { id: ReviewColumn; note: string; tone: string }[] = [
  { id: "Needs retry", note: "Delivery failed; the run is holding", tone: "border-t-destructive" },
  { id: "Open", note: "Waiting for review and merge", tone: "border-t-gate" },
  { id: "Merged", note: "Merged; the run finished", tone: "border-t-phase-operation" },
  { id: "Closed", note: "Closed without merging", tone: "border-t-muted-foreground/40" },
]

const hostName: Record<string, string> = { github: "GitHub", "azure-devops": "Azure DevOps", local: "local git" }

function when(iso: string | null): string | null {
  return iso ? new Date(iso).toISOString().slice(11, 16) : null
}

/**
 * Mastra's Review board (slice 26): one card per pull request an intent opened. A card moves to Merged
 * when the host reports the merge, which also finishes the run; Check delivery asks the host now.
 */
export default async function ReviewPage() {
  const { space, person } = await shellContext()
  if (!space) return <main className="p-6 text-sm text-muted-foreground">You are not a member of any space yet.</main>
  const role = await roleOn(person, space.id)
  const canAct = role ? roleAllows(role, "answer") : false
  const cards = await reviewCards(space.id)
  return (
    <main className="w-full space-y-4 p-6 text-sm">
      <header className="flex flex-wrap items-baseline gap-3">
        <h1 className="text-xl font-semibold">Review</h1>
        <span className="text-muted-foreground">{space.name}</span>
        <span className="text-xs text-muted-foreground">Pull requests are checked about once a minute; Check delivery asks now.</span>
      </header>
      {cards.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">
          No pull requests yet. An intent opens one when it finishes its stages and delivers to the space&apos;s repository.
        </p>
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {columns.map((column) => {
            const inColumn = cards.filter((card) => card.column === column.id)
            return (
              <section key={column.id} aria-label={column.id} className="flex min-w-56 flex-1 basis-0 flex-col gap-2">
                <h2 className={cn("border-t-2 px-1 pt-2 text-xs font-semibold", column.tone)}>
                  <span className="flex items-center justify-between">
                    {column.id}
                    <span className="rounded-full bg-muted px-1.5 tabular-nums text-muted-foreground">{inColumn.length}</span>
                  </span>
                  <span className="block font-normal text-muted-foreground">{column.note}</span>
                </h2>
                {inColumn.map((card) => (
                  <Card key={`${card.runId}:${card.repository ?? ""}:${card.number ?? card.head}`} card={card} canAct={canAct} />
                ))}
              </section>
            )
          })}
        </div>
      )}
    </main>
  )
}

/**
 * The tracker issue an intent came from (slice 34): commented on delivery, then on merge Linear moves it to its
 * completed state and Jira gets the merge comment only.
 */
function TrackerLine({ tracker }: { tracker: NonNullable<ReviewCard["tracker"]> }) {
  const said =
    tracker.state === "failed"
      ? `sync failed: ${tracker.error ?? "the tracker could not be reached"}`
      : tracker.state === "merged"
        ? tracker.kind === "jira"
          ? "merge comment posted (Jira status is not changed)"
          : `closed${tracker.completedAs ? ` as ${tracker.completedAs}` : ""}`
        : tracker.state === "commented"
          ? tracker.kind === "jira"
            ? "commented; a merge comment follows"
            : "commented; closes when every pull request merges"
          : "comments when delivery is recorded"
  return (
    <p className={cn("text-xs", tracker.state === "failed" ? "text-destructive" : "text-muted-foreground")}>
      <a href={tracker.url} target="_blank" rel="noreferrer" className="font-mono font-medium text-brand hover:underline">
        {tracker.key}
      </a>{" "}
      {said}
    </p>
  )
}

function Card({ card, canAct }: { card: ReviewCard; canAct: boolean }) {
  return (
    <article className="space-y-2 rounded-md border bg-card p-3 shadow-sm">
      <Link href={`/intents/${card.runId}?tab=changes`} className="block font-medium leading-snug hover:underline">
        {card.title}
      </Link>
      {card.column === "Needs retry" ? (
        <p className="line-clamp-3 text-xs text-destructive" title={card.error ?? undefined}>
          {card.error ?? "Delivery failed."}
        </p>
      ) : (
        <div className="space-y-0.5 text-xs text-muted-foreground">
          <p>
            {card.url ? (
              <a href={card.url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                {card.number ? `#${card.number}` : "Pull request"} on {hostName[card.host] ?? card.host}
              </a>
            ) : (
              <span>
                Branch on {hostName[card.host] ?? card.host}
                {card.repository ? ` in ${card.repository}` : ""}
              </span>
            )}
            {card.units.length > 0 ? ` for ${card.units.join(", ")}` : ""}
          </p>
          <p className="truncate font-mono" title={card.head}>
            {card.head}
            {card.base ? ` into ${card.base}` : ""}
          </p>
          {card.column === "Open" && card.nextCheckAt ? <p>Next check {when(card.nextCheckAt)}</p> : null}
        </div>
      )}
      {card.tracker ? <TrackerLine tracker={card.tracker} /> : null}
      {card.tracker?.state === "failed" ? <ReviewActions runId={card.runId} kind="tracker" canAct={canAct} /> : null}
      {card.column === "Needs retry" ? (
        <ReviewActions runId={card.runId} kind="retry" canAct={canAct} />
      ) : card.column === "Open" ? (
        <ReviewActions runId={card.runId} kind="check" canAct={canAct} />
      ) : null}
    </article>
  )
}
