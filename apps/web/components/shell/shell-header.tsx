"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@workspace/ui/components/breadcrumb"
import { Separator } from "@workspace/ui/components/separator"
import { SidebarTrigger } from "@workspace/ui/components/sidebar"

const titles: Record<string, string> = {
  work: "Work",
  review: "Review",
  intake: "Intake",
  settings: "Space settings",
  members: "Members",
  general: "General",
  agent: "Agent",
  environment: "Environment",
  "source-control": "Source Control",
  trackers: "Trackers",
  platform: "Platform",
  workflows: "Workflows",
  new: "New intent",
  notifications: "Notifications",
}

/** Platform pages whose segment means something else under a space. */
const platformTitles: Record<string, string> = {
  settings: "Platform settings",
  tenants: "Tenants",
  spaces: "Spaces",
  users: "Users",
  agents: "Agents",
  environments: "Environments",
}

/** sidebar-07's inset header: the collapse toggle, then where you are, tenant or platform. */
type Crumb = { label: string; href: string }

/** Space pages crumb under the space name, tenant pages under Tenant, install pages under Operator; an intent sits under Work. */
function crumbsFor(pathname: string): { scope: "space" | "tenant" | "platform" | "overview"; crumbs: Crumb[] } {
  const parts = pathname.split("/").filter(Boolean)
  if (parts.length === 0) return { scope: "overview", crumbs: [] }
  if (parts[0] === "intents") {
    return { scope: "space", crumbs: [{ label: "Work", href: "/work" }, { label: parts[1] === "new" ? "New intent" : "Intent", href: pathname }] }
  }
  const platform = parts[0] === "platform"
  const tenant = parts[0] === "tenant"
  const rest = platform || tenant ? parts.slice(1) : parts
  const base = platform ? ["platform"] : tenant ? ["tenant"] : []
  return {
    scope: platform ? "platform" : tenant ? "tenant" : "space",
    crumbs: rest.map((part, index) => ({
      label: (platform || tenant ? (tenant && part === "settings" ? "Tenant settings" : platformTitles[part]) : undefined) ?? titles[part] ?? part,
      href: `/${[...base, ...rest.slice(0, index + 1)].join("/")}`,
    })),
  }
}

/** sidebar-07's inset header: the collapse toggle, then where you are, tenant or platform. */
export function ShellHeader({ spaceName }: { spaceName: string | undefined }) {
  const { scope, crumbs } = crumbsFor(usePathname())
  const root = scope === "platform" ? "Operator" : scope === "tenant" ? "Tenant" : scope === "overview" ? "Overview" : (spaceName ?? "Space")
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            {crumbs.length === 0 ? (
              <BreadcrumbPage>{root}</BreadcrumbPage>
            ) : (
              <span className={scope === "platform" || scope === "tenant" ? "font-medium text-brand" : "text-muted-foreground"}>{root}</span>
            )}
          </BreadcrumbItem>
          {crumbs.map((crumb, index) => (
            <span key={crumb.href} className="contents">
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                {index === crumbs.length - 1 ? (
                  <BreadcrumbPage>{crumb.label}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<Link href={crumb.href} />}>{crumb.label}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </span>
          ))}
        </BreadcrumbList>
      </Breadcrumb>
    </header>
  )
}
