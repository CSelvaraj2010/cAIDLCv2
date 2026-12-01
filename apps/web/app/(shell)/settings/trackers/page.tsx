import Link from "next/link"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { bindTrackerAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext, spaceStore } from "@/lib/settings"
import { trackerTeams, WorkerUnavailable, type TrackerBindingView, type TrackerTeamView } from "@/lib/worker"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>

const about = {
  linear: {
    label: "Linear",
    pick: "Linear teams",
    note: "Intake lists the open issues of these teams. Delivery comments on the issue with the intent, its branch and its pull requests; when they merge, the issue moves to the team's completed state.",
    key: "A Linear personal API key (or an OAuth token).",
  },
  jira: {
    label: "Jira Cloud",
    pick: "Jira projects",
    note: "Intake lists each project's open issues on its own tab. Delivery comments on the issue with the intent, its branch and its pull requests, and again when they merge. Its status is never changed, as in the collaborative sample.",
    key: "An Atlassian API token, with the site (like acme.atlassian.net) and the account's email.",
  },
} as const

export default async function TrackerSettingsPage({ searchParams }: { searchParams: Promise<Search> }) {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const params = await searchParams
  const asked = (Array.isArray(params.kind) ? params.kind[0] : params.kind) === "jira" ? "jira" : (Array.isArray(params.kind) ? params.kind[0] : params.kind) === "linear" ? "linear" : null
  const views = await credentialViews(context.space.id, context.person.id, ["linear", "jira"])
  // Teams and projects come from the tracker through the worker, which holds the key.
  let teams: TrackerTeamView[] = []
  let bound: TrackerBindingView | null = null
  let problem: string | null = null
  let kind: "linear" | "jira" = asked ?? "linear"
  try {
    const listed = await trackerTeams(context.space.id, asked ?? undefined)
    bound = listed.bound
    kind = asked ?? bound?.kind ?? "linear"
    teams = listed.teams
  } catch (error) {
    problem = error instanceof WorkerUnavailable ? error.message : error instanceof Error ? error.message : "The tracker could not be reached."
  }
  const info = about[kind]
  // A space may link Linear and Jira at once (slice 43); each tab says whether its kind is linked.
  const linked = new Set((await (await spaceStore()).trackers(context.space.id)).map((binding) => binding.kind))
  return (
    <SettingsFrame tab="trackers" spaceName={context.space.name} canEdit={context.canEdit}>
      <nav aria-label="Tracker" className="inline-flex rounded-md border p-0.5 text-sm">
        {(["linear", "jira"] as const).map((item) => (
          <Link
            key={item}
            href={`/settings/trackers?kind=${item}`}
            aria-current={kind === item ? "page" : undefined}
            className={cn("rounded px-3 py-1", kind === item ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
          >
            {about[item].label}
            {linked.has(item) ? " (linked)" : ""}
          </Link>
        ))}
      </nav>
      <section className="space-y-3">
        <h2 className="font-semibold">{info.pick}</h2>
        <p className="text-xs text-muted-foreground">{info.note}</p>
        <p className="text-xs text-muted-foreground">
          Linear and Jira can both be linked; Intake shows a tab for Linear and one for each Jira project. Saving with none ticked
          unlinks {info.label}.
        </p>
        {problem ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            {/No (Linear key|Jira API token)/.test(problem) ? `Add the ${info.label} key below, then come back to pick the ${kind === "jira" ? "project" : "teams"}.` : problem}
          </p>
        ) : (
          <ActionForm action={bindTrackerAction.bind(null, context.space.id)} className="space-y-3">
            <input type="hidden" name="kind" value={kind} />
            <fieldset className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3" disabled={!context.canEdit}>
              <legend className="sr-only">{info.pick}</legend>
              {teams.map((team) => (
                <label key={team.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="teams"
                    value={team.key}
                    defaultChecked={bound?.kind === kind && bound.teams.some((item) => item.key === team.key)}
                    className="size-4"
                  />
                  <span className="font-mono text-xs">{team.key}</span> {team.name}
                </label>
              ))}
            </fieldset>
            {teams.length === 0 ? <p className="text-xs text-muted-foreground">The key can see no {kind === "jira" ? "projects" : "teams"}.</p> : null}
            {context.canEdit && teams.length > 0 ? <Button type="submit">Save {kind === "jira" ? "projects" : "teams"}</Button> : null}
          </ActionForm>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Tracker keys</h2>
        <p className="text-xs text-muted-foreground">
          {info.key} Keys stay on the worker: stages, agents and records never see them.
        </p>
        <Credentials spaceId={context.space.id} path="/settings/trackers" views={views} canEdit={context.canEdit} />
      </section>
    </SettingsFrame>
  )
}
