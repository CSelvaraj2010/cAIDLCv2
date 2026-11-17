"use client"

import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { cn } from "@workspace/ui/lib/utils"

type Space = { id: string; name: string; role: string }

const items = [
  { href: "/", label: "Overview" },
  { href: "/work", label: "Work" },
  { href: "/review", label: "Review" },
  { href: "/intake", label: "Intake" },
]

/** Mastra Factory's sidebar, holding the sample's Workflows and Settings entries. */
export function Sidebar(props: {
  spaces: Space[]
  currentSpaceId: string | undefined
  person: { email: string; name: string | null; platformAdmin: boolean }
  attention: number
  canSignOut: boolean
}) {
  const pathname = usePathname()
  const router = useRouter()
  const nav = [
    ...items,
    ...(props.person.platformAdmin ? [{ href: "/workflows", label: "Workflows" }] : []),
    { href: "/settings", label: "Settings" },
  ]
  const active = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`))
  return (
    <aside className="flex w-56 shrink-0 flex-col border-r bg-muted/30">
      <div className="border-b p-3">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          Space
          <select
            aria-label="Space"
            className="h-8 rounded-md border bg-background px-2 text-sm text-foreground"
            value={props.currentSpaceId ?? ""}
            onChange={(event) => {
              document.cookie = `caidlc_space=${encodeURIComponent(event.target.value)}; path=/; max-age=31536000; samesite=lax`
              router.refresh()
            }}
          >
            {props.spaces.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <nav className="flex flex-1 flex-col gap-0.5 p-2 text-sm">
        {nav.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active(item.href) ? "page" : undefined}
            className={cn(
              "flex items-center justify-between rounded-md px-2 py-1.5 hover:bg-muted",
              active(item.href) && "bg-muted font-medium",
            )}
          >
            {item.label}
            {item.href === "/" && props.attention > 0 ? (
              <span className="rounded-full bg-amber-500 px-1.5 text-xs font-medium text-white" title="Needs attention">
                {props.attention}
              </span>
            ) : null}
          </Link>
        ))}
      </nav>
      <div className="border-t p-3 text-xs text-muted-foreground">
        <div className="truncate" title={props.person.email}>
          {props.person.name ?? props.person.email}
        </div>
        {props.canSignOut ? (
          <a href="/sign-out" className="mt-1 inline-block hover:underline">
            Sign out
          </a>
        ) : null}
      </div>
    </aside>
  )
}
