import { redirect } from "next/navigation"

/** Tenant settings open on Users, the sample Admin page's first tab. */
export default function TenantSettingsPage() {
  redirect("/tenant/settings/users")
}
