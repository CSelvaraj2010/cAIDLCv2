"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import {
  credentialInfo,
  credentialKindSchema,
  deploymentEnvironmentSchema,
  deploymentEnvironmentsSchema,
  runtimeSettingsSchema,
  boardToggles,
  SYSTEM_WORKFLOW_ID,
  agentPolicyProblem,
  businessRoleSchema,
  roleSchema,
  cliIdSchema,
  cliIds,
  modelFor,
  type CliId,
  toolchainsOf,
  workflowLabel,
  type BoardToggleId,
  type SpaceWorkflow,
} from "@caidlc/core"
import { catalog } from "@/lib/catalog"
import { STANDARD_IMAGE, tenantSettingsStore } from "@/lib/tenant"
import { AccessDenied, authorize, membership } from "@/lib/auth"
import { composeCatalog } from "@/lib/drafts"
import { credentialStore, spaceStore } from "@/lib/settings"
import { bindRepository, bindTracker, deleteSpace, removeRepository, verifyRepository, WorkerUnavailable } from "@/lib/worker"

export type SettingsState = { error?: string; saved?: string }

function failed(error: unknown, fallback: string): SettingsState {
  if (error instanceof AccessDenied)
    return { error: "Your role in this space cannot change that." }
  if (error instanceof WorkerUnavailable) return { error: error.message }
  if (error && typeof error === "object" && "issues" in error) {
    const issues = (error as { issues: { message: string }[] }).issues
    return { error: issues.map((issue) => issue.message).join("; ") }
  }
  return {
    error: error instanceof Error ? error.message.split("\n")[0] : fallback,
  }
}

function saved(path: string): SettingsState {
  revalidatePath(path)
  return { saved: new Date().toISOString() }
}

export async function saveGeneralAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    await (
      await spaceStore()
    ).saveProfile(spaceId, {
      name: String(form.get("name") ?? ""),
      description: String(form.get("description") ?? ""),
    })
    revalidatePath("/", "layout")
    return saved("/settings/general")
  } catch (error) {
    return failed(error, "The space was not saved.")
  }
}

/** Park release (0 to 900 s), max parallel units, and pull requests: General's run settings (slice 35). */
export async function saveRunSettingsAction(spaceId: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const current = await store.get(spaceId)
    if (!current) return { error: "This space does not exist." }
    const parkReleaseSeconds = Number(form.get("parkReleaseSeconds"))
    if (!Number.isInteger(parkReleaseSeconds) || parkReleaseSeconds < 0 || parkReleaseSeconds > 900) {
      return { error: "Park release is a whole number of seconds from 0 to 900." }
    }
    const parallelism = Number(form.get("parallelism"))
    if (!Number.isInteger(parallelism) || parallelism < 1 || parallelism > 32) {
      return { error: "Max parallel units is a whole number from 1 to 32." }
    }
    const settings = runtimeSettingsSchema.parse({
      ...current.settings,
      parkReleaseSeconds,
      parallelism,
      prStrategy: String(form.get("prStrategy") ?? current.settings.prStrategy),
    })
    await store.saveSettings(spaceId, settings)
    return saved("/settings/general")
  } catch (error) {
    return failed(error, "The run settings were not saved.")
  }
}

/** Verify (slice 35): the current binding, checked again with the space's token. */
export async function verifyRepositoryAction(spaceId: string, name: string, _previous: SettingsState, _form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    await verifyRepository(spaceId, name)
    return saved("/settings/source-control")
  } catch (error) {
    return failed(error, "The repository could not be verified.")
  }
}

/** Removes one of the space's repositories (slice 42). Intents already started keep their branches there. */
export async function removeRepositoryAction(spaceId: string, name: string, _previous: SettingsState, _form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    await removeRepository(spaceId, name)
    return saved("/settings/source-control")
  } catch (error) {
    return failed(error, "The repository was not removed.")
  }
}

