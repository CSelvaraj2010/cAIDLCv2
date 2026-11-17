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
  intents: "Intent",
  platform: "Platform",
  workflows: "Workflows",
}

/** sidebar-07's inset header: the collapse toggle, then where you are, tenant or platform. */
export function ShellHeader({ spaceName }: { spaceName: string | undefined }) {
  const pathname = usePathname()
  const parts = pathname.split("/").filter(Boolean)
  const scope = parts[0] === "platform" ? "Platform" : parts.length === 0 ? "Overview" : (spaceName ?? "Space")
  const trail = (parts[0] === "platform" ? parts.slice(1) : parts).filter((part) => part !== "intents" || parts.length < 3)
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
      <SidebarTrigger className="-ml-1" />
      <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            {trail.length === 0 ? <BreadcrumbPage>{scope}</BreadcrumbPage> : <span className="text-muted-foreground">{scope}</span>}
          </BreadcrumbItem>
          {trail.map((part, index) => {
            const href = `/${(parts[0] === "platform" ? ["platform", ...trail] : trail).slice(0, (parts[0] === "platform" ? 1 : 0) + index + 1).join("/")}`
            const label = titles[part] ?? (part.startsWith("run_") ? "Intent" : part)
            const last = index === trail.length - 1
            return (
              <span key={href} className="contents">
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  {last ? <BreadcrumbPage>{label}</BreadcrumbPage> : <BreadcrumbLink render={<Link href={href} />}>{label}</BreadcrumbLink>}
                </BreadcrumbItem>
              </span>
            )
          })}
        </BreadcrumbList>
      </Breadcrumb>
    </header>
  )
}
