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
import { phaseKey, phaseTone } from "@/lib/phase"
import { cn } from "@workspace/ui/lib/utils"
import { Button } from "@workspace/ui/components/button"
import { createDraftAction } from "@/app/(shell)/intents/new/actions"
import { drafts as draftStore } from "@/lib/drafts"
import { roleOn } from "@/lib/auth"
import { roleAllows, type Draft } from "@caidlc/core"
import { spaceStore } from "@/lib/settings"
import { BoardToggles } from "@/components/work/board-toggles"
import { AutoStartForm } from "@/components/work/auto-start-form"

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
  const { space, person } = await shellContext()
  if (!space) {
    return <main className="p-6 text-sm text-muted-foreground">You are not a member of any space yet.</main>
  }
  const cards = await intentsOf(space.id, q)
  const role = await roleOn(person, space.id)
  const canStart = role ? roleAllows(role, "start-intent") : false
  const canEdit = role ? roleAllows(role, "edit-settings") : false
  const automation = (await (await spaceStore()).get(space.id))?.settings.automation
  const autoStartScope = automation?.autoStart.on ? automation.defaultScopeId : null
  const allDrafts = await (await draftStore()).list(space.id)
  const needle = q.toLowerCase()
  const drafts = needle ? allDrafts.filter((draft) => draft.text.toLowerCase().includes(needle)) : allDrafts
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
          {canStart && autoStartScope ? (
            <AutoStartForm scopeId={autoStartScope} composeAction={createDraftAction} />
          ) : canStart ? (
            <form action={createDraftAction}>
              <Button type="submit" size="sm">
                + New intent
              </Button>
            </form>
          ) : null}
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
        {automation ? (
          <div className="basis-full">
            <BoardToggles
              spaceId={space.id}
              canEdit={canEdit}
              autoStart={automation.autoStart}
              autoApprovePlans={automation.autoApprovePlans}
            />
          </div>
        ) : null}
      </header>
      {cards.length === 0 && drafts.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-sm text-muted-foreground">
          {q ? `No intent matches "${q}".` : "No intents in this space yet. Use New intent to compose one."}
        </p>
      ) : view === "board" ? (
        <Board cards={cards} drafts={drafts} />
      ) : (
        <>
          {drafts.length > 0 ? <DraftList drafts={drafts} /> : null}
          <List cards={cards} />
        </>
      )}
    </main>
  )
}

function draftTitle(draft: Draft): string {
  const line = draft.text.trim().split(/\r?\n/)[0] ?? ""
  return line ? (line.length > 90 ? `${line.slice(0, 87)}…` : line) : "Untitled draft"
}

function DraftCard({ draft }: { draft: Draft }) {
  return (
    <Link
      href={`/intents/new/${draft.id}`}
      className="space-y-1.5 rounded-md border border-l-4 border-dashed border-l-muted-foreground/40 bg-card p-3 text-sm shadow-sm transition-colors hover:bg-muted/40"
    >
      <div className="font-medium leading-snug">{draftTitle(draft)}</div>
      <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
        {draft.tracker ? <span className="rounded border px-1 font-mono text-foreground">{draft.tracker.key}</span> : null}
        <span>{draft.scopeId ?? "no scope yet"}</span>
        {draft.attachments.length > 0 ? <span>· {draft.attachments.length} attached</span> : null}
      </div>
      <StatusPill status="Draft" />
    </Link>
  )
}

function DraftList({ drafts }: { drafts: Draft[] }) {
  return (
    <section aria-label="Drafts" className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Drafts</h2>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {drafts.map((draft) => (
          <DraftCard key={draft.id} draft={draft} />
        ))}
      </div>
    </section>
  )
}

function Board({ cards, drafts }: { cards: IntentCard[]; drafts: Draft[] }) {
  // Phase columns always show; Draft and Cancelled only when they hold a card.
  const shown = columns.filter(
    (column) =>
      !["Draft", "Cancelled"].includes(column) ||
      cards.some((card) => card.column === column) ||
      (column === "Draft" && drafts.length > 0),
  )
  return (
    <div className="flex gap-3 overflow-x-auto pb-2">
      {shown.map((column) => {
        const inColumn = cards.filter((card) => card.column === column)
        const tone = phaseTone(column)
        const isPhase = phaseKey(column) !== undefined
        return (
          <section key={column} className="flex min-w-44 flex-1 basis-0 flex-col gap-2" aria-label={column}>
            <h2
              className={cn(
                "flex items-center justify-between border-t-2 px-1 pt-2 text-xs font-semibold uppercase tracking-wide",
                tone.top,
                isPhase ? tone.text : "text-muted-foreground",
              )}
            >
              <span className="flex items-center gap-1.5">
                <span className={cn("size-2 rounded-full", tone.dot)} aria-hidden />
                {column}
              </span>
              <span className="rounded-full bg-muted px-1.5 tabular-nums text-muted-foreground">
                {inColumn.length + (column === "Draft" ? drafts.length : 0)}
              </span>
            </h2>
            {column === "Draft" ? drafts.map((draft) => <DraftCard key={draft.id} draft={draft} />) : null}
            {inColumn.map((card) => (
              <Link
                key={card.runId}
                href={`/intents/${card.runId}`}
                className={cn(
                  "space-y-2 rounded-md border border-l-4 bg-card p-3 text-sm shadow-sm transition-colors hover:bg-muted/40",
                  card.needsApproval ? "border-l-gate" : card.status === "Failed" ? "border-l-destructive" : tone.rule,
                )}
              >
                <div className="font-medium leading-snug">{card.title}</div>
                <div className="flex flex-wrap gap-1 text-xs text-muted-foreground">
                  {card.trackerKey ? <span className="rounded border px-1 font-mono text-foreground">{card.trackerKey}</span> : null}
                  {card.scopeId ? <span>{card.scopeId}</span> : null}
                  {card.cli ? <span>· {card.cli}</span> : null}
                  {card.currentStage ? <span>· {card.currentStage}</span> : null}
                </div>
                <Progress done={card.done} total={card.total} phase={card.column} />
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
            <TableCell>
              <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs", phaseTone(card.column).soft)}>
                <span className={cn("size-1.5 rounded-full", phaseTone(card.column).dot)} aria-hidden />
                {card.column}
              </span>
            </TableCell>
            <TableCell>{card.currentStage ?? "-"}</TableCell>
            <TableCell>{card.scopeId ?? "-"}</TableCell>
            <TableCell className="tabular-nums text-muted-foreground">{card.updatedAt.slice(0, 16).replace("T", " ")}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