export async function saveAgentAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const current = await store.get(spaceId)
    if (!current) return { error: "This space does not exist." }
    // Model override per CLI (slice 39): an empty field follows the tenant default.
    const policy = (await (await tenantSettingsStore()).forSpace(spaceId)).agents
    const models: Partial<Record<CliId, string>> = {}
    for (const cli of cliIds) {
      const value = String(form.get(`model:${cli}`) ?? "").trim()
      if (!value) continue
      const problem = agentPolicyProblem(policy, { cli, model: value })
      if (problem) return { error: problem }
      models[cli] = value
    }
    const cli = cliIdSchema.parse(String(form.get("cli") ?? current.settings.cli))
    const settings = runtimeSettingsSchema.parse({
      ...current.settings,
      cli,
      models,
      // The recommended CLI's model, kept on the space for runs that do not choose a CLI.
      model: modelFor({ cli, model: current.settings.model, models }, cli, policy.defaultModels),
      parkReleaseSeconds: Number(
        form.get("parkReleaseSeconds") ?? current.settings.parkReleaseSeconds
      ),
      parallelism: Number(
        form.get("parallelism") ?? current.settings.parallelism
      ),
      prStrategy: String(form.get("prStrategy") ?? current.settings.prStrategy),
    })
    // The space's tenant decides which CLIs and models it may choose (slice 31, ADR 0010).
    const problem = agentPolicyProblem(policy, settings)
    if (problem) return { error: problem }
    await store.saveSettings(spaceId, settings)
    return saved("/settings/agent")
  } catch (error) {
    return failed(error, "The agent settings were not saved.")
  }
}

/** Personal keys are the viewer's own; space keys need edit-settings. Values never come back. */
export async function setCredentialAction(
  spaceId: string,
  path: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const level =
      String(form.get("level") ?? "") === "space" ? "space" : "personal"
    const { person } = await authorize(
      spaceId,
      level === "space" ? "edit-settings" : "read"
    )
    const store = await credentialStore()
    if (!store)
      return {
        error: "Set CAIDLC_SECRET_KEY on the platform before storing keys.",
      }
    const meta: Record<string, string> = {}
    for (const field of credentialInfo[kind].fields) {
      const value = String(form.get(field) ?? "").trim()
      if (!value) return { error: `Fill in ${field}.` }
      meta[field] = value.slice(0, 300)
    }
    await store.set({
      kind,
      level,
      ownerId: level === "space" ? spaceId : person.id,
      value: String(form.get("value") ?? ""),
      meta,
      setBy: person.id,
    })
    return saved(path)
  } catch (error) {
    return failed(error, "The key was not saved.")
  }
}

export async function removeCredentialAction(
  spaceId: string,
  path: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    const kind = credentialKindSchema.parse(String(form.get("kind") ?? ""))
    const level =
      String(form.get("level") ?? "") === "space" ? "space" : "personal"
    const { person } = await authorize(
      spaceId,
      level === "space" ? "edit-settings" : "read"
    )
    const store = await credentialStore()
    if (!store) return { error: "Credentials are not configured." }
    await store.remove({
      kind,
      level,
      ownerId: level === "space" ? spaceId : person.id,
    })
    return saved(path)
  } catch (error) {
    return failed(error, "The key was not removed.")
  }
}

export async function addEnvironmentAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const added = deploymentEnvironmentSchema.parse({
      name: String(form.get("name") ?? ""),
      url: String(form.get("url") ?? ""),
      notes: String(form.get("notes") ?? ""),
      protected: form.get("protected") === "on",
    })
    const list = deploymentEnvironmentsSchema.parse([
      ...(await store.environments(spaceId)),
      added,
    ])
    await store.saveEnvironments(spaceId, list)
    return saved("/settings/environment")
  } catch (error) {
    return failed(error, "The environment was not added.")
  }
}

export async function removeEnvironmentAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const name = String(form.get("name") ?? "")
    await store.saveEnvironments(
      spaceId,
      (await store.environments(spaceId)).filter((item) => item.name !== name)
    )
    return saved("/settings/environment")
  } catch (error) {
    return failed(error, "The environment was not removed.")
  }
}

