import { redirect } from "next/navigation"

/** Platform settings open on Users, the sample Admin page's first tab. */
export default function PlatformSettingsPage() {
  redirect("/platform/settings/users")
}
