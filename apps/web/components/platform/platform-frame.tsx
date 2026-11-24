import Link from "next/link"
import type { ReactNode } from "react"
import { cn } from "@workspace/ui/lib/utils"

export const platformTabs = [
  { id: "users", label: "Users", href: "/platform/settings/users" },
  { id: "agents", label: "Agents", href: "/platform/settings/agents" },
  { id: "environments", label: "Environments", href: "/platform/settings/environments" },
  { id: "source-control", label: "Source Control", href: "/platform/settings/source-control" },
  { id: "trackers", label: "Trackers", href: "/platform/settings/trackers" },
] as const

/** Platform settings: the sample's Admin tabs. They apply to every space; only platform admins see them. */
export function PlatformFrame(props: { tab: (typeof platformTabs)[number]["id"]; children: ReactNode }) {
  return (
    <main className="w-full space-y-5 p-6 text-sm">
      <header className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="text-xl font-semibold">Platform settings</h1>
          <span className="text-muted-foreground">Every space</span>
        </div>
        <nav aria-label="Platform settings" className="flex flex-wrap gap-1 border-b pb-2">
          {platformTabs.map((tab) => (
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