/** The worker checks the remote holds the base branch before it binds. */
export async function bindRepositoryAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    await bindRepository({
      spaceId,
      url: String(form.get("url") ?? "").trim(),
      baseBranch: String(form.get("baseBranch") ?? "").trim() || "main",
      name: String(form.get("name") ?? "").trim(),
      host: String(form.get("host") ?? "local"),
    })
    return saved("/settings/source-control")
  } catch (error) {
    return failed(error, "The repository was not bound.")
  }
}

/**
 * Chooses the workflow version the space's new intents walk (slice 30): the SYSTEM baseline, its tenant's latest
 * saved version, or one version (SYSTEM's or its tenant's, ADR 0010). Owners only. Open runs keep theirs.
 */
export async function saveWorkflowChoiceAction(spaceId: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const mode = String(form.get("mode") ?? "baseline")
    let choice: SpaceWorkflow
    const tenantId = await (await spaceStore()).tenantOf(spaceId)
    if (!tenantId) return { error: "This space does not exist." }
    if (mode === "latest") {
      // Slice 48: the latest version of one of the tenant's workflows.
      const workflowId = String(form.get("workflowId") ?? SYSTEM_WORKFLOW_ID)
      if (!(await catalog().editBase(tenantId, workflowId))) return { error: `There is no workflow ${workflowId} to follow.` }
      choice = workflowId === SYSTEM_WORKFLOW_ID ? { mode: "latest" } : { mode: "latest", workflowId }
    } else if (mode === "pinned") {
      const match = /^(SYSTEM|saved):([a-z0-9]+(?:-[a-z0-9]+)*):([1-9]\d*)$/.exec(String(form.get("version") ?? ""))
      if (!match) return { error: "Choose the version to pin." }
      const pin = { owner: match[1] === "SYSTEM" ? "SYSTEM" : tenantId, workflowId: match[2] as string, version: Number(match[3]) }
      if (!(await catalog().getWorkflow(pin))) return { error: `${workflowLabel(pin)} is not in the catalog.` }
      choice = { mode: "pinned", pin }
    } else choice = { mode: "baseline" }
    await (await spaceStore()).setWorkflow(spaceId, choice)
    revalidatePath("/intents/new")
    return saved("/settings/general")
  } catch (error) {
    return failed(error, "The workflow choice was not saved.")
  }
}

/** Picks the published toolchain image the space's stages run in (slice 31). Empty is the tenant's default. */
export async function saveToolchainAction(spaceId: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const picked = String(form.get("toolchain") ?? "").trim()
    if (picked) {
      const settings = await (await tenantSettingsStore()).forSpace(spaceId)
      if (!toolchainsOf(settings, STANDARD_IMAGE).some((toolchain) => toolchain.id === picked)) {
        return { error: `The tenant does not publish a toolchain ${picked}.` }
      }
    }
    await (await spaceStore()).setToolchain(spaceId, picked || null)
    return saved("/settings/environment")
  } catch (error) {
    return failed(error, "The toolchain was not saved.")
  }
}

function personName(person: { name: string | null; email: string }): string {
  return person.name ?? person.email.split("@")[0] ?? "member"
}

/**
 * Turns one Work board toggle on or off (ADR 0007). Owners only. The toggle records who set it,
 * and runs that open afterwards copy it; runs already open keep what they copied.
 */
export async function setBoardToggleAction(
  spaceId: string,
  toggle: BoardToggleId,
  on: boolean
): Promise<SettingsState> {
  try {
    if (!(boardToggles as readonly string[]).includes(toggle)) return { error: "Unknown toggle." }
    const { person } = await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const current = await store.get(spaceId)
    if (!current) return { error: "This space does not exist." }
    const automation = current.settings.automation
    if (toggle === "autoStart" && on && !automation.defaultScopeId) {
      return { error: "Pick a default scope in Space settings > General before turning on Auto-start." }
    }
    await store.saveSettings(spaceId, {
      ...current.settings,
      automation: { ...automation, [toggle]: { on, setBy: { id: person.id, name: personName(person) } } },
    })
    revalidatePath("/work")
    return saved("/settings/general")
  } catch (error) {
    return failed(error, "The toggle did not change.")
  }
}

