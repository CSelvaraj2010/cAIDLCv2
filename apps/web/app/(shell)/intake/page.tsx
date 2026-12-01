import Link from "next/link"
import { roleAllows, trackerStatusOf } from "@caidlc/core"
import { AcceptButton } from "@/components/intake/accept-button"
import { roleOn } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { pool } from "@/lib/db"
import { spaceStore } from "@/lib/settings"
import { trackerIssues, WorkerUnavailable, type TrackerBindingView, type TrackerIssueView, type TrackerSourceView } from "@/lib/worker"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

const priorityName: Record<number, string> = { 1: "Urgent", 2: "High", 3: "Medium", 4: "Low" }

type Accepted = { href: string; label: string; tone: "plain" | "done" | "failed" }

/**
 * Where each issue already went: a draft being composed, or a run, and how far its delivery reached the
 * issue (slice 34): commented, merged and closed, or a tracker sync that failed and needs a retry on Review.
 */
async function acceptedIn(spaceId: string): Promise<Map<string, Accepted>> {
  const [runs, drafts] = await Promise.all([
    pool().query<{ key: string; id: string; status: string; tracker_events: { type: string; payload: unknown }[] | null }>(
      `select e.payload->>'key' as key, x.id, x.status,
         (select json_agg(json_build_object('type', t.type, 'payload', t.payload) order by t.seq) from execution_events t
            where t.execution_id = x.id
              and t.type in ('tracker-linked', 'tracker-synced', 'tracker-completed', 'tracker-sync-failed', 'delivery-merged')) as tracker_events
       from execution_events e join executions x on x.id = e.execution_id
       where x.space_id = $1 and e.type = 'tracker-linked' and x.status <> 'CANCELLED'
         and not exists (select 1 from execution_events r where r.execution_id = x.id and r.type = 'run-restarted')`,
      [spaceId],
    ),
    pool().query<{ key: string; id: string }>(
      "select tracker->>'key' as key, id from intent_drafts where space_id = $1 and status = 'DRAFT' and tracker is not null",
      [spaceId],
    ),
  ])
  const found = new Map<string, Accepted>()
  for (const row of drafts.rows) found.set(row.key, { href: `/intents/new/${row.id}`, label: "Draft open", tone: "plain" })
  for (const row of runs.rows) {
    const tracker = trackerStatusOf(row.tracker_events ?? [])
    const accepted: Accepted =
      tracker?.state === "failed"
        ? { href: "/review", label: "Tracker sync failed: retry on Review", tone: "failed" }
        : tracker?.state === "merged"
          ? { href: `/intents/${row.id}`, label: tracker.completedAs ? `Merged, closed as ${tracker.completedAs}` : "Merged, commented", tone: "done" }
          : tracker?.state === "commented"
            ? { href: `/intents/${row.id}`, label: "Delivered, commented", tone: "done" }
            : { href: `/intents/${row.id}`, label: row.status === "FAILED" ? "Intent failed" : "Intent running", tone: "plain" }
    found.set(row.key, accepted)
  }
  return found
}

/**
 * Mastra's Intake (ADR 0006, slice 27): the bound Linear teams' open issues. A member accepts each one;
 * nothing becomes an intent by itself.
 */
export default async function IntakePage({ searchParams }: { searchParams: Promise<Search> }) {
  const params = await searchParams
  const q = (Array.isArray(params.q) ? params.q[0] : params.q) ?? ""
  const asked = (Array.isArray(params.source) ? params.source[0] : params.source) ?? ""
  const { space, person } = await shellContext()
  if (!space) return <main className="p-6 text-sm text-muted-foreground">You are not a member of any space yet.</main>
  const role = await roleOn(person, space.id)
  const canStart = role ? roleAllows(role, "start-intent") : false
  const automation = (await (await spaceStore()).get(space.id))?.settings.automation
  const autoStart = Boolean(automation?.autoStart.on && automation.defaultScopeId)
  let binding: TrackerBindingView | null = null
  let sources: TrackerSourceView[] = []
  let source: TrackerSourceView | null = null
  let issues: TrackerIssueView[] = []
  let problem: string | null = null
  try {
    const listed = await trackerIssues(space.id, q || undefined, asked || undefined)
    binding = listed.binding
    sources = listed.sources ?? []
    source = sources.find((item) => item.id === listed.source) ?? null
    issues = listed.issues
  } catch (error) {
    problem = error instanceof WorkerUnavailable ? error.message : error instanceof Error ? error.message : "The tracker could not be reached."
  }
  const accepted = binding ? await acceptedIn(space.id) : new Map<string, Accepted>()
  return (
    <main className="w-full space-y-4 p-6 text-sm">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Intake</h1>
        {binding ? (
          <form action="/intake" className="ml-auto">
            {source ? <input type="hidden" name="source" value={source.id} /> : null}
            <input name="q" defaultValue={q} placeholder="Search issues or ENG-123" aria-label="Search issues" className="h-8 w-64 rounded-md border bg-background px-2" />
          </form>
        ) : null}
      </header>
      {sources.length > 0 ? (
        // One tab per tracker binding (slice 43, as the sample): Linear's teams together, and each Jira project.
        <nav aria-label="Tracker" className="inline-flex flex-wrap rounded-md border p-0.5 text-sm">
          {sources.map((item) => (
            <Link
              key={item.id}
              href={`/intake?source=${encodeURIComponent(item.id)}`}
              aria-current={source?.id === item.id ? "page" : undefined}
              className={
                source?.id === item.id ? "rounded bg-muted px-3 py-1 font-medium" : "rounded px-3 py-1 text-muted-foreground hover:text-foreground"
              }
            >
              {item.label}
            </Link>
          ))}
        </nav>
      ) : null}
      {problem ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">{problem}</p>
      ) : !binding ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">
          No tracker is linked to this space.{" "}
          <Link href="/settings/trackers" className="font-medium text-brand hover:underline">
            Link Linear teams or Jira projects in Space settings
          </Link>{" "}
          and their open issues appear here.
        </p>
      ) : issues.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">{q ? `No open issue matches "${q}".` : "No open issues in these teams."}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {issues.map((issue) => {
            const done = accepted.get(issue.key)
            return (
              <li key={issue.id} className="flex flex-wrap items-start gap-3 p-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="flex flex-wrap items-baseline gap-2">
                    <a href={issue.url} target="_blank" rel="noreferrer" className="font-mono text-xs text-brand hover:underline">
                      {issue.key}
                    </a>
                    <span className="font-medium">{issue.title}</span>
                  </p>
                  <p className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                    <span>{issue.state}</span>
                    {issue.priority ? <span>{priorityName[issue.priority] ?? `P${issue.priority}`}</span> : null}
                    {issue.labels.map((label) => (
                      <span key={label} className="rounded border px-1">
                        {label}
                      </span>
                    ))}
                    <span>updated {issue.updatedAt.slice(0, 10)}</span>
                  </p>
                </div>
                {done ? (
                  <Link
                    href={done.href}
                    className={
                      done.tone === "failed"
                        ? "text-xs font-medium text-destructive hover:underline"
                        : done.tone === "done"
                          ? "text-xs font-medium text-emerald-700 hover:underline dark:text-emerald-300"
                          : "text-xs font-medium text-brand hover:underline"
                    }
                  >
                    {done.label}
                  </Link>
                ) : canStart ? (
                  <AcceptButton issueKey={issue.key} kind={source?.kind} autoStart={autoStart} />
                ) : null}
              </li>
            )
          })}
        </ul>
      )}
    </main>
  )
}
