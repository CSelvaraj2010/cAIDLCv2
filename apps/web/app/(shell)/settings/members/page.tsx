import { businessRoles, canGrant, roleAllows, roleSchema, roles } from "@caidlc/core"
import { revalidatePath } from "next/cache"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@workspace/ui/components/table"
import { removeMemberAction, setBusinessRolesAction, setMemberRoleAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { AccessDenied, authorize, membership } from "@/lib/auth"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** Owners invite by email. The invite becomes a member when that person first signs in. */
async function invite(spaceId: string, formData: FormData) {
  "use server"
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

/**
 * Members (slice 40, as the sample's Members tab). Space access is Owner or Member: a space may have several Owners,
 * and the last one stays. Business roles say what each member does here; everyone sees them, only Owners edit them,
 * and they never grant access.
 */
export default async function MembersPage() {
  // The space the shell shows, as the other Space settings tabs do.
  const context = await settingsContext()
  if (!context) return <NotMember />
  const { person, role: own } = context
  const spaceId = context.space.id
  const members = await (await membership()).members(spaceId)
  const manages = roleAllows(own, "invite")
  return (
    <SettingsFrame tab="members" spaceName={context.space.name} canEdit={context.canEdit}>
      <p className="text-xs text-muted-foreground">
        You: {person.email} · {own}
        {person.platformAdmin ? " · operator" : ""}
      </p>
      <p className="text-xs text-muted-foreground">
        Owners manage members, settings and deletion; Members compose, start, answer and discuss. Business roles describe what
        someone does in this space and grant nothing.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Email</TableHead>
            <TableHead>Access</TableHead>
            <TableHead>Business roles</TableHead>
            <TableHead>Status</TableHead>
            {manages ? (
              <TableHead>
                <span className="sr-only">Remove</span>
              </TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {members.map((member) => (
            <TableRow key={member.email} className="align-top">
              <TableCell>{member.email}</TableCell>
              <TableCell>
                {manages ? (
                  <ActionForm action={setMemberRoleAction.bind(null, spaceId, member.email)} className="flex items-center gap-1.5">
                    <select
                      name="role"
                      defaultValue={member.role}
                      aria-label={`Access for ${member.email}`}
                      className="h-8 rounded-md border bg-background px-2 text-sm"
                    >
                      {roles.map((role) => (
                        <option key={role}>{role}</option>
                      ))}
                    </select>
                    <Button type="submit" size="sm" variant="ghost">
                      Save
                    </Button>
                  </ActionForm>
                ) : (
                  member.role
                )}
              </TableCell>
              <TableCell>
                <div className="flex flex-wrap gap-1">
                  {member.businessRoles.length === 0 ? <span className="text-xs text-muted-foreground">None</span> : null}
                  {member.businessRoles.map((role) => (
                    <span key={role} className="rounded bg-muted px-1.5 py-0.5 text-[11px]">
                      {role}
                    </span>
                  ))}
                </div>
                {manages ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-muted-foreground">Edit roles</summary>
                    <ActionForm action={setBusinessRolesAction.bind(null, spaceId, member.email)} className="mt-1 space-y-1">
                      <div className="grid gap-1 sm:grid-cols-2">
                        {businessRoles.map((role) => (
                          <label key={role} className="flex items-center gap-1.5 text-xs">
                            <input type="checkbox" name="businessRoles" value={role} defaultChecked={member.businessRoles.includes(role)} />
                            {role}
                          </label>
                        ))}
                      </div>
                      <Button type="submit" size="sm" variant="outline">
                        Save roles
                      </Button>
                    </ActionForm>
                  </details>
                ) : null}
              </TableCell>
              <TableCell>
                <Badge variant={member.status === "ACTIVE" ? "default" : "outline"}>
                  {member.status === "ACTIVE" ? "Active" : "Invited"}
                </Badge>
              </TableCell>
              {manages ? (
                <TableCell>
                  <ActionForm action={removeMemberAction.bind(null, spaceId, member.email)}>
                    <Button type="submit" size="sm" variant="ghost" aria-label={`Remove ${member.email}`}>
                      Remove
                    </Button>
                  </ActionForm>
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {manages ? (
        <form action={invite.bind(null, spaceId)} className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Email</span>
            <input name="email" type="email" required className="h-9 w-72 rounded-md border bg-background px-3" />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">Access</span>
            <select name="role" defaultValue="Member" className="h-9 rounded-md border bg-background px-2">
              {roles.map((role) => (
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
