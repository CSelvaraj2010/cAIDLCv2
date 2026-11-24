import { setPlatformAdminAction } from "@/app/(shell)/platform/settings/actions"
import { ActionButton } from "@/components/platform/action-button"
import { PlatformFrame } from "@/components/platform/platform-frame"
import { authMode, membership } from "@/lib/auth"
import { requirePlatformAdmin } from "@/lib/platform"

export const dynamic = "force-dynamic"

/** Everyone who has signed in, their spaces, and who is a platform admin. Space roles stay in each space. */
export default async function PlatformUsersPage() {
  const viewer = await requirePlatformAdmin()
  const people = await (await membership()).people()
  const admins = people.filter((person) => person.platformAdmin).length
  return (
    <PlatformFrame tab="users">
      <p className="text-xs text-muted-foreground">
        A person appears here after their first sign-in. Platform admins edit workflows in the Composer and these settings.
        Roles in a space (Owner, Admin, Member) are set in that space&apos;s Members tab. The platform keeps at least one platform
        admin.
      </p>
      {authMode() === "off" ? (
        <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
          Sign-in is off (<code>CAIDLC_AUTH=off</code>): the local operator is a platform admin and is not listed.
        </p>
      ) : null}
      {people.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">No one has signed in yet.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">Person</th>
              <th className="py-2 font-medium">Spaces</th>
              <th className="py-2 font-medium">Last seen</th>
              <th className="py-2 text-right font-medium">Platform admin</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {people.map((person) => (
              <tr key={person.id} className="align-top">
                <td className="py-2">
                  <span className="font-medium">{person.name ?? person.email}</span>
                  {person.name ? <span className="block text-xs text-muted-foreground">{person.email}</span> : null}
                  {person.id === viewer.id ? <span className="text-xs text-muted-foreground"> (you)</span> : null}
                </td>
                <td className="py-2 text-xs">
                  {person.spaces.length === 0 ? (
                    <span className="text-muted-foreground">None</span>
                  ) : (
                    person.spaces.map((space) => (
                      <span key={space.spaceId} className="mr-2 inline-block">
                        {space.spaceName} <span className="text-muted-foreground">· {space.role}</span>
                      </span>
                    ))
                  )}
                </td>
                <td className="py-2 text-xs text-muted-foreground">{person.lastSeenAt.slice(0, 10)}</td>
                <td className="py-2 text-right">
                  {person.platformAdmin ? (
                    <span className="inline-flex items-center gap-2">
                      <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">admin</span>
                      {admins > 1 ? (
                        <ActionButton
                          action={setPlatformAdminAction.bind(null, person.id, false)}
                          label="Remove"
                          variant="ghost"
                          ariaLabel={`Remove platform admin from ${person.email}`}
                        />
                      ) : null}
                    </span>
                  ) : (
                    <ActionButton
                      action={setPlatformAdminAction.bind(null, person.id, true)}
                      label="Make platform admin"
                      ariaLabel={`Make ${person.email} a platform admin`}
                    />
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </PlatformFrame>
  )
}
