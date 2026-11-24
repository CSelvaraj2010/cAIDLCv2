import Link from "next/link"
import type { ReactNode } from "react"
import { cn } from "@workspace/ui/lib/utils"

export const tenantTabs = [
  { id: "users", label: "Users", href: "/tenant/settings/users" },
  { id: "spaces", label: "Spaces", href: "/tenant/settings/spaces" },
  { id: "agents", label: "Agents", href: "/tenant/settings/agents" },
  { id: "environments", label: "Environments", href: "/tenant/settings/environments" },
  { id: "source-control", label: "Source Control", href: "/tenant/settings/source-control" },
  { id: "trackers", label: "Trackers", href: "/tenant/settings/trackers" },
] as const

/** Tenant settings: the sample's Admin tabs plus Spaces. They apply to the tenant's spaces; its admins edit them. */
export function TenantFrame(props: { tab: (typeof tenantTabs)[number]["id"]; tenantName: string; children: ReactNode }) {
  return (
    <main className="w-full space-y-5 p-6 text-sm">
      <header className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="text-xl font-semibold">Tenant settings</h1>
          <span className="text-muted-foreground">{props.tenantName}</span>
        </div>
        <nav aria-label="Tenant settings" className="flex flex-wrap gap-1 border-b pb-2">
          {tenantTabs.map((tab) => (
            <Link
              key={tab.id}
              href={tab.href}
              aria-current={tab.id === props.tab ? "page" : undefined}
              className={cn("rounded px-2.5 py-1", tab.id === props.tab ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted")}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
      </header>
      {props.children}
    </main>
  )
}
