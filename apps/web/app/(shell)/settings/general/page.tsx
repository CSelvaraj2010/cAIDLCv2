import { Button } from "@workspace/ui/components/button"
import { saveDefaultScopeAction, saveGeneralAction } from "@/app/(shell)/settings/actions"
import { BoardToggles } from "@/components/work/board-toggles"
import { composeCatalog } from "@/lib/drafts"
import { ActionForm } from "@/components/settings/action-form"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function GeneralSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const store = await spaceStore()
  const profile = await store.profile(context.space.id)
  const automation = (await store.get(context.space.id))?.settings.automation
  const { scopes } = await composeCatalog()
  return (
    <SettingsFrame
      tab="general"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <ActionForm
        action={saveGeneralAction.bind(null, context.space.id)}
        className="space-y-3"
      >
        <label className="block space-y-1">
          <span className="text-xs font-medium">Name</span>
          <input
            name="name"
            defaultValue={profile?.name ?? ""}
            maxLength={80}
            disabled={!context.canEdit}
            className="h-9 w-full rounded-md border bg-background px-2"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium">Description</span>
          <textarea
            name="description"
            defaultValue={profile?.description ?? ""}
            maxLength={1000}
            rows={3}
            disabled={!context.canEdit}
            placeholder="What this space's intents work on"
            className="w-full rounded-md border bg-background p-2"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          Space id <code>{context.space.id}</code>. Your role here:{" "}
          {context.role}.
        </p>
        {context.canEdit ? <Button type="submit">Save</Button> : null}
      </ActionForm>
      {automation ? (
        <section aria-labelledby="automation-heading" className="mt-8 space-y-4 border-t pt-6">
          <div className="space-y-1">
            <h2 id="automation-heading" className="text-sm font-semibold">
              Work board automation
            </h2>
            <p className="text-xs text-muted-foreground">
              Both are off by default and also sit on the Work board. A run copies them when it starts, so changing them
              leaves runs already open as they were.
            </p>
          </div>
          <ActionForm action={saveDefaultScopeAction.bind(null, context.space.id)} className="space-y-2">
            <label className="block space-y-1">
              <span className="block text-xs font-medium">Default scope</span>
              <select
                key={automation.defaultScopeId ?? "none"}
                name="defaultScopeId"
                defaultValue={automation.defaultScopeId ?? ""}
                disabled={!context.canEdit}
                className="h-9 w-full max-w-sm rounded-md border bg-background px-2"
              >
                <option value="">None (Auto-start stays off)</option>
                {scopes.map((scope) => (
                  <option key={scope.id} value={scope.id}>
                    {scope.id} ({scope.depth})
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-muted-foreground">
              The scope an auto-started intent runs, with the space&apos;s CLI and the scope&apos;s own depth and test strategy.
            </p>
            {context.canEdit ? (
              <Button type="submit" variant="outline" size="sm">
                Save default scope
              </Button>
            ) : null}
          </ActionForm>
          <BoardToggles
            spaceId={context.space.id}
            canEdit={context.canEdit}
            autoStart={automation.autoStart}
            autoApprovePlans={automation.autoApprovePlans}
            layout="stacked"
          />
        </section>
      ) : null}
    </SettingsFrame>
  )
}
