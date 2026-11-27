import Link from "next/link"
import { revalidatePath } from "next/cache"
import type { NotificationKind } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { requireViewer } from "@/lib/auth"
import { notifications } from "@/lib/notifications"

export const dynamic = "force-dynamic"

const kindLabel: Record<NotificationKind, { label: string; className: string }> = {
  mention: { label: "Mention", className: "bg-brand/15 text-brand" },
  reply: { label: "Reply", className: "bg-muted text-muted-foreground" },
  "needs-you": { label: "Needs you", className: "bg-gate text-gate-foreground" },
  "stage-failed": { label: "Stage failed", className: "bg-destructive/15 text-destructive" },
  "run-failed": { label: "Run failed", className: "bg-destructive/15 text-destructive" },
  "run-finished": { label: "Finished", className: "bg-phase-operation/15 text-phase-operation" },
}

async function markAllRead() {
  "use server"
  const person = await requireViewer()
  await (await notifications()).markAllRead(person.id)
  revalidatePath("/", "layout")
}

function when(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`
}

/** What happened to you: mentions, replies, and runs you started that need you, failed, or finished. */
export default async function NotificationsPage() {
  const person = await requireViewer()
  const store = await notifications()
  const list = await store.list(person.id)
  const unread = list.filter((item) => !item.readAt).length
  return (
    <main className="w-full space-y-4 p-6 text-sm">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">Notifications</h1>
        <span className="text-muted-foreground">{unread === 0 ? "All read" : `${unread} unread`}</span>
        {unread > 0 ? (
          <form action={markAllRead} className="ml-auto">
            <Button type="submit" variant="outline" size="sm">
              Mark all read
            </Button>
          </form>
        ) : null}
      </header>
      {list.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-muted-foreground">
          Nothing yet. You hear here when someone mentions you or replies in your thread, and when a run you started needs you,
          fails a stage, or finishes.
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {list.map((item) => (
            <li key={item.id}>
              <Link href={`/notifications/${item.id}`} className={cn("flex items-start gap-3 p-3 hover:bg-muted/40", !item.readAt && "bg-brand/5")}>
                <span className={cn("mt-1 size-2 shrink-0 rounded-full", item.readAt ? "bg-transparent" : "bg-brand")} aria-label={item.readAt ? undefined : "Unread"} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className={cn("rounded px-1.5 py-0.5 text-[10px] font-semibold", kindLabel[item.kind].className)}>{kindLabel[item.kind].label}</span>
                    <span className={cn(!item.readAt && "font-semibold")}>{item.title}</span>
                  </span>
                  {item.body ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{item.body}</span> : null}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">{when(item.createdAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  )
}
