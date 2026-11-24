import { openReviewCount } from "@/lib/review"
import { SidebarInset, SidebarProvider } from "@workspace/ui/components/sidebar"
import { AppSidebar } from "@/components/shell/app-sidebar"
import { ShellHeader } from "@/components/shell/shell-header"
import { authMode } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { needsAttention } from "@/lib/runs"
import { notifications } from "@/lib/notifications"
import { administers } from "@/lib/tenant"

export const dynamic = "force-dynamic"

/** shadcn sidebar-07: a collapsible-to-icons sidebar beside an inset holding the page. */
export default async function ShellLayout({ children }: { children: React.ReactNode }) {
  const { person, spaces, space } = await shellContext()
  const attention = await needsAttention(spaces)
  // Work counts what waits in the space being shown; Notifications counts what happened to this person.
  const workAttention = attention.gates.filter((item) => item.spaceId === space?.id).length
  const unreadNotifications = await (await notifications()).unread(person.id).catch(() => 0)
  // Open pull requests in the current space (slice 26).
  const openReviews = space ? await openReviewCount(space.id).catch(() => 0) : 0
  // Tenant settings show for the admins of the current space's tenant (ADR 0010).
  const tenantAdmin = space ? await administers(person, space.tenantId).catch(() => false) : false
  return (
    <SidebarProvider>
      <AppSidebar
        spaces={spaces}
        currentSpaceId={space?.id}
        person={{ email: person.email, name: person.name, platformAdmin: person.platformAdmin || authMode() === "off" }}
        tenantAdmin={tenantAdmin}
        tenantName={space?.tenantName}
        attention={attention.gates.length + attention.failed.length}
        workAttention={workAttention}
        unreadNotifications={unreadNotifications}
        openReviews={openReviews}
        canSignOut={authMode() === "workos"}
      />
      <SidebarInset className="min-w-0">
        <ShellHeader spaceName={space?.name} />
        <div className="min-w-0 flex-1">{children}</div>
      </SidebarInset>
    </SidebarProvider>
  )
}
