import { Button } from "@workspace/ui/components/button"
import { chooseToolchain, toolchainsOf } from "@caidlc/core"
import {
  addEnvironmentAction,
  removeEnvironmentAction,
  saveToolchainAction,
} from "@/app/(shell)/settings/actions"
import { STANDARD_IMAGE, tenantSettingsStore } from "@/lib/tenant"
import { ActionForm } from "@/components/settings/action-form"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** The space's deployment environments: Operation stages are told about them and name one with `environment: <name>`. */
export default async function EnvironmentSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const store = await spaceStore()
  const environments = await store.environments(context.space.id)
  const platform = await (await tenantSettingsStore()).forSpace(context.space.id)
  const toolchains = toolchainsOf(platform, STANDARD_IMAGE)
  const picked = await store.toolchain(context.space.id)
  const running = chooseToolchain(platform, STANDARD_IMAGE, picked)
  const defaultName = chooseToolchain(platform, STANDARD_IMAGE, null).name
  return (
    <SettingsFrame
      tab="environment"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <section aria-labelledby="toolchain-heading" className="space-y-2 border-b pb-5">
        <h2 id="toolchain-heading" className="font-semibold">
          Toolchain
        </h2>
        <p className="text-xs text-muted-foreground">
          The image every stage of this space runs in. Tenant admins publish toolchains in Tenant settings. Stages now run in{" "}
          <span className="font-medium">{running.name}</span> (<code>{running.image}</code>)
          {picked && picked !== running.id ? `; the picked toolchain ${picked} is no longer published` : ""}. A run keeps the image it started in.
        </p>
        <ActionForm action={saveToolchainAction.bind(null, context.space.id)} className="flex flex-wrap items-center gap-2">
          <select
            name="toolchain"
            defaultValue={picked ?? ""}
            disabled={!context.canEdit}
            aria-label="Toolchain"
            className="h-9 w-full max-w-md rounded-md border bg-background px-2"
          >
            <option value="">Tenant default ({defaultName})</option>
            {toolchains.map((toolchain) => (
              <option key={toolchain.id} value={toolchain.id}>
                {toolchain.name} ({toolchain.image})
              </option>
            ))}
          </select>
          {context.canEdit ? (
            <Button type="submit" variant="outline" size="sm">
              Save toolchain
            </Button>
          ) : null}
        </ActionForm>
      </section>
      <h2 className="font-semibold">Deployment environments</h2>
      <p className="text-xs text-muted-foreground">
        Every stage&apos;s prompt lists these, so deployment stages target a
        real environment by name. A protected environment is named as needing a
        person&apos;s approval before anything deploys to it.
      </p>
      {environments.length === 0 ? (
        <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
          No environments yet.
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {environments.map((environment) => (
            <li
              key={environment.name}
              className="flex flex-wrap items-center gap-2 p-3"
            >
              <span className="font-mono font-medium">{environment.name}</span>
              {environment.protected ? (
                <span className="rounded bg-gate/25 px-1.5 text-[10px] font-semibold">
                  protected
                </span>
              ) : null}
              {environment.url ? (
                <span className="text-xs text-muted-foreground">
                  {environment.url}
                </span>
              ) : null}
              {environment.notes ? (
                <span className="w-full text-xs text-muted-foreground">
                  {environment.notes}
                </span>
              ) : null}
              {context.canEdit ? (
                <ActionForm
                  action={removeEnvironmentAction.bind(null, context.space.id)}
                  className="ml-auto"
                >
                  <input type="hidden" name="name" value={environment.name} />
                  <Button type="submit" variant="ghost" size="sm">
                    Remove
                  </Button>
                </ActionForm>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {context.canEdit ? (
        <ActionForm
          action={addEnvironmentAction.bind(null, context.space.id)}
          className="grid gap-2 rounded-md border p-3 sm:grid-cols-2"
        >
          <input
            name="name"
            placeholder="name, e.g. staging"
            aria-label="Environment name"
            className="h-9 rounded-md border bg-background px-2 font-mono text-xs"
          />
          <input
            name="url"
            placeholder="URL (optional)"
            aria-label="Environment URL"
            className="h-9 rounded-md border bg-background px-2 text-xs"
          />
          <input
            name="notes"
            placeholder="Notes for the agent (optional)"
            aria-label="Notes"
            className="h-9 rounded-md border bg-background px-2 text-xs sm:col-span-2"
          />
          <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" name="protected" /> Protected
          </label>
          <div className="sm:text-right">
            <Button type="submit" size="sm">
              Add environment
            </Button>
          </div>
        </ActionForm>
      ) : null}
    </SettingsFrame>
  )
}
