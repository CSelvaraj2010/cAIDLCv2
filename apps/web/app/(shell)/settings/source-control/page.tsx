import { Button } from "@workspace/ui/components/button"
import { bindRepositoryAction, removeRepositoryAction, verifyRepositoryAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function SourceControlSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const store = await spaceStore()
  // Every repository the space binds (slice 42), with when each was last verified.
  const bindings = await store.repositories(context.space.id)
  const verified = new Map(
    await Promise.all(bindings.map(async (item) => [item.name, await store.repositoryVerifiedAt(context.space.id, item.name)] as const)),
  )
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
        <h2 className="font-semibold">Repositories</h2>
        <p className="text-xs text-muted-foreground">
          Each intent works on its own branch of every repository here, and delivery opens a pull request in each one that
          changed. With several, stages see each repository in a folder named after it. Changes apply to new intents; running
          ones keep theirs.
        </p>
        {bindings.length === 0 ? (
          <p className="text-xs text-muted-foreground">None bound: stages run without a repository checkout.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {bindings.map((item, index) => {
              const at = verified.get(item.name)
              return (
                <li key={item.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
                  <span className="font-medium">{item.name}</span>
                  {index === 0 && bindings.length > 1 ? <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground">first</span> : null}
                  <code className="text-xs">{item.baseBranch}</code>
                  <span className="text-xs text-muted-foreground">
                    {item.host === "github" ? "GitHub" : item.host === "azure-devops" ? "Azure DevOps" : "Local git"} ·{" "}
                    {at ? `last verified ${at.slice(0, 16).replace("T", " ")} UTC` : "not verified yet"}
                  </span>
                  <span className="basis-full truncate font-mono text-[11px] text-muted-foreground">{item.url}</span>
                  {context.canEdit ? (
                    <span className="flex gap-2">
                      <ActionForm action={verifyRepositoryAction.bind(null, context.space.id, item.name)}>
                        <Button type="submit" variant="outline" size="sm">
                          Verify
                        </Button>
                      </ActionForm>
                      <ActionForm action={removeRepositoryAction.bind(null, context.space.id, item.name)}>
                        <Button type="submit" variant="ghost" size="sm" aria-label={`Remove ${item.name}`}>
                          Remove
                        </Button>
                      </ActionForm>
                    </span>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
        {context.canEdit ? (
          <div className="space-y-1">
            <h3 className="text-xs font-medium">Add a repository, or rebind one by its name</h3>
            <ActionForm action={bindRepositoryAction.bind(null, context.space.id)} className="grid gap-2 sm:grid-cols-[9rem_1fr_8rem]">
              <select name="host" defaultValue="github" aria-label="Repository host" className="h-9 rounded-md border bg-background px-2 text-xs">
                <option value="github">GitHub</option>
                <option value="azure-devops">Azure DevOps</option>
                <option value="local">Local git (worker host)</option>
              </select>
              <input
                name="url"
                placeholder="https://github.com/owner/repo, https://dev.azure.com/org/project/_git/repo, or a local path"
                aria-label="Repository remote"
                className="h-9 rounded-md border bg-background px-2 font-mono text-xs"
              />
              <input name="baseBranch" defaultValue="main" aria-label="Base branch" className="h-9 rounded-md border bg-background px-2 font-mono text-xs" />
              <input
                name="name"
                placeholder="Name (defaults to the remote's; a name already here rebinds it)"
                aria-label="Repository name"
                className="h-9 rounded-md border bg-background px-2 text-xs"
              />
              <Button type="submit">Bind and verify</Button>
            </ActionForm>
          </div>
        ) : null}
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
