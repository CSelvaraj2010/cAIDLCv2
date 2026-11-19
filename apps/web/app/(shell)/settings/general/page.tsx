import { Button } from "@workspace/ui/components/button"
import { saveGeneralAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function GeneralSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const profile = await (await spaceStore()).profile(context.space.id)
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
    </SettingsFrame>
  )
}
