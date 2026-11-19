import { redirect } from "next/navigation"

/** Space settings opens on General; the six tabs are in the frame. */
export default function SettingsPage() {
  redirect("/settings/general")
}
