import { redirect } from "next/navigation"
import { shellContext } from "@/lib/current-space"

export const dynamic = "force-dynamic"

/** Platform pages span every space, so only platform admins reach them. */
export default async function PlatformLayout({ children }: { children: React.ReactNode }) {
  const { person } = await shellContext()
  if (!person.platformAdmin) redirect("/")
  return children
}
