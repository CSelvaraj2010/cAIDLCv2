import "server-only"

import { roleAllows, type Person, type Role, type SpaceAction } from "@caidlc/core"
import { PostgresMembership } from "@caidlc/membership"
import { PostgresSpace, PostgresTenants } from "@caidlc/space"
import { withAuth } from "@workos-inc/authkit-nextjs"
import { redirect } from "next/navigation"
import { pool } from "@/lib/db"

/**
 * How people sign in.
 * - "workos": WorkOS AuthKit (WORKOS_CLIENT_ID, WORKOS_API_KEY, WORKOS_COOKIE_PASSWORD, NEXT_PUBLIC_WORKOS_REDIRECT_URI).
 * - "off": CAIDLC_AUTH=off, a local operator with every role. For development on one machine only.
 * - "unconfigured": neither; every page shows the setup page. The app fails closed.
 */
export type AuthMode = "workos" | "off" | "unconfigured"

export function authMode(): AuthMode {
  if (process.env.CAIDLC_AUTH === "off") return "off"
  const configured =
    process.env.WORKOS_CLIENT_ID &&
    process.env.WORKOS_API_KEY &&
    process.env.WORKOS_COOKIE_PASSWORD &&
    process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI
  return configured ? "workos" : "unconfigured"
}

const LOCAL_OPERATOR: Person = {
  id: "local-operator",
  email: "operator@localhost",
  name: "Local operator",
  platformAdmin: true,
}

let migrated: Promise<void> | undefined

/**
 * The membership store, migrated once per server process. A failed migration (say, Postgres was
 * still starting) is forgotten so the next request tries again instead of failing forever.
 */
export async function membership(): Promise<PostgresMembership> {
  const store = new PostgresMembership(pool())
  migrated ??= (async () => {
    await new PostgresSpace(pool()).migrate()
    await new PostgresTenants(pool()).migrate()
    await store.migrate()
  })().catch((error: unknown) => {
    migrated = undefined
    throw error
  })
  await migrated
  return store
}

/** The signed-in person, or null. */
export async function viewer(): Promise<Person | null> {
  const mode = authMode()
  if (mode === "off") return LOCAL_OPERATOR
  if (mode === "unconfigured") return null
  const { user } = await withAuth()
  if (!user) return null
  const store = await membership()
  // The callback records every sign-in; a missing row means the session predates this database.
  return (
    (await store.person(user.id)) ??
    (await store.signIn({ id: user.id, email: user.email, name: displayName(user) }))
  )
}

export function displayName(user: { firstName?: string | null; lastName?: string | null }): string | null {
  const name = [user.firstName, user.lastName].filter((part) => part && part.trim().length > 0).join(" ")
  return name.length > 0 ? name : null
}

/** The viewer, or a redirect to sign-in (or the setup page when sign-in is not configured). */
export async function requireViewer(): Promise<Person> {
  if (authMode() === "unconfigured") redirect("/setup")
  const person = await viewer()
  if (!person) redirect("/")
  return person
}

/**
 * The viewer's role on a space. The local operator and an install operator hold Owner everywhere; a tenant
 * admin holds Owner in every space of their tenant (ADR 0010); anyone else has their member role.
 */
export async function roleOn(person: Person, spaceId: string): Promise<Role | undefined> {
  if (authMode() === "off" || person.platformAdmin) return "Owner"
  const store = await membership()
  const tenant = await new PostgresTenants(pool()).ofSpace(spaceId)
  if (tenant && (await new PostgresTenants(pool()).administeredBy(person.email)).includes(tenant.id)) return "Owner"
  return store.role(spaceId, person.id)
}

export class AccessDenied extends Error {
  constructor(readonly status: 401 | 403) {
    super(status === 401 ? "Sign in first" : "You do not have access to that")
  }
}

/** Throws AccessDenied unless the viewer's role on the space allows the action. For routes and actions. */
export async function authorize(spaceId: string, action: SpaceAction): Promise<{ person: Person; role: Role }> {
  const person = await viewer()
  if (!person) throw new AccessDenied(401)
  const role = await roleOn(person, spaceId)
  if (!role || !roleAllows(role, action)) throw new AccessDenied(403)
  return { person, role }
}
