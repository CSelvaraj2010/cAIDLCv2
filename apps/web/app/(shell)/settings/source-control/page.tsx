import { Button } from "@workspace/ui/components/button"
import { bindRepositoryAction, verifyRepositoryAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function SourceControlSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const store = await spaceStore()
  const binding = await store.repository(context.space.id)
  const verifiedAt = binding ? await store.repositoryVerifiedAt(context.space.id) : null
  const views = await credentialViews(context.space.id, context.person.id, [
    "github",
    "azure-devops",
  ])
  return (
    <SettingsFrame
      tab="source-control"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <section className="space-y-3">
        <h2 className="font-semibold">Repository</h2>
        <p className="text-xs text-muted-foreground">
          Each intent works on its own branch of this repository, and delivery opens its pull request there.
          A later binding applies to new intents; running ones keep theirs.
        </p>
        <ActionForm
          action={bindRepositoryAction.bind(null, context.space.id)}
          className="grid gap-2 sm:grid-cols-[9rem_1fr_8rem]"
        >
          <select
            name="host"
            defaultValue={binding?.host ?? "github"}
            aria-label="Repository host"
            disabled={!context.canEdit}
            className="h-9 rounded-md border bg-background px-2 text-xs"
          >
            <option value="github">GitHub</option>
            <option value="azure-devops">Azure DevOps</option>
            <option value="local">Local git (worker host)</option>
          </select>
          <input
            name="url"
            defaultValue={binding?.url ?? ""}
            placeholder="https://github.com/owner/repo, https://dev.azure.com/org/project/_git/repo, or a local path"
            aria-label="Repository remote"
            disabled={!context.canEdit}
            className="h-9 rounded-md border bg-background px-2 font-mono text-xs"
          />
          <input
            name="baseBranch"
            defaultValue={binding?.baseBranch ?? "main"}
            aria-label="Base branch"
            disabled={!context.canEdit}
            className="h-9 rounded-md border bg-background px-2 font-mono text-xs"
          />
          <input
            name="name"
            defaultValue={binding?.name ?? ""}
            placeholder="Name (defaults to the remote's)"
            aria-label="Repository name"
            disabled={!context.canEdit}
            className="h-9 rounded-md border bg-background px-2 text-xs"
          />
          {context.canEdit ? (
            <Button type="submit">{binding ? "Rebind and verify" : "Bind and verify"}</Button>
          ) : null}
        </ActionForm>
        {binding ? (
          <p className="text-xs text-muted-foreground">
            Bound to <span className="font-medium">{binding.name}</span> on{" "}
            <code>{binding.baseBranch}</code>
            {binding.host === "github"
              ? " on GitHub: delivery opens a real pull request there"
              : binding.host === "azure-devops"
                ? " on Azure DevOps: delivery opens a real pull request there"
                : " (local: delivery opens local pull-request refs)"}.
            {verifiedAt ? ` Last verified ${verifiedAt.slice(0, 16).replace("T", " ")} UTC.` : " Not verified yet."}
          </p>
        ) : null}
        {binding && context.canEdit ? (
          <ActionForm action={verifyRepositoryAction.bind(null, context.space.id)} className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="outline" size="sm">
              Verify
            </Button>
            <span className="text-xs text-muted-foreground">
              Checks the worker can still reach the repository with the space&apos;s token and that {binding.baseBranch} exists.
            </span>
          </ActionForm>
        ) : (
          <p className="text-xs text-muted-foreground">
            Not bound: stages run without a repository checkout.
          </p>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Provider tokens</h2>
        <p className="text-xs text-muted-foreground">
          The space&apos;s token for the bound host clones, pushes the intent branch and opens pull requests.
          A GitHub token needs Contents and Pull requests write access to the repository; an Azure DevOps
          personal access token needs Code (Read &amp; write). Tokens stay on the worker: stages, agents and
          records never see them.
        </p>
        <Credentials
          spaceId={context.space.id}
          path="/settings/source-control"
          views={views}
          canEdit={context.canEdit}
        />
      </section>
    </SettingsFrame>
  )
}
