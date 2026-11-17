import { canGrant, roleAllows, roleSchema, type Role } from "@caidlc/core"
import { PostgresSpace } from "@caidlc/space"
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
import { AccessDenied, authorize, membership, requireViewer, roleOn } from "@/lib/auth"
import { pool } from "@/lib/db"

export const dynamic = "force-dynamic"

async function defaultSpaceId(): Promise<string> {
  const spaces = new PostgresSpace(pool())
  await spaces.migrate()
  return (await spaces.ensureDefault()).id
}

/** Owners and Admins invite by email. The invite becomes a member when that person first signs in. */
async function invite(formData: FormData) {
  "use server"
  const spaceId = await defaultSpaceId()
  const email = String(formData.get("email") ?? "")
  const role = roleSchema.parse(String(formData.get("role") ?? "Member"))
  try {
    const { person, role: own } = await authorize(spaceId, "invite")
    if (!canGrant(own, role)) throw new AccessDenied(403)
    await (await membership()).invite({ spaceId, email, role, invitedBy: person.id })
  } catch (error) {
    if (error instanceof AccessDenied) return
    throw error
  }
  revalidatePath("/settings/members")
}

export default async function MembersPage() {
  const person = await requireViewer()
  const spaceId = await defaultSpaceId()
  const own = await roleOn(person, spaceId)
  if (!own) {
    return (
      <main className="mx-auto max-w-3xl p-6 text-sm">
        <h1 className="text-xl font-semibold">Members</h1>
        <p className="mt-2 text-muted-foreground">You are not a member of this space. Ask an Owner or Admin to invite {person.email}.</p>
      </main>
    )
  }
  const members = await (await membership()).members(spaceId)
  const grantable = (["Owner", "Admin", "Member"] as Role[]).filter((role) => canGrant(own, role))
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6 text-sm">
      <header className="flex items-baseline justify-between">
        <h1 className="text-xl font-semibold">Members</h1>
        <span className="text-muted-foreground">
          {person.email} · {own}
          {person.platformAdmin ? " · platform admin" : ""}
        </span>
      </header>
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
                <Badge variant={member.status === "ACTIVE" ? "default" : "outline"}>
                  {member.status === "ACTIVE" ? "Active" : "Invited"}
                </Badge>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {roleAllows(own, "invite") ? (
        <form action={invite} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Email</span>
            <input name="email" type="email" required className="h-9 w-72 rounded-md border bg-background px-3" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Role</span>
            <select name="role" defaultValue="Member" className="h-9 rounded-md border bg-background px-2">
              {grantable.map((role) => (
                <option key={role}>{role}</option>
              ))}
            </select>
          </label>
          <Button type="submit">Invite</Button>
        </form>
      ) : null}
    </main>
  )
}
