import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { attachmentBytes, roleAllows } from "@caidlc/core"
import { ComposeForm } from "@/components/compose/compose-form"
import { RetryImportButton } from "@/components/compose/import-buttons"
import { requireViewer, roleOn } from "@/lib/auth"
import { composeCatalog, drafts } from "@/lib/drafts"
import { agentChoices, spaceStore } from "@/lib/settings"
import { repositoryBranches } from "@/lib/worker"

export const dynamic = "force-dynamic"

/** Compose: a draft intent's prompt, scope, stages, settings, and attachments, before it starts. */
export default async function ComposePage({ params }: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await params
  if (!/^[0-9a-f-]{36}$/i.test(draftId)) notFound()
  const person = await requireViewer()
  const draft = await (await drafts()).get(draftId)
  if (!draft) notFound()
  // A non-member learns nothing about the draft.
  const role = await roleOn(person, draft.spaceId)
  if (!role) notFound()
  if (draft.status === "STARTED" && draft.runId) redirect(`/intents/${draft.runId}`)
  if (draft.status === "DISCARDED") {
    return (
      <main className="space-y-2 p-6 text-sm">
        <p>This draft was discarded.</p>
        <Link href="/work" className="text-brand hover:underline">
          Back to Work
        </Link>
      </main>
    )
  }
  const { scopes, stages, workflow } = await composeCatalog(draft.spaceId)
  // Import from tracker (slice 44) is offered when the space links a tracker.
  const linkedTrackers = (await (await spaceStore()).trackers(draft.spaceId)).length > 0
  const canCompose = roleAllows(role, "start-intent")
  const notCopied = draft.trackerFiles.filter((file) => !file.result.startsWith("imported"))
  // Every bound repository and its branches (slices 41, 42); without the worker, each offers only its default branch.
  const listed = await repositoryBranches(draft.spaceId).catch(() => null)
  const repositories = listed
    ? listed.repositories.map((repo) => ({ name: repo.repository, baseBranch: repo.baseBranch, branches: repo.branches, ...(repo.error ? { error: repo.error } : {}) }))
    : (await (await spaceStore()).repositories(draft.spaceId)).map((repo) => ({ name: repo.name, baseBranch: repo.baseBranch, branches: [] }))
  return (
    <main className="space-y-4 p-6">
      <header className="flex flex-wrap items-center gap-2 text-sm">
        <Link href="/work" className="text-muted-foreground hover:underline">
          Work
        </Link>
        <span className="text-muted-foreground">/</span>
        <h1 className="font-semibold">New intent</h1>
        <span className="rounded-full border border-dashed px-2 py-0.5 text-xs text-muted-foreground">Draft</span>
        {draft.tracker ? (
          // The source badge (as the sample): the issue this intent came from.
          <a href={draft.tracker.url} target="_blank" rel="noreferrer" className="rounded-full bg-muted px-2 py-0.5 font-mono text-xs text-brand hover:underline">
            {draft.tracker.key}
          </a>
        ) : null}
        {linkedTrackers && canCompose ? (
          <Link href={`/intents/new/${draft.id}/import`} className="text-xs font-medium text-brand hover:underline">
            {draft.tracker ? "Import another issue" : "Import from tracker"}
          </Link>
        ) : null}
        {workflow ? (
          <span className="ml-auto text-xs text-muted-foreground">
            Runs on {workflow.label}.{" "}
            <Link href="/settings/general#workflow-heading" className="hover:underline">
              Change
            </Link>
          </span>
        ) : null}
      </header>
      {draft.tracker && draft.trackerFiles.length > 0 ? (
        <section aria-labelledby="source-files-heading" className="space-y-2 rounded-md border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="source-files-heading" className="font-semibold">
              Files from the source issue
            </h2>
            <span className="text-xs text-muted-foreground">
              {draft.trackerFiles.length - notCopied.length} of {draft.trackerFiles.length} attached
            </span>
            {notCopied.length > 0 && canCompose ? (
              <span className="ml-auto">
                <RetryImportButton draftId={draft.id} />
              </span>
            ) : null}
          </div>
          <ul className="space-y-0.5 text-xs">
            {draft.trackerFiles.map((file) => (
              <li key={`${file.title}:${file.result}`}>
                <span className="font-medium">{file.title}</span>{" "}
                <span className={file.result.startsWith("imported") ? "text-emerald-700 dark:text-emerald-300" : "text-muted-foreground"}>{file.result}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {scopes.length === 0 ? (
        <p className="text-sm text-muted-foreground">The catalog has no pinned workflow, so there is no scope to pick.</p>
      ) : (
        <ComposeForm
          draft={{
            id: draft.id,
            text: draft.text,
            scopeId: draft.scopeId,
            depth: draft.depth,
            testStrategy: draft.testStrategy,
            skipStages: draft.skipStages,
            attachments: draft.attachments.map((item) => ({ name: item.name, size: attachmentBytes(item), ...(item.from ? { from: item.from } : {}) })),
            cli: draft.cli,
            repositories: draft.repositories,
          }}
          scopes={scopes}
          stages={stages}
          agents={await agentChoices(draft.spaceId, person.id)}
          repositories={repositories}
          canEdit={roleAllows(role, "start-intent")}
          realtimeUrl={process.env.NEXT_PUBLIC_CAIDLC_REALTIME_URL ?? null}
        />
      )}
    </main>
  )
}
