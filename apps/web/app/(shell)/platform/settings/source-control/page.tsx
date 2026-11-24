import { PlatformCredentials } from "@/components/platform/platform-credentials"
import { PlatformFrame } from "@/components/platform/platform-frame"
import { requirePlatformAdmin } from "@/lib/platform"
import { spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** GitHub and Azure DevOps at platform level, and the repository every space is bound to. */
export default async function PlatformSourceControlPage() {
  await requirePlatformAdmin()
  const spaces = await (await spaceStore()).overview()
  return (
    <PlatformFrame tab="source-control">
      <section className="space-y-3">
        <h2 className="font-semibold">Repositories</h2>
        <p className="text-xs text-muted-foreground">Each space binds its own repository in Space settings &gt; Source Control.</p>
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">Space</th>
              <th className="py-2 font-medium">Host</th>
              <th className="py-2 font-medium">Repository</th>
              <th className="py-2 font-medium">Base</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {spaces.map((space) => (
              <tr key={space.id}>
                <td className="py-2 font-medium">{space.name}</td>
                <td className="py-2">{space.repository ? space.repository.host : <span className="text-muted-foreground">None</span>}</td>
                <td className="max-w-md truncate py-2 font-mono text-xs">{space.repository?.url ?? ""}</td>
                <td className="py-2 font-mono text-xs">{space.repository?.baseBranch ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Platform tokens</h2>
        <p className="text-xs text-muted-foreground">
          Cloning, pushing and pull requests use the space&apos;s token first, then these. They never reach a stage.
        </p>
        <PlatformCredentials kinds={["github", "azure-devops"]} path="/platform/settings/source-control" />
      </section>
    </PlatformFrame>
  )
}
