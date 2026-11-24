import { PlatformCredentials } from "@/components/platform/platform-credentials"
import { PlatformFrame } from "@/components/platform/platform-frame"
import { requirePlatformAdmin } from "@/lib/platform"
import { spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** Linear and Jira at platform level, and the teams or project each space's Intake lists. */
export default async function PlatformTrackersPage() {
  await requirePlatformAdmin()
  const spaces = await (await spaceStore()).overview()
  return (
    <PlatformFrame tab="trackers">
      <section className="space-y-3">
        <h2 className="font-semibold">Intake</h2>
        <p className="text-xs text-muted-foreground">Each space links its tracker in Space settings &gt; Trackers.</p>
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">Space</th>
              <th className="py-2 font-medium">Tracker</th>
              <th className="py-2 font-medium">Teams or project</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {spaces.map((space) => (
              <tr key={space.id}>
                <td className="py-2 font-medium">{space.name}</td>
                <td className="py-2">
                  {space.tracker ? (space.tracker.kind === "jira" ? "Jira" : "Linear") : <span className="text-muted-foreground">None</span>}
                </td>
                <td className="py-2 font-mono text-xs">{space.tracker?.teams.join(", ") ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Platform keys</h2>
        <p className="text-xs text-muted-foreground">
          Intake and delivery comments use the space&apos;s key first, then these. A Jira key needs its site and the account&apos;s email.
        </p>
        <PlatformCredentials kinds={["linear", "jira"]} path="/platform/settings/trackers" />
      </section>
    </PlatformFrame>
  )
}