/** The scope an auto-started intent runs. Clearing it turns Auto-start off, since it cannot run without one. */
export async function saveDefaultScopeAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    const { person } = await authorize(spaceId, "edit-settings")
    const store = await spaceStore()
    const current = await store.get(spaceId)
    if (!current) return { error: "This space does not exist." }
    const scopeId = String(form.get("defaultScopeId") ?? "").trim()
    if (scopeId && !(await composeCatalog(spaceId)).scopes.some((scope) => scope.id === scopeId)) {
      return { error: `Scope ${scopeId} is not in the catalog.` }
    }
    const automation = current.settings.automation
    await store.saveSettings(spaceId, {
      ...current.settings,
      automation: {
        ...automation,
        defaultScopeId: scopeId || null,
        ...(scopeId || !automation.autoStart.on
          ? {}
          : { autoStart: { on: false, setBy: { id: person.id, name: personName(person) } } }),
      },
    })
    revalidatePath("/work")
    return saved("/settings/general")
  } catch (error) {
    return failed(error, "The default scope was not saved.")
  }
}

/** Binds the space's Intake to the ticked Linear teams (slice 27) or one Jira project (27b). None unbinds it. */
export async function bindTrackerAction(
  spaceId: string,
  _previous: SettingsState,
  form: FormData
): Promise<SettingsState> {
  try {
    await authorize(spaceId, "edit-settings")
    const kind = String(form.get("kind") ?? "linear") === "jira" ? "jira" : "linear"
    await bindTracker(spaceId, form.getAll("teams").map(String).filter(Boolean).slice(0, 20), kind)
    revalidatePath("/intake")
    return saved("/settings/trackers")
  } catch (error) {
    return failed(error, "The teams were not saved.")
  }
}

/**
 * Delete space (slice 38, as the sample): an Owner deletes the space and everything in it, after typing its name.
 * The worker refuses the default space and a space with a run in progress, and cancels waiting runs first.
 */
export async function deleteSpaceAction(spaceId: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  let deleted = false
  try {
    await authorize(spaceId, "delete-space")
    const space = await (await spaceStore()).get(spaceId)
    if (!space) return { error: "This space does not exist." }
    if (String(form.get("confirm") ?? "").trim() !== space.name) return { error: `Type ${space.name} to confirm.` }
    await deleteSpace(spaceId)
    deleted = true
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Only an Owner of this space can delete it." }
    return failed(error, "The space was not deleted.")
  }
  if (deleted) {
    revalidatePath("/", "layout")
    redirect("/")
  }
  return {}
}

/** Members (slice 40, as the sample): an Owner changes a member's access. The last active Owner stays. */
export async function setMemberRoleAction(spaceId: string, email: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "invite")
    const role = roleSchema.parse(String(form.get("role") ?? ""))
    const store = await membership()
    if (!store.setRole) return { error: "Roles cannot be changed here." }
    await store.setRole(spaceId, email, role)
    return saved("/settings/members")
  } catch (error) {
    return failed(error, "The role was not changed.")
  }
}

/** An Owner removes a member, which clears their business roles. The last active Owner stays. */
export async function removeMemberAction(spaceId: string, email: string, _previous: SettingsState, _form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "invite")
    await (await membership()).remove(spaceId, email)
    return saved("/settings/members")
  } catch (error) {
    return failed(error, "The member was not removed.")
  }
}

/** An Owner sets a member's business roles (slice 40). They describe responsibilities and grant nothing. */
export async function setBusinessRolesAction(spaceId: string, email: string, _previous: SettingsState, form: FormData): Promise<SettingsState> {
  try {
    await authorize(spaceId, "invite")
    const roles = form.getAll("businessRoles").map((value) => businessRoleSchema.parse(String(value)))
    const store = await membership()
    if (!store.setBusinessRoles) return { error: "Business roles cannot be set here." }
    await store.setBusinessRoles(spaceId, email, roles)
    return saved("/settings/members")
  } catch (error) {
    return failed(error, "The business roles were not saved.")
  }
}
