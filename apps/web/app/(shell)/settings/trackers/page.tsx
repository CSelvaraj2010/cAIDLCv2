import { Button } from "@workspace/ui/components/button"
import { bindTrackerAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext } from "@/lib/settings"
import { trackerTeams, WorkerUnavailable, type TrackerBindingView, type TrackerTeamView } from "@/lib/worker"

export const dynamic = "force-dynamic"

export default async function TrackerSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const views = await credentialViews(context.space.id, context.person.id, ["linear", "jira"])
  // The teams come from Linear through the worker, which holds the key.
  let teams: TrackerTeamView[] = []
  let bound: TrackerBindingView | null = null
  let problem: string | null = null
  try {
    const listed = await trackerTeams(context.space.id)
    teams = listed.teams
    bound = listed.bound
  } catch (error) {
    problem = error instanceof WorkerUnavailable ? error.message : error instanceof Error ? error.message : "Linear could not be reached."
  }
  return (
    <SettingsFrame tab="trackers" spaceName={context.space.name} canEdit={context.canEdit}>
      <section className="space-y-3">
        <h2 className="font-semibold">Linear teams</h2>
        <p className="text-xs text-muted-foreground">
          Intake lists the open issues of these teams. Accepting one opens an intent from it, and delivery comments on the issue
          with the intent, its branch and its pull requests; when they merge, the issue moves to the team&apos;s completed
          state. Jira Cloud follows in slice 27b.
        </p>
        {problem ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            {problem.includes("No Linear key") ? "Add a Linear API key below, then come back to pick the teams." : problem}
          </p>
        ) : (
          <ActionForm action={bindTrackerAction.bind(null, context.space.id)} className="space-y-3">
            <fieldset className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3" disabled={!context.canEdit}>
              <legend className="sr-only">Teams</legend>
              {teams.map((team) => (
                <label key={team.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="teams"
                    value={team.key}
                    defaultChecked={bound?.teams.some((item) => item.key === team.key) ?? false}
                    className="size-4"
                  />
                  <span className="font-mono text-xs">{team.key}</span> {team.name}
                </label>
              ))}
            </fieldset>
            {teams.length === 0 ? <p className="text-xs text-muted-foreground">The key can see no teams.</p> : null}
            {context.canEdit && teams.length > 0 ? <Button type="submit">Save teams</Button> : null}
          </ActionForm>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Tracker keys</h2>
        <p className="text-xs text-muted-foreground">
          A Linear personal API key (or an OAuth token). It stays on the worker: stages, agents and records never see it.
        </p>
        <Credentials spaceId={context.space.id} path="/settings/trackers" views={views} canEdit={context.canEdit} />
      </section>
    </SettingsFrame>
  )
}
