"use server"

import { revalidatePath } from "next/cache"
import {
  PLATFORM_OWNER,
  agentPolicySchema,
  cliIds,
  credentialInfo,
  credentialKindSchema,
  modelIdPattern,
  platformSettingsSchema,
  toolchainImageSchema,
  type CliId,
} from "@caidlc/core"
import { membership } from "@/lib/auth"
import { NotPlatformAdmin, platformAdmin, platformStore } from "@/lib/platform"
import { credentialStore } from "@/lib/settings"

export type PlatformState = { error?: string; saved?: string }

function failed(error: unknown, fallback: string): PlatformState {
  if (error instanceof NotPlatformAdmin) return { error: error.message }
  if (error && typeof error === "object" && "issues" in error && Array.isArray((error as { issues: unknown[] }).issues)) {
    return { error: (error as { issues: { message: string }[] }).issues.map((issue) => issue.message).join("; ") }
  }
  return { error: error instanceof Error ? error.message.split("\n")[0] : fallback }
}

function done(path: string): PlatformState {
  revalidatePath(path)
  return { saved: new Date().toISOString() }
}

/** Grants or removes platform admin. The platform keeps at least one. */
export async function setPlatformAdminAction(personId: string, on: boolean): Promise<PlatformState> {
  try {
    await platformAdmin()
    await (await membership()).setPlatformAdmin(personId, on)
    return done("/platform/settings/users")
  } catch (error) {
    return failed(error, "Platform admin was not changed.")
  }
}

/** The CLIs and models spaces may choose. A model list left empty allows any model id. */
export async function saveAgentPolicyAction(_previous: PlatformState, form: FormData): Promise<PlatformState> {
  try {
    const person = await platformAdmin()
    const clis = form.getAll("clis").map(String).filter((cli): cli is CliId => (cliIds as readonly string[]).includes(cli))
    const models = String(form.get("models") ?? "")
      .split(/[\s,]+/)
      .map((model) => model.trim())
      .filter(Boolean)
    const bad = models.find((model) => !modelIdPattern.test(model))
    if (bad) return { error: `${bad} is not a model id.` }
    const store = await platformStore()
    const current = await store.get()
    await store.save({ ...current, agents: agentPolicySchema.parse({ clis, models: [...new Set(models)] }) }, person.id)
    return done("/platform/settings/agents")
  } catch (error) {
    return failed(error, "The agent policy was not saved.")
  }
}

/** Publishes a toolchain image spaces can pick, or replaces the one with the same id. */
export async function saveToolchainImageAction(_previous: PlatformState, form: FormData): Promise<PlatformState> {
  try {
    const person = await platformAdmin()
    const toolchain = toolchainImageSchema.parse({
      id: String(form.get("id") ?? "").trim(),
      name: String(form.get("name") ?? ""),
      image: String(form.get("image") ?? ""),
      description: String(form.get("description") ?? ""),
    })
    const store = await platformStore()
    const current = await store.get()
    const toolchains = [...current.toolchains.filter((item) => item.id !== toolchain.id), toolchain]
    await store.save(platformSettingsSchema.parse({ ...current, toolchains }), person.id)
    return done("/platform/settings/environments")
  } catch (error) {
    return failed(error, "The toolchain was not saved.")
  }
}

/** Withdraws a toolchain. Spaces that picked it fall back to the platform default; runs keep their image. */
export async function removeToolchainImageAction(id: string): Promise<PlatformState> {
  try {
    const person = await platformAdmin()
    const store = await platformStore()
    const current = await store.get()
    const toolchains = current.toolchains.filter((item) => item.id !== id)
    const defaultToolchain = current.defaultToolchain === id ? "standard" : current.defaultToolchain
    await store.save(platformSettingsSchema.parse({ ...current, toolchains, defaultToolchain }), person.id)
    return done("/platform/settings/environments")
  } catch (error) {
    return failed(error, "The toolchain was not removed.")
  }
}

/** The toolchain a space runs when it has not picked one. */
export async function setDefaultToolchainAction(id: string): Promise<PlatformState> {
  try {
    const person = await platformAdmin()
    const store = await platformStore()
    const current = await store.get()
    await store.save(platformSettingsSchema.parse({ ...current, defaultToolchain: id }), person.id)
    return done("/platform/settings/environments")
  } catch (error) {
    return failed(error, "The default toolchain was not changed.")
  }
}

/** Stores a platform-level key: every space's runs use it after their own personal and space keys. */
export async function setPlatformCredentialAction(path: string, _previous: PlatformState, form: FormData): Promise<PlatformState> {
  try {
    const person = await platformAdmin()
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const store = await credentialStore()
    if (!store) return { error: "Set CAIDLC_SECRET_KEY on the platform before storing keys." }
    const meta: Record<string, string> = {}
    for (const field of credentialInfo[kind].fields) {
      const value = String(form.get(field) ?? "").trim()
      if (!value) return { error: `Fill in ${field}.` }
      meta[field] = value.slice(0, 300)
    }
    await store.set({ kind, level: "platform", ownerId: PLATFORM_OWNER, value: String(form.get("value") ?? ""), meta, setBy: person.id })
    return done(path)
  } catch (error) {
    return failed(error, "The key was not saved.")
  }
}

export async function removePlatformCredentialAction(path: string, _previous: PlatformState, form: FormData): Promise<PlatformState> {
  try {
    await platformAdmin()
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const store = await credentialStore()
    if (!store) return { error: "Credentials are not configured." }
    await store.remove({ kind, level: "platform", ownerId: PLATFORM_OWNER })
    return done(path)
  } catch (error) {
    return failed(error, "The key was not removed.")
  }
}
