import Link from "next/link"
import type { ReactNode } from "react"
import { cn } from "@workspace/ui/lib/utils"

export const settingsTabs = [
  { id: "members", label: "Members", href: "/settings/members" },
  { id: "general", label: "General", href: "/settings/general" },
  { id: "agent", label: "Agent", href: "/settings/agent" },
  { id: "environment", label: "Environment", href: "/settings/environment" },
  {
    id: "source-control",
    label: "Source Control",
    href: "/settings/source-control",
  },
  { id: "trackers", label: "Trackers", href: "/settings/trackers" },
] as const

/** Space settings: the six tabs, the space's name, and whether the viewer may change it. */
export function SettingsFrame(props: {
  tab: (typeof settingsTabs)[number]["id"]
  spaceName: string
  canEdit: boolean
  children: ReactNode
}) {
  return (
    <main className="mx-auto max-w-3xl space-y-5 p-6 text-sm">
      <header className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h1 className="text-xl font-semibold">Space settings</h1>
          <span className="text-muted-foreground">{props.spaceName}</span>
        </div>
        <nav
          aria-label="Space settings"
          className="flex flex-wrap gap-1 border-b pb-2"
        >
          {settingsTabs.map((tab) => (
            <Link
              key={tab.id}
              href={tab.href}
              aria-current={tab.id === props.tab ? "page" : undefined}
              className={cn(
                "rounded px-2.5 py-1",
                tab.id === props.tab
                  ? "bg-muted font-medium"
                  : "text-muted-foreground hover:bg-muted"
              )}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
        {!props.canEdit && props.tab !== "members" ? (
          <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
            Owners and Admins change these settings. You can see them, and set
            your own personal keys.
          </p>
        ) : null}
      </header>
      {props.children}
    </main>
  )
}

export function NotMember() {
  return (
    <main className="mx-auto max-w-3xl p-6 text-sm">
      <h1 className="text-xl font-semibold">Space settings</h1>
      <p className="mt-2 text-muted-foreground">
        You are not a member of a space yet. Ask an Owner or Admin to invite
        you.
      </p>
    </main>
  )
}
