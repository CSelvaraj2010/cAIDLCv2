import { redirect } from "next/navigation"

/** Platform settings became Tenant settings (ADR 0010). */
export default function PlatformSettingsMoved() {
  redirect("/tenant/settings/users")
}
