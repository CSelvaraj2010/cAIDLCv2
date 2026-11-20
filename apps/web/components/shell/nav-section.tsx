"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@workspace/ui/components/collapsible"
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@workspace/ui/components/sidebar"
import { cn } from "@workspace/ui/lib/utils"
import {
  BellIcon,
  ChevronRightIcon,
  GitPullRequestIcon,
  InboxIcon,
  LayoutDashboardIcon,
  ServerCogIcon,
  Settings2Icon,
  SquareKanbanIcon,
  WorkflowIcon,
} from "lucide-react"

/** Icons by name, so the server layout can pass plain data to this client component. */
const icons = {
  overview: LayoutDashboardIcon,
  notifications: BellIcon,
  work: SquareKanbanIcon,
  review: GitPullRequestIcon,
  intake: InboxIcon,
  settings: Settings2Icon,
  workflows: WorkflowIcon,
  platform: ServerCogIcon,
}

export type NavItem = {
  title: string
  href: string
  icon: keyof typeof icons
  badge?: number
  /** Amber means waiting on you (the default); brand is for unread news. */
  badgeTone?: "gate" | "brand"
  items?: { title: string; href: string; disabled?: boolean }[]
}

function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`)
}

export function NavSection({ label, items, tone }: { label?: string; items: NavItem[]; tone?: "platform" }) {
  const pathname = usePathname()
  return (
    <SidebarGroup>
      {label ? (
        <SidebarGroupLabel className={cn(tone === "platform" && "gap-1.5 font-semibold text-brand")}>
          {tone === "platform" ? <span className="size-1.5 rounded-full bg-brand" aria-hidden /> : null}
          {label}
        </SidebarGroupLabel>
      ) : null}
      <SidebarMenu>
        {items.map((item) => {
          const Icon = icons[item.icon]
          const active = isActive(pathname, item.href)
          if (!item.items || item.items.length === 0) {
            return (
              <SidebarMenuItem key={item.href}>
                <SidebarMenuButton isActive={active} tooltip={item.title} render={<Link href={item.href} />}>
                  <Icon />
                  <span>{item.title}</span>
                </SidebarMenuButton>
                {item.badge ? (
                  <SidebarMenuBadge className={item.badgeTone === "brand" ? "bg-brand font-semibold text-white" : "bg-gate font-semibold text-gate-foreground"}>
                    {item.badge}
                  </SidebarMenuBadge>
                ) : null}
              </SidebarMenuItem>
            )
          }
          return (
            <Collapsible
              key={item.href}
              defaultOpen={active}
              className="group/collapsible"
              render={<SidebarMenuItem />}
            >
              <CollapsibleTrigger render={<SidebarMenuButton isActive={active} tooltip={item.title} />}>
                <Icon />
                <span>{item.title}</span>
                <ChevronRightIcon className="ml-auto transition-transform duration-200 group-data-open/collapsible:rotate-90" />
              </CollapsibleTrigger>
              <CollapsibleContent>
                <SidebarMenuSub>
                  {item.items.map((sub) => (
                    <SidebarMenuSubItem key={sub.title}>
                      {sub.disabled ? (
                        <SidebarMenuSubButton aria-disabled className="pointer-events-none opacity-50">
                          <span>{sub.title}</span>
                        </SidebarMenuSubButton>
                      ) : (
                        <SidebarMenuSubButton isActive={pathname === sub.href} render={<Link href={sub.href} />}>
                          <span>{sub.title}</span>
                        </SidebarMenuSubButton>
                      )}
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              </CollapsibleContent>
            </Collapsible>
          )
        })}
      </SidebarMenu>
    </SidebarGroup>
  )
}
