import { DEFAULT_TENANT_SLUG } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { createTenantAction, deleteTenantAction, setOperatorAction } from "@/app/(shell)/tenant/settings/actions"
import { ActionButton } from "@/components/tenant/action-button"
import { ActionForm } from "@/components/settings/action-form"
import { membership } from "@/lib/auth"
import { requireOperator, tenantStore } from "@/lib/tenant"

export const dynamic = "force-dynamic"

/** The install's tenants and its operators (ADR 0010). Operators only. */
export default async function TenantsPage() {
  const viewer = await requireOperator()
  const tenants = await (await tenantStore()).list()
  const people = await (await membership()).people()
  const operators = people.filter((person) => person.platformAdmin)
  return (
    <main className="w-full space-y-6 p-6 text-sm">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Tenants</h1>
        <p className="text-xs text-muted-foreground">
          Each tenant is a customer organization with its own spaces, admins, settings and keys. Its admins run it from Tenant
          settings; operators create tenants and keep the install.
        </p>
      </header>
      <table className="w-full text-left text-sm">
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th className="py-2 font-medium">Tenant</th>
            <th className="py-2 font-medium">Slug</th>
            <th className="py-2 font-medium">WorkOS organization</th>
            <th className="py-2 font-medium">Spaces</th>
            <th className="py-2 font-medium">Admins</th>
            <th className="py-2 font-medium">
              <span className="sr-only">Delete</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-y">
          {tenants.map((tenant) => (
            <tr key={tenant.id}>
              <td className="py-2 font-medium">{tenant.name}</td>
              <td className="py-2 font-mono text-xs">{tenant.slug}</td>
              <td className="py-2 font-mono text-xs">{tenant.workosOrgId ?? <span className="text-muted-foreground">None</span>}</td>
              <td className="py-2">{tenant.spaces}</td>
              <td className="py-2">{tenant.admins}</td>
              <td className="py-2">
                {tenant.slug === DEFAULT_TENANT_SLUG ? null : (
                  // Deleting removes its spaces, admins, settings, keys and workflow versions; a tenant with runs is refused.
                  <ActionForm action={deleteTenantAction.bind(null, tenant.id)} className="flex items-center justify-end gap-2">
                    <input
                      name="confirm"
                      required
                      placeholder={`type ${tenant.slug}`}
                      aria-label={`Type ${tenant.slug} to delete ${tenant.name}`}
                      className="h-8 w-28 rounded-md border bg-background px-2 font-mono text-xs"
                    />
                    <Button type="submit" size="sm" variant="destructive">
                      Delete
                    </Button>
                  </ActionForm>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <section className="space-y-2">
        <h2 className="font-semibold">New tenant</h2>
        <p className="text-xs text-muted-foreground">It opens with one space, Main, and the admin you name. They manage the rest.</p>
        <ActionForm action={createTenantAction} className="grid max-w-2xl gap-2 sm:grid-cols-2">
          <input name="name" required maxLength={80} placeholder="Name, like Acme Corp" aria-label="Tenant name" className="h-9 rounded-md border bg-background px-2" />
          <input name="slug" required maxLength={40} placeholder="slug, like acme" aria-label="Tenant slug" className="h-9 rounded-md border bg-background px-2 font-mono text-xs" />
          <input name="firstAdmin" type="email" required placeholder="First admin's email" aria-label="First admin email" className="h-9 rounded-md border bg-background px-2" />
          <input name="workosOrgId" placeholder="WorkOS organization id (optional)" aria-label="WorkOS organization id" className="h-9 rounded-md border bg-background px-2 font-mono text-xs" />
          <div className="sm:col-span-2">
            <Button type="submit">Create tenant</Button>
          </div>
        </ActionForm>
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Operators</h2>
        <p className="text-xs text-muted-foreground">
          Operators create tenants, import the SYSTEM workflow, and act as an admin in every tenant. The install keeps at least one.
        </p>
        <ul className="divide-y rounded-md border">
          {people.map((person) => (
            <li key={person.id} className="flex flex-wrap items-center gap-2 p-3">
              <span className="font-medium">{person.name ?? person.email}</span>
              {person.name ? <span className="text-xs text-muted-foreground">{person.email}</span> : null}
              {person.id === viewer.id ? <span className="text-xs text-muted-foreground">(you)</span> : null}
              <span className="ml-auto">
                {person.platformAdmin ? (
                  operators.length > 1 ? (
                    <ActionButton action={setOperatorAction.bind(null, person.id, false)} label="Remove operator" variant="ghost" ariaLabel={`Remove operator from ${person.email}`} />
                  ) : (
                    <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">operator</span>
                  )
                ) : (
                  <ActionButton action={setOperatorAction.bind(null, person.id, true)} label="Make operator" ariaLabel={`Make ${person.email} an operator`} />
                )}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}
