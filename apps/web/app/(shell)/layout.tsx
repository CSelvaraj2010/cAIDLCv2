import { Sidebar } from "@/components/shell/sidebar"
import { authMode } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { needsAttention } from "@/lib/runs"

export const dynamic = "force-dynamic"

export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  const { person, spaces, space } = await shellContext()
  const attention = await needsAttention(spaces)
  return (
    <div className="flex min-h-svh">
      <Sidebar
        spaces={spaces}
        currentSpaceId={space?.id}
        person={{ email: person.email, name: person.name, platformAdmin: person.platformAdmin }}
        attention={attention.gates.length + attention.failed.length}
        canSignOut={authMode() === "workos"}
      />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}
