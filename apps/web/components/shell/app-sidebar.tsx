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
 * The shell, built on shadcn's sidebar-07: the space switcher on top, then what belongs to the
 * chosen space (tenant), then what belongs to the whole platform (platform admins only).
 */
export function AppSidebar({
  spaces,
  currentSpaceId,
  person,
  attention,
  canSignOut,
}: {
  spaces: SpaceOption[]
  currentSpaceId: string | undefined
  person: { name: string | null; email: string; platformAdmin: boolean }
  attention: number
  canSignOut: boolean
}) {
  const home: NavItem[] = [{ title: "Overview", href: "/", icon: "overview", badge: attention || undefined }]
  const space: NavItem[] = [
    { title: "Work", href: "/work", icon: "work" },
    { title: "Review", href: "/review", icon: "review" },
    { title: "Intake", href: "/intake", icon: "intake" },
    {
      title: "Space settings",
      href: "/settings",
      icon: "settings",
      items: [
        { title: "Overview", href: "/settings" },
        { title: "Members", href: "/settings/members" },
        { title: "General", href: "/settings/general", disabled: true },
        { title: "Agent", href: "/settings/agent", disabled: true },
        { title: "Environment", href: "/settings/environment", disabled: true },
        { title: "Source Control", href: "/settings/source-control", disabled: true },
        { title: "Trackers", href: "/settings/trackers", disabled: true },
      ],
    },
  ]
  const platform: NavItem[] = [
    { title: "Workflows", href: "/platform/workflows", icon: "workflows" },
    {
      title: "Platform settings",
      href: "/platform/settings",
      icon: "platform",
      items: [
        { title: "Overview", href: "/platform/settings" },
        { title: "Users", href: "/platform/settings/users", disabled: true },
        { title: "Agents", href: "/platform/settings/agents", disabled: true },
        { title: "Environments", href: "/platform/settings/environments", disabled: true },
        { title: "Source Control", href: "/platform/settings/source-control", disabled: true },
        { title: "Trackers", href: "/platform/settings/trackers", disabled: true },
      ],
    },
  ]
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <SpaceSwitcher spaces={spaces} currentId={currentSpaceId} />
      </SidebarHeader>
      <SidebarContent>
        <NavSection items={home} />
        <NavSection label="Space" items={space} />
        {person.platformAdmin ? <NavSection label="Platform" items={platform} tone="platform" /> : null}
      </SidebarContent>
      <SidebarFooter>
        <NavUser person={person} canSignOut={canSignOut} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  )
}
