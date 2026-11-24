"use client"

import { useRouter } from "next/navigation"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@workspace/ui/components/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@workspace/ui/components/sidebar"
import { BoxesIcon, ChevronsUpDownIcon } from "lucide-react"

export type SpaceOption = { id: string; name: string; role: string; tenantId: string; tenantName: string }

/** The space switcher, grouped by tenant (ADR 0010): everything under the Space group belongs to the space chosen here. */
export function SpaceSwitcher({ spaces, currentId }: { spaces: SpaceOption[]; currentId: string | undefined }) {
  const { isMobile } = useSidebar()
  const router = useRouter()
  const current = spaces.find((space) => space.id === currentId) ?? spaces[0]
  const choose = (id: string) => {
    document.cookie = `caidlc_space=${encodeURIComponent(id)}; path=/; max-age=31536000; samesite=lax`
    router.refresh()
  }
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              />
            }
          >
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <BoxesIcon className="size-4" />
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{current?.name ?? "No space"}</span>
              <span className="truncate text-xs">{current ? `${current.tenantName} · ${current.role}` : "Ask an Owner to invite you"}</span>
            </div>
            <ChevronsUpDownIcon className="ml-auto" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" align="start" side={isMobile ? "bottom" : "right"} sideOffset={4}>
            {[...new Map(spaces.map((space) => [space.tenantId, space.tenantName])).entries()].map(([tenantId, tenantName]) => (
            <DropdownMenuGroup key={tenantId}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">{tenantName}</DropdownMenuLabel>
              {spaces.filter((space) => space.tenantId === tenantId).map((space) => (
                <DropdownMenuItem key={space.id} onClick={() => choose(space.id)} className="gap-2 p-2">
                  <div className="flex size-6 items-center justify-center rounded-md border">
                    <BoxesIcon className="size-3.5" />
                  </div>
                  <span className="flex-1 truncate">{space.name}</span>
                  <span className="text-xs text-muted-foreground">{space.role}</span>
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
