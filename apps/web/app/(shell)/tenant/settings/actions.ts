"use server"

import { revalidatePath } from "next/cache"
import {
  agentPolicySchema,
  cliIds,
  credentialInfo,
  credentialKindSchema,
  modelIdPattern,
  tenantSettingsSchema,
  toolchainImageSchema,
  type CliId,
} from "@caidlc/core"
import { membership } from "@/lib/auth"
import { credentialStore, spaceStore } from "@/lib/settings"
import { NotAllowed, operator, tenantAdmin, tenantSettingsStore, tenantStore } from "@/lib/tenant"

export type TenantState = { error?: string; saved?: string }

function failed(error: unknown, fallback: string): TenantState {
  if (error instanceof NotAllowed) return { error: error.message }
  if (error && typeof error === "object" && "issues" in error && Array.isArray((error as { issues: unknown[] }).issues)) {
    return { error: (error as { issues: { message: string }[] }).issues.map((issue) => issue.message).join("; ") }
  }
  return { error: error instanceof Error ? error.message.split("\n")[0] : fallback }
}

function done(path: string): TenantState {
  revalidatePath(path)
  return { saved: new Date().toISOString() }
}

/** Adds a tenant admin by email: they become one on their next sign-in, or at once if already signed in. */
export async function addTenantAdminAction(tenantId: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    await (await tenantStore()).addAdmin(tenantId, String(form.get("email") ?? ""), person.id)
    return done("/tenant/settings/users")
  } catch (error) {
    return failed(error, "The admin was not added.")
  }
}

/** Removes a tenant admin. The tenant keeps at least one. */
export async function removeTenantAdminAction(tenantId: string, email: string): Promise<TenantState> {
  try {
    await tenantAdmin(tenantId)
    await (await tenantStore()).removeAdmin(tenantId, email)
    return done("/tenant/settings/users")
  } catch (error) {
    return failed(error, "The admin was not removed.")
  }
}

/** Creates a space in the tenant. Its admins are its Owners; members are invited in the space. */
export async function createSpaceAction(tenantId: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    await tenantAdmin(tenantId)
    const name = String(form.get("name") ?? "").trim()
    if (!name) return { error: "Name the space." }
    if (name.length > 80) return { error: "A space name is at most 80 characters." }
    await (await spaceStore()).create({ name, tenantId })
    return done("/tenant/settings/spaces")
  } catch (error) {
    return failed(error, "The space was not created.")
  }
}

/** The CLIs and models the tenant's spaces may choose. A model list left empty allows any model id. */
export async function saveAgentPolicyAction(tenantId: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    const clis = form.getAll("clis").map(String).filter((cli): cli is CliId => (cliIds as readonly string[]).includes(cli))
    const models = String(form.get("models") ?? "")
      .split(/[\s,]+/)
      .map((model) => model.trim())
      .filter(Boolean)
    const bad = models.find((model) => !modelIdPattern.test(model))
    if (bad) return { error: `${bad} is not a model id.` }
    // Default model per CLI (slice 39): it must be an offered model when the tenant limits models.
    const defaultModels: Partial<Record<CliId, string>> = {}
    for (const cli of cliIds) {
      const value = String(form.get(`default:${cli}`) ?? "").trim()
      if (!value) continue
      if (!modelIdPattern.test(value)) return { error: `${value} is not a model id.` }
      if (models.length > 0 && !models.includes(value)) return { error: `The default for ${cli}, ${value}, is not in the offered models.` }
      defaultModels[cli] = value
    }
    const store = await tenantSettingsStore()
    const current = await store.get(tenantId)
    await store.save(tenantId, { ...current, agents: agentPolicySchema.parse({ clis, models: [...new Set(models)], defaultModels }) }, person.id)
    return done("/tenant/settings/agents")
  } catch (error) {
    return failed(error, "The agent policy was not saved.")
  }
}

/** Publishes a toolchain image the tenant's spaces can pick, or replaces the one with the same id. */
export async function saveToolchainImageAction(tenantId: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    const toolchain = toolchainImageSchema.parse({
      id: String(form.get("id") ?? "").trim(),
      name: String(form.get("name") ?? ""),
      image: String(form.get("image") ?? ""),
      description: String(form.get("description") ?? ""),
    })
    const store = await tenantSettingsStore()
    const current = await store.get(tenantId)
    const toolchains = [...current.toolchains.filter((item) => item.id !== toolchain.id), toolchain]
    await store.save(tenantId, tenantSettingsSchema.parse({ ...current, toolchains }), person.id)
    return done("/tenant/settings/environments")
  } catch (error) {
    return failed(error, "The toolchain was not saved.")
  }
}

