import { Button } from "@workspace/ui/components/button"
import { bindRepositoryAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function SourceControlSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const binding = await (await spaceStore()).repository(context.space.id)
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
          Each intent works on its own branch of this repository. A later
          binding applies to new intents; running ones keep theirs.
        </p>
        <ActionForm
          action={bindRepositoryAction.bind(null, context.space.id)}
          className="grid gap-2 sm:grid-cols-[1fr_8rem]"
        >
          <input
            name="url"
            defaultValue={binding?.url ?? ""}
            placeholder="Remote: a path or URL the worker can reach"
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
            <Button type="submit">{binding ? "Rebind" : "Bind"}</Button>
          ) : null}
        </ActionForm>
        {binding ? (
          <p className="text-xs text-muted-foreground">
            Bound to <span className="font-medium">{binding.name}</span> on{" "}
            <code>{binding.baseBranch}</code>.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Not bound: stages run without a repository checkout.
          </p>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Provider tokens</h2>
        <p className="text-xs text-muted-foreground">
          For opening hosted pull requests, which arrive with slices 24 and 25.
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
