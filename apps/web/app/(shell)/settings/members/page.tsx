import { canGrant, roleAllows, roleSchema, type Role } from "@caidlc/core"
import { revalidatePath } from "next/cache"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@workspace/ui/components/table"
import { AccessDenied, authorize, membership } from "@/lib/auth"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** Owners and Admins invite by email. The invite becomes a member when that person first signs in. */
async function invite(spaceId: string, formData: FormData) {
  "use server"
  const email = String(formData.get("email") ?? "")
  const role = roleSchema.parse(String(formData.get("role") ?? "Member"))
  try {
    const { person, role: own } = await authorize(spaceId, "invite")
    if (!canGrant(own, role)) throw new AccessDenied(403)
    await (
      await membership()
    ).invite({ spaceId, email, role, invitedBy: person.id })
  } catch (error) {
    if (error instanceof AccessDenied) return
    throw error
  }
  revalidatePath("/settings/members")
}

export default async function MembersPage() {
  // The space the shell shows, as the other Space settings tabs do.
  const context = await settingsContext()
  if (!context) return <NotMember />
  const { person, role: own } = context
  const spaceId = context.space.id
  const members = await (await membership()).members(spaceId)
  const grantable = (["Owner", "Admin", "Member"] as Role[]).filter((role) =>
    canGrant(own, role)
  )
  return (
    <SettingsFrame
      tab="members"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <p className="text-xs text-muted-foreground">
        You: {person.email} · {own}
        {person.platformAdmin ? " · platform admin" : ""}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Role</TableHead>
            <TableHead>Status</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((member) => (
            <TableRow key={member.email}>
              <TableCell>{member.email}</TableCell>
              <TableCell>{member.role}</TableCell>
              <TableCell>
                <Badge
                  variant={member.status === "ACTIVE" ? "default" : "outline"}
                >
                  {member.status === "ACTIVE" ? "Active" : "Invited"}
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {roleAllows(own, "invite") ? (
        <form
          action={invite.bind(null, spaceId)}
          className="flex flex-wrap items-end gap-2"
        >
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Email</span>
            <input
              name="email"
              type="email"
              required
              className="h-9 w-72 rounded-md border bg-background px-3"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Role</span>
            <select
              name="role"
              defaultValue="Member"
              className="h-9 rounded-md border bg-background px-2"
            >
              {grantable.map((role) => (
                <option key={role}>{role}</option>
              ))}
            </select>
          </label>
          <Button type="submit">Invite</Button>
        </form>
      ) : null}
    </SettingsFrame>
  )
}
