"use client"

import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@workspace/ui/components/sidebar"
import { NavSection, type NavItem } from "@/components/shell/nav-section"
import { NavUser } from "@/components/shell/nav-user"
import { SpaceSwitcher, type SpaceOption } from "@/components/shell/space-switcher"

/**
 * The shell, built on shadcn's sidebar-07: the space switcher on top, then what belongs to the chosen
 * space, then its tenant (tenant admins), then the install (operators). ADR 0010.
 */
export function AppSidebar({
  spaces,
  currentSpaceId,
  person,
  attention,
  workAttention,
  unreadNotifications,
  openReviews,
  canSignOut,
  tenantAdmin,
  tenantName,
}: {
  spaces: SpaceOption[]
  currentSpaceId: string | undefined
  person: { name: string | null; email: string; platformAdmin: boolean }
  attention: number
  /** Gates waiting in the space being shown. */
  workAttention: number
  unreadNotifications: number
  /** Pull requests in the space still waiting to merge. */
  openReviews: number
  canSignOut: boolean
  /** The viewer administers the current space's tenant. */
  tenantAdmin: boolean
  tenantName: string | undefined
}) {
  const home: NavItem[] = [
    { title: "Overview", href: "/", icon: "overview", badge: attention || undefined },
    { title: "Notifications", href: "/notifications", icon: "notifications", badge: unreadNotifications || undefined, badgeTone: "brand" },
  ]
  const space: NavItem[] = [
    { title: "Work", href: "/work", icon: "work", badge: workAttention || undefined },
    { title: "Review", href: "/review", icon: "review", badge: openReviews || undefined, badgeTone: "brand" },
    { title: "Intake", href: "/intake", icon: "intake" },
    {
      title: "Space settings",
      href: "/settings",
      icon: "settings",
      items: [
        { title: "Members", href: "/settings/members" },
        { title: "General", href: "/settings/general" },
        { title: "Agent", href: "/settings/agent" },
        { title: "Environment", href: "/settings/environment" },
        { title: "Source Control", href: "/settings/source-control" },
        { title: "Trackers", href: "/settings/trackers" },
      ],
    },
  ]
  const tenant: NavItem[] = [
    {
      title: "Tenant settings",
      href: "/tenant/settings",
      icon: "platform",
      items: [
        { title: "Users", href: "/tenant/settings/users" },
        { title: "Spaces", href: "/tenant/settings/spaces" },
        { title: "Agents", href: "/tenant/settings/agents" },
        { title: "Environments", href: "/tenant/settings/environments" },
        { title: "Source Control", href: "/tenant/settings/source-control" },
        { title: "Trackers", href: "/tenant/settings/trackers" },
      ],
    },
  ]
  // Workflows stay with operators until the catalog is per tenant (slice 31c).
  const operator: NavItem[] = [
    { title: "Tenants", href: "/platform/tenants", icon: "platform" },
    { title: "Workflows", href: "/platform/workflows", icon: "workflows" },
  ]
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SpaceSwitcher spaces={spaces} currentId={currentSpaceId} />
      </SidebarHeader>
      <SidebarContent>
        <NavSection items={home} />
        <NavSection label="Space" items={space} />
        {tenantAdmin ? <NavSection label={tenantName ? `Tenant · ${tenantName}` : "Tenant"} items={tenant} tone="platform" /> : null}
        {person.platformAdmin ? <NavSection label="Operator" items={operator} tone="platform" /> : null}
      </SidebarContent>
      <SidebarFooter>
        <NavUser person={person} canSignOut={canSignOut} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
