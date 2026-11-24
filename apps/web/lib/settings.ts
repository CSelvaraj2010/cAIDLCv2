import "server-only"

import {
  credentialKinds,
  platformCredential,
  roleAllows,
  secretKey,
  type CredentialKind,
  type CredentialListing,
  type Role,
} from "@caidlc/core"
import { PostgresCredentials, PostgresSpace } from "@caidlc/space"
import { requireViewer, roleOn } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { loadEnvFile, pool } from "@/lib/db"

let migrated: Promise<void> | null = null

/** The space store with slice 19's columns. */
export async function spaceStore(): Promise<PostgresSpace> {
  const store = new PostgresSpace(pool())
  if (!migrated) {
    migrated = store.migrate().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
  return store
}

let credentialsMigrated: Promise<void> | null = null

/** Encrypted personal and space credentials. Null when the platform has no CAIDLC_SECRET_KEY. */
export async function credentialStore(): Promise<PostgresCredentials | null> {
  loadEnvFile()
  const raw = process.env.CAIDLC_SECRET_KEY
  if (!raw || raw.length < 32) return null
  const store = new PostgresCredentials(pool(), secretKey(raw))
  if (!credentialsMigrated) {
    credentialsMigrated = store.migrate().catch((error: unknown) => {
      credentialsMigrated = null
      throw error
    })
  }
  await credentialsMigrated
  return store
}

export type SettingsContext = {
  person: Awaited<ReturnType<typeof requireViewer>>
  space: { id: string; name: string }
  role: Role
  canEdit: boolean
}

/** The space the shell shows and the viewer's role on it; null when they are not a member. */
export async function settingsContext(): Promise<SettingsContext | null> {
  const { person, space } = await shellContext()
  if (!space) return null
  const role = await roleOn(person, space.id)
  if (!role) return null
  return {
    person,
    space: { id: space.id, name: space.name },
    role,
    canEdit: roleAllows(role, "edit-settings"),
  }
}

export type CredentialView = {
  kind: CredentialKind
  personal: CredentialListing | null
  space: CredentialListing | null
  /** Set by a platform admin (slice 31), or in the worker's environment. */
  platform: boolean
  /** The platform-level key a platform admin stored, if any: it wins over the environment. */
  platformStored: CredentialListing | null
  /** Which one a run started by this viewer uses. */
  uses: "personal" | "space" | "platform" | null
}

/** Each kind with its three levels, as the viewer may see them (never a value). */
export async function credentialViews(
  spaceId: string,
  personId: string,
  kinds: readonly CredentialKind[] = credentialKinds
): Promise<CredentialView[] | null> {
  const store = await credentialStore()
  if (!store) return null
  const listed = await store.list({ spaceId, personId })
  loadEnvFile()
  return kinds.map((kind) => {
    const personal =
      listed.find((item) => item.kind === kind && item.level === "personal") ??
      null
    const space =
      listed.find((item) => item.kind === kind && item.level === "space") ??
      null
    const platformStored = listed.find((item) => item.kind === kind && item.level === "platform") ?? null
    const platform = platformStored !== null || platformCredential(kind, process.env) !== undefined
    return {
      kind,
      personal,
      space,
      platform,
      platformStored,
      uses: personal
        ? "personal"
        : space
          ? "space"
          : platform
            ? "platform"
            : null,
    }
  })
}
