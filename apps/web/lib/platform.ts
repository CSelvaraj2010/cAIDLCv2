import "server-only"

import { redirect } from "next/navigation"
import { PostgresPlatform } from "@caidlc/space"
import type { Person } from "@caidlc/core"
import { requireViewer } from "@/lib/auth"
import { pool } from "@/lib/db"

/** The standard stage image (packages/sandbox/docker). The web app names it; it never builds it. */
export const STANDARD_IMAGE = "caidlc-stage:local"

let migrated: Promise<void> | null = null

/** Platform settings (slice 31). The table is created on first use. */
export async function platformStore(): Promise<PostgresPlatform> {
  const store = new PostgresPlatform(pool())
  if (!migrated) {
    migrated = store.migrate().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
  return store
}

/** Platform settings pages are for platform admins; anyone else goes to Overview. */
export async function requirePlatformAdmin(): Promise<Person> {
  const person = await requireViewer()
  if (!person.platformAdmin) redirect("/")
  return person
}

export class NotPlatformAdmin extends Error {
  constructor() {
    super("Only a platform admin changes platform settings")
  }
}

/** For server actions: the platform admin, or a refusal. */
export async function platformAdmin(): Promise<Person> {
  const person = await requireViewer()
  if (!person.platformAdmin) throw new NotPlatformAdmin()
  return person
}
