import { Button } from "@workspace/ui/components/button"
import { addTenantAdminAction, removeTenantAdminAction } from "@/app/(shell)/tenant/settings/actions"
import { ActionButton } from "@/components/tenant/action-button"
import { TenantFrame } from "@/components/tenant/tenant-frame"
import { ActionForm } from "@/components/settings/action-form"
import { authMode, membership } from "@/lib/auth"
import { requireTenantAdmin, tenantStore } from "@/lib/tenant"

export const dynamic = "force-dynamic"

/** The tenant's admins, and everyone in its spaces. Roles within a space stay in that space's Members tab. */
export default async function TenantUsersPage() {
  const { tenant, person: viewer } = await requireTenantAdmin()
  const admins = await (await tenantStore()).admins(tenant.id)
  const people = await (await membership()).people(tenant.id)
  return (
    <TenantFrame tab="users" tenantName={tenant.name}>
      <section className="space-y-3">
        <h2 className="font-semibold">Tenant admins</h2>
        <p className="text-xs text-muted-foreground">
          Tenant admins own every space of {tenant.name}, create spaces, and edit these settings. Add one by email: it applies
          from their next sign-in. The tenant keeps at least one admin.
        </p>
        <ul className="divide-y rounded-md border">
          {admins.map((admin) => (
            <li key={admin.email} className="flex flex-wrap items-center gap-2 p-3">
              <span className="font-medium">{admin.name ?? admin.email}</span>
              {admin.name ? <span className="text-xs text-muted-foreground">{admin.email}</span> : null}
              {admin.personId ? null : <span className="text-xs text-muted-foreground">(not signed in yet)</span>}
              {admin.email === viewer.email.toLowerCase() ? <span className="text-xs text-muted-foreground">(you)</span> : null}
              {admins.length > 1 ? (
                <span className="ml-auto">
                  <ActionButton
                    action={removeTenantAdminAction.bind(null, tenant.id, admin.email)}
                    label="Remove"
                    variant="ghost"
                    ariaLabel={`Remove ${admin.email} as tenant admin`}
                  />
                </span>
              ) : null}
            </li>
          ))}
        </ul>
        <ActionForm action={addTenantAdminAction.bind(null, tenant.id)} className="flex flex-wrap items-center gap-2">
          <input
            name="email"
            type="email"
            required
            placeholder="person@example.com"
            aria-label="Admin email"
            className="h-9 w-72 rounded-md border bg-background px-2"
          />
          <Button type="submit" variant="outline" size="sm">
            Add admin
          </Button>
        </ActionForm>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">People</h2>
        {authMode() === "off" ? (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            Sign-in is off (<code>CAIDLC_AUTH=off</code>): the local operator is an operator and is not listed.
          </p>
        ) : null}
        {people.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">No one in this tenant has signed in yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead className="border-b text-xs text-muted-foreground">
              <tr>
                <th className="py-2 font-medium">Person</th>
                <th className="py-2 font-medium">Spaces</th>
                <th className="py-2 font-medium">Last seen</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {people.map((person) => (
                <tr key={person.id} className="align-top">
                  <td className="py-2">
                    <span className="font-medium">{person.name ?? person.email}</span>
                    {person.name ? <span className="block text-xs text-muted-foreground">{person.email}</span> : null}
                    {admins.some((admin) => admin.email === person.email.toLowerCase()) ? (
                      <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">admin</span>
                    ) : null}
                  </td>
                  <td className="py-2 text-xs">
                    {person.spaces.length === 0 ? (
                      <span className="text-muted-foreground">None</span>
                    ) : (
                      person.spaces.map((space) => (
                        <span key={space.spaceId} className="mr-2 inline-block">
                          {space.spaceName} <span className="text-muted-foreground">· {space.role}</span>
                        </span>
                      ))
                    )}
                  </td>
                  <td className="py-2 text-xs text-muted-foreground">{person.lastSeenAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </TenantFrame>
  )
}
