import { redirect } from "next/navigation"

/** Members moved under Space settings. */
export default function MembersRedirect() {
  redirect("/settings/members")
}
