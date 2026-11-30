import "server-only"

import {
  cliProvider,
  credentialKinds,
  modelFor,
  platformCredential,
  roleAllows,
  secretKey,
  type CliId,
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
  /** Set by a tenant admin (ADR 0010), or in the install's environment. */
  platform: boolean
  /** The key the space's tenant stored, if any: it wins over the install's environment. */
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
    const platformStored = listed.find((item) => item.kind === kind && item.level === "tenant") ?? null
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

/** One CLI as Compose offers it (slice 39): its model here, whether the space recommends it, and why it cannot run. */
export type AgentChoice = { id: CliId; label: string; model: string; recommended: boolean; unavailable: string | null }

const cliLabels: Record<Exclude<CliId, "kiro">, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" }

/**
 * The CLIs a person may choose for an intent in this space, as the sample lists them: each with the model it would
 * run, the space's recommendation marked but not chosen, and the reason a CLI is unavailable (turned off by the
 * tenant, or no key at any level for its provider). Kiro is not runnable here, so it is not listed.
 */
export async function agentChoices(spaceId: string, personId: string): Promise<AgentChoice[]> {
  const space = await (await spaceStore()).get(spaceId)
  // lib/tenant reads this module, so it is loaded here rather than at the top.
  const { tenantSettingsStore } = await import("@/lib/tenant")
  const policy = (await (await tenantSettingsStore()).forSpace(spaceId)).agents
  const keys = await credentialViews(spaceId, personId, ["anthropic", "openai"])
  return (Object.keys(cliLabels) as Exclude<CliId, "kiro">[]).map((id) => {
    const provider = cliProvider[id]
    const key = keys?.find((view) => view.kind === provider)
    const unavailable = !policy.clis.includes(id)
      ? "Turned off in Tenant settings"
      : keys && !key?.uses
        ? `No ${provider === "openai" ? "OpenAI" : "Anthropic"} key for you, this space or the tenant`
        : null
    return {
      id,
      label: cliLabels[id],
      model: space ? modelFor(space.settings, id, policy.defaultModels) : "",
      recommended: space?.settings.cli === id,
      unavailable,
    }
  })
}
