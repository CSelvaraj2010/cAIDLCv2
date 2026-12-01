import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { roleAllows } from "@caidlc/core"
import { ComposeForm } from "@/components/compose/compose-form"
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
        {workflow ? (
          <span className="ml-auto text-xs text-muted-foreground">
            Runs on {workflow.label}.{" "}
            <Link href="/settings/general#workflow-heading" className="hover:underline">
              Change
            </Link>
          </span>
        ) : null}
      </header>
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
            attachments: draft.attachments,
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
