import Link from "next/link"
import { notFound } from "next/navigation"
import { roleAllows } from "@caidlc/core"
import { ImportIssueButton } from "@/components/compose/import-buttons"
import { requireViewer, roleOn } from "@/lib/auth"
import { drafts } from "@/lib/drafts"
import { trackerIssues, WorkerUnavailable, type TrackerIssueView, type TrackerSourceView } from "@/lib/worker"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>
const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? ""

/**
 * Import from tracker (slice 44, as the sample's New Intent): the space's tracker issues, a tab per source, and
 * Use this issue to fill the draft with one. Compose reopens with the issue's text, files and source link.
 */
export default async function ImportFromTrackerPage({ params, searchParams }: { params: Promise<{ draftId: string }>; searchParams: Promise<Search> }) {
  const { draftId } = await params
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) notFound()
  const person = await requireViewer()
  const draft = await (await drafts()).get(draftId)
  if (!draft || draft.status !== "DRAFT") notFound()
  const role = await roleOn(person, draft.spaceId)
  if (!role) notFound()
  const canEdit = roleAllows(role, "start-intent")
  const search = await searchParams
  const q = first(search.q)
  const asked = first(search.source)
  let sources: TrackerSourceView[] = []
  let source: TrackerSourceView | null = null
  let issues: TrackerIssueView[] = []
  let problem: string | null = null
  try {
    const listed = await trackerIssues(draft.spaceId, q || undefined, asked || undefined)
    sources = listed.sources ?? []
    source = sources.find((item) => item.id === listed.source) ?? null
    issues = listed.issues
  } catch (error) {
    problem = error instanceof WorkerUnavailable ? error.message : error instanceof Error ? error.message : "The tracker could not be reached."
  }
  const back = `/intents/new/${draftId}`
  return (
    <main className="w-full space-y-4 p-6 text-sm">
      <header className="flex flex-wrap items-center gap-2">
        <Link href={back} className="text-muted-foreground hover:underline">
          New intent
        </Link>
        <span className="text-muted-foreground">/</span>
        <h1 className="font-semibold">Import from tracker</h1>
        {sources.length > 0 ? (
          <form action={`/intents/new/${draftId}/import`} className="ml-auto">
            {source ? <input type="hidden" name="source" value={source.id} /> : null}
            <input name="q" defaultValue={q} placeholder="Search issues or ENG-123" aria-label="Search issues" className="h-8 w-64 rounded-md border bg-background px-2" />
          </form>
        ) : null}
      </header>
      <p className="text-xs text-muted-foreground">
        The issue&apos;s title, description and comments replace the draft&apos;s text, its small text files are attached, and the
        intent keeps a link to it. You can edit the text in Compose before starting.
      </p>
      {sources.length > 1 ? (
        <nav aria-label="Tracker" className="inline-flex flex-wrap rounded-md border p-0.5">
          {sources.map((item) => (
            <Link
              key={item.id}
              href={`/intents/new/${draftId}/import?source=${encodeURIComponent(item.id)}`}
              aria-current={source?.id === item.id ? "page" : undefined}
              className={source?.id === item.id ? "rounded bg-muted px-3 py-1 font-medium" : "rounded px-3 py-1 text-muted-foreground hover:text-foreground"}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      ) : null}
      {problem ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">{problem}</p>
      ) : sources.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">
          No tracker is linked to this space.{" "}
          <Link href="/settings/trackers" className="font-medium text-brand hover:underline">
            Link Linear teams or Jira projects in Space settings
          </Link>
          .
        </p>
      ) : issues.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">{q ? `No open issue matches "${q}".` : "No open issues here."}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {issues.map((issue) => (
            <li key={issue.id} className="flex flex-wrap items-start gap-3 p-3">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="flex flex-wrap items-baseline gap-2">
                  <a href={issue.url} target="_blank" rel="noreferrer" className="font-mono text-xs text-brand hover:underline">
                    {issue.key}
                  </a>
                  <span className="font-medium">{issue.title}</span>
                </p>
                <p className="text-xs text-muted-foreground">
                  {issue.state} · updated {issue.updatedAt.slice(0, 10)}
                </p>
              </div>
              {canEdit ? <ImportIssueButton draftId={draftId} issueKey={issue.key} kind={source?.kind} /> : null}
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
