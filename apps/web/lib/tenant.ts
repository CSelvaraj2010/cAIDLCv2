import "server-only"

import { redirect } from "next/navigation"
import type { Person, Tenant } from "@caidlc/core"
import { PostgresTenantSettings, PostgresTenants } from "@caidlc/space"
import { authMode, requireViewer } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { pool } from "@/lib/db"

/** The standard stage image (packages/sandbox/docker). The web app names it; it never builds it. */
export const STANDARD_IMAGE = "caidlc-stage:local"

let migrated: Promise<void> | null = null

async function migrate(): Promise<void> {
  if (!migrated) {
    migrated = (async () => {
      await new PostgresTenants(pool()).migrate()
      await new PostgresTenantSettings(pool()).migrate()
    })().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
}

/** Tenants and their admins (ADR 0010). */
export async function tenantStore(): Promise<PostgresTenants> {
  await migrate()
  return new PostgresTenants(pool())
}

/** Each tenant's agent policy and toolchains. */
export async function tenantSettingsStore(): Promise<PostgresTenantSettings> {
  await migrate()
  return new PostgresTenantSettings(pool())
}

/** The install-wide operator (people.platform_admin): creates tenants and acts as an admin in every tenant. */
export function isOperator(person: Person): boolean {
  return authMode() === "off" || person.platformAdmin
}

/** Whether the person administers this tenant: its admin list, or the operator. */
export async function administers(person: Person, tenantId: string): Promise<boolean> {
  if (isOperator(person)) return true
  return (await (await tenantStore()).administeredBy(person.email)).includes(tenantId)
}

export type TenantContext = { person: Person; tenant: Tenant; isAdmin: boolean; spaceId: string }

/** The tenant of the space the shell shows, and whether the viewer administers it. */
export async function tenantContext(): Promise<TenantContext | null> {
  const { person, space } = await shellContext()
  if (!space) return null
  const tenant = await (await tenantStore()).ofSpace(space.id)
  if (!tenant) return null
  return { person, tenant, isAdmin: await administers(person, tenant.id), spaceId: space.id }
}

/** Tenant settings pages are for that tenant's admins; anyone else goes to Overview. */
export async function requireTenantAdmin(): Promise<TenantContext> {
  const context = await tenantContext()
  if (!context?.isAdmin) redirect("/")
  return context
}

/** Install pages (Tenants, and Workflows until slice 31c) are for operators. */
export async function requireOperator(): Promise<Person> {
  const person = await requireViewer()
  if (!isOperator(person)) redirect("/")
  return person
}

export class NotAllowed extends Error {}

/** For server actions: the viewer when they administer this tenant, or a refusal. */
export async function tenantAdmin(tenantId: string): Promise<Person> {
  const person = await requireViewer()
  if (!(await administers(person, tenantId))) throw new NotAllowed("Only this tenant's admins change its settings")
  return person
}

/** For server actions: the operator, or a refusal. */
export async function operator(): Promise<Person> {
  const person = await requireViewer()
  if (!isOperator(person)) throw new NotAllowed("Only an operator does this")
  return person
}
