import Link from "next/link"
import { shellContext } from "@/lib/current-space"

export const dynamic = "force-dynamic"

/** The sample's Space Settings tabs. Members works now; the rest arrive with slice 19. */
export default async function SettingsPage() {
  const { space, person } = await shellContext()
  const tabs = [
    { label: "General", note: "park release, parallelism, pull-request strategy" },
    { label: "Members", href: "/settings/members" },
    { label: "Agent", note: "CLI, model, credentials" },
    { label: "Environment", note: "published toolchains" },
    { label: "Source Control", note: "repository binding (the worker's repo command for now)" },
    { label: "Trackers", note: "Linear, then Jira" },
  ]
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6 text-sm">
      <h1 className="text-xl font-semibold">Settings{space ? ` · ${space.name}` : ""}</h1>
      <ul className="divide-y rounded-md border">
        {tabs.map((tab) => (
          <li key={tab.label} className="flex items-center justify-between p-3">
            {tab.href ? (
              <Link href={tab.href} className="font-medium hover:underline">
                {tab.label}
              </Link>
            ) : (
              <span className="font-medium text-muted-foreground">{tab.label}</span>
            )}
            <span className="text-xs text-muted-foreground">{tab.note ?? ""}</span>
          </li>
        ))}
      </ul>
      {person.platformAdmin ? (
        <p className="text-muted-foreground">Platform settings (Users, Agents, Environments, Source Control, Trackers) arrive with slice 31, under <Link href="/platform/settings" className="underline">Platform settings</Link>.</p>
      ) : null}
    </main>
  )
}