/** Withdraws a toolchain. Spaces that picked it fall back to the tenant default; runs keep their image. */
export async function removeToolchainImageAction(tenantId: string, id: string): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    const store = await tenantSettingsStore()
    const current = await store.get(tenantId)
    const toolchains = current.toolchains.filter((item) => item.id !== id)
    const defaultToolchain = current.defaultToolchain === id ? "standard" : current.defaultToolchain
    await store.save(tenantId, tenantSettingsSchema.parse({ ...current, toolchains, defaultToolchain }), person.id)
    return done("/tenant/settings/environments")
  } catch (error) {
    return failed(error, "The toolchain was not removed.")
  }
}

/** The toolchain a space of the tenant runs when it has not picked one. */
export async function setDefaultToolchainAction(tenantId: string, id: string): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    const store = await tenantSettingsStore()
    const current = await store.get(tenantId)
    await store.save(tenantId, tenantSettingsSchema.parse({ ...current, defaultToolchain: id }), person.id)
    return done("/tenant/settings/environments")
  } catch (error) {
    return failed(error, "The default toolchain was not changed.")
  }
}

/** Stores a tenant key: the tenant's runs use it after their own personal and space keys. */
export async function setTenantCredentialAction(tenantId: string, path: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    const person = await tenantAdmin(tenantId)
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const store = await credentialStore()
    if (!store) return { error: "Set CAIDLC_SECRET_KEY on the install before storing keys." }
    const meta: Record<string, string> = {}
    for (const field of credentialInfo[kind].fields) {
      const value = String(form.get(field) ?? "").trim()
      if (!value) return { error: `Fill in ${field}.` }
      meta[field] = value.slice(0, 300)
    }
    await store.set({ kind, level: "tenant", ownerId: tenantId, value: String(form.get("value") ?? ""), meta, setBy: person.id })
    return done(path)
  } catch (error) {
    return failed(error, "The key was not saved.")
  }
}

export async function removeTenantCredentialAction(tenantId: string, path: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    await tenantAdmin(tenantId)
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const store = await credentialStore()
    if (!store) return { error: "Credentials are not configured." }
    await store.remove({ kind, level: "tenant", ownerId: tenantId })
    return done(path)
  } catch (error) {
    return failed(error, "The key was not removed.")
  }
}

/** Grants or removes the install-wide operator flag. Operators only; the install keeps at least one. */
export async function setOperatorAction(personId: string, on: boolean): Promise<TenantState> {
  try {
    await operator()
    await (await membership()).setPlatformAdmin(personId, on)
    return done("/platform/tenants")
  } catch (error) {
    return failed(error, "Operator was not changed.")
  }
}

/** Creates a tenant with its first admin and its first space (operators only). */
export async function createTenantAction(_previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    const person = await operator()
    const workosOrgId = String(form.get("workosOrgId") ?? "").trim()
    await (await tenantStore()).create(
      {
        name: String(form.get("name") ?? ""),
        slug: String(form.get("slug") ?? ""),
        firstAdmin: String(form.get("firstAdmin") ?? ""),
        workosOrgId: workosOrgId || null,
      },
      person.id,
    )
    return done("/platform/tenants")
  } catch (error) {
    return failed(error, "The tenant was not created.")
  }
}

/**
 * Deletes a tenant and everything it owns (slice 37), operators only. The operator types the tenant's slug to
 * confirm. The store refuses the default tenant and a tenant whose spaces have runs.
 */
export async function deleteTenantAction(tenantId: string, _previous: TenantState, form: FormData): Promise<TenantState> {
  try {
    await operator()
    const store = await tenantStore()
    const tenant = await store.get(tenantId)
    if (!tenant) return { error: "This tenant does not exist." }
    if (String(form.get("confirm") ?? "").trim() !== tenant.slug) return { error: `Type ${tenant.slug} to confirm.` }
    if (!store.remove) return { error: "Tenants cannot be deleted here." }
    await store.remove(tenantId)
    return done("/platform/tenants")
  } catch (error) {
    return failed(error, "The tenant was not deleted.")
  }
}
