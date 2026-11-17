import { SidebarInset, SidebarProvider } from "@workspace/ui/components/sidebar"
import { AppSidebar } from "@/components/shell/app-sidebar"
import { ShellHeader } from "@/components/shell/shell-header"
import { authMode } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { needsAttention } from "@/lib/runs"

export const dynamic = "force-dynamic"

/** shadcn sidebar-07: a collapsible-to-icons sidebar beside an inset holding the page. */
export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  const { person, spaces, space } = await shellContext()
  const attention = await needsAttention(spaces)
  return (
    <SidebarProvider>
      <AppSidebar
        spaces={spaces}
        currentSpaceId={space?.id}
        person={{ email: person.email, name: person.name, platformAdmin: person.platformAdmin }}
        attention={attention.gates.length + attention.failed.length}
        canSignOut={authMode() === "workos"}
      />
      <SidebarInset className="min-w-0">
        <ShellHeader spaceName={space?.name} />
        <div className="min-w-0 flex-1">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  )
}
