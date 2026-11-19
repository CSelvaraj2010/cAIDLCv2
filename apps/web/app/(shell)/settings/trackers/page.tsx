import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function TrackerSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const views = await credentialViews(context.space.id, context.person.id, [
    "linear",
    "jira",
  ])
  return (
    <SettingsFrame
      tab="trackers"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <p className="text-xs text-muted-foreground">
        Intake lists a tracker&apos;s issues and opens intents from them (slices
        27 and 27b). Keys set here are ready for it.
      </p>
      <Credentials
        spaceId={context.space.id}
        path="/settings/trackers"
        views={views}
        canEdit={context.canEdit}
      />
    </SettingsFrame>
  )
}
