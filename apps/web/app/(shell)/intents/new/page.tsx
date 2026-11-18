import { redirect } from "next/navigation"

/** New intent lives on the Work board: its button opens a draft, and drafts show in the Draft column. */
export default function NewIntentPage() {
  redirect("/work")
}
