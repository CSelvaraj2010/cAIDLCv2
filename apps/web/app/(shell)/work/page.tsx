import Link from "next/link"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import { NeedsApproval, Progress, StatusPill } from "@/components/shell/status"
import { shellContext } from "@/lib/current-space"
import { columns, intentsOf, type IntentCard } from "@/lib/runs"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** Mastra's Work board with AI-DLC phases as columns; the List view is the sample's Space page. */
export default async function WorkPage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams
  const view = one(params.view) === "list" ? "list" : "board"
  const q = one(params.q) ?? ""
  const { space } = await shellContext()
  if (!space) {
    return <main className="p-6 text-sm text-muted-foreground">You are not a member of any space yet.</main>
  }
  const cards = await intentsOf(space.id, q)
  const link = (next: Record<string, string>) => {
    const query = new URLSearchParams({ ...(q ? { q } : {}), ...(view === "list" ? { view } : {}), ...next })
    for (const [key, value] of [...query.entries()]) if (!value) query.delete(key)
    const text = query.toString()
    return text ? `/work?${text}` : "/work"
  }
  return (
    <main className="space-y-4 p-6">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Work</h1>
        <span className="text-sm text-muted-foreground">{space.name}</span>
        <div className="ml-auto flex items-center gap-2 text-sm">
          <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="View">
            <Link href={link({ view: "" })} className={view === "board" ? "rounded bg-muted px-2 py-1 font-medium" : "px-2 py-1"}>
              Board
            </Link>
            <Link href={link({ view: "list" })} className={view === "list" ? "rounded bg-muted px-2 py-1 font-medium" : "px-2 py-1"}>
              List
            </Link>
          </div>
          <form action="/work" className="flex">
            {view === "list" ? <input type="hidden" name="view" value="list" /> : null}
            <input
              name="q"
              defaultValue={q}
              placeholder="Search intents or run ids"
              aria-label="Search"
              className="h-8 w-60 rounded-md border bg-background px-2"
            />
          </form>
        </div>
      </header>
      {cards.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
          {q ? `No intent matches "${q}".` : "No intents in this space yet. Start one from the worker until New Intent arrives."}
        </p>
      ) : view === "board" ? (
        <Board cards={cards} />
      ) : (
        <List cards={cards} />
      )}
    </main>
  )
}

function Board({ cards }: { cards: IntentCard[] }) {
  // Phase columns always show; Draft and Cancelled only when they hold a card.
  const shown = columns.filter((column) => !["Draft", "Cancelled"].includes(column) || cards.some((card) => card.column === column))
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {shown.map((column) => {
        const inColumn = cards.filter((card) => card.column === column)
        return (
          <section key={column} className="flex min-w-44 flex-1 basis-0 flex-col gap-2" aria-label={column}>
            <h2 className="flex items-baseline justify-between px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
              {column}
              <span className="tabular-nums">{inColumn.length}</span>
            </h2>
            {inColumn.map((card) => (
              <Link
                key={card.runId}
                href={`/intents/${card.runId}`}
                className="space-y-2 rounded-md border bg-card p-3 text-sm shadow-sm hover:border-foreground/30"
              >
                <div className="font-medium leading-snug">{card.title}</div>
                <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                  {card.scopeId ? <span>{card.scopeId}</span> : null}
                  {card.cli ? <span>· {card.cli}</span> : null}
                  {card.currentStage ? <span>· {card.currentStage}</span> : null}
                </div>
                <Progress done={card.done} total={card.total} />
                <div>{card.needsApproval ? <NeedsApproval /> : <StatusPill status={card.status} />}</div>
              </Link>
            ))}
          </section>
        )
      })}
    </div>
  )
}

function List({ cards }: { cards: IntentCard[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Intent</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Phase</TableHead>
          <TableHead>Stage</TableHead>
          <TableHead>Scope</TableHead>
          <TableHead>Updated</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {cards.map((card) => (
          <TableRow key={card.runId}>
            <TableCell className="max-w-md">
              <Link href={`/intents/${card.runId}`} className="hover:underline">
                {card.title}
              </Link>
            </TableCell>
            <TableCell>{card.needsApproval ? <NeedsApproval /> : <StatusPill status={card.status} />}</TableCell>
            <TableCell>{card.column}</TableCell>
            <TableCell>{card.currentStage ?? "-"}</TableCell>
            <TableCell>{card.scopeId ?? "-"}</TableCell>
            <TableCell className="tabular-nums text-muted-foreground">{card.updatedAt.slice(0, 16).replace("T", " ")}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
