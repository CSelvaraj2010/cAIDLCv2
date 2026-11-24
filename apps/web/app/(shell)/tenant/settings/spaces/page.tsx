import { Button } from "@workspace/ui/components/button"
import { createSpaceAction } from "@/app/(shell)/tenant/settings/actions"
import { TenantFrame } from "@/components/tenant/tenant-frame"
import { ActionForm } from "@/components/settings/action-form"
import { spaceStore } from "@/lib/settings"
import { requireTenantAdmin } from "@/lib/tenant"

export const dynamic = "force-dynamic"

/** The tenant's spaces, and a new one. Tenant admins own them all; members are invited in each space. */
export default async function TenantSpacesPage() {
  const { tenant } = await requireTenantAdmin()
  const spaces = await (await spaceStore()).overview(tenant.id)
  return (
    <TenantFrame tab="spaces" tenantName={tenant.name}>
      <p className="text-xs text-muted-foreground">
        A space holds intents, their repository and tracker, and its own members. Switch to one with the space switcher, then
        invite its members in Space settings &gt; Members.
      </p>
      <table className="w-full text-left text-sm">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th className="py-2 font-medium">Space</th>
            <th className="py-2 font-medium">Agent</th>
            <th className="py-2 font-medium">Repository</th>
            <th className="py-2 font-medium">Tracker</th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {spaces.map((space) => (
            <tr key={space.id}>
              <td className="py-2 font-medium">{space.name}</td>
              <td className="py-2 text-xs">
                {space.cli} <span className="font-mono text-muted-foreground">{space.model}</span>
              </td>
              <td className="max-w-xs truncate py-2 font-mono text-xs">{space.repository?.url ?? <span className="text-muted-foreground">None</span>}</td>
              <td className="py-2 text-xs">{space.tracker ? `${space.tracker.kind === "jira" ? "Jira" : "Linear"} ${space.tracker.teams.join(", ")}` : "None"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="space-y-2">
        <h2 className="font-semibold">New space</h2>
        <ActionForm action={createSpaceAction.bind(null, tenant.id)} className="flex flex-wrap items-center gap-2">
          <input name="name" required maxLength={80} placeholder="Space name" aria-label="Space name" className="h-9 w-72 rounded-md border bg-background px-2" />
          <Button type="submit" variant="outline" size="sm">
            Create space
          </Button>
        </ActionForm>
      </section>
    </TenantFrame>
  )
}
