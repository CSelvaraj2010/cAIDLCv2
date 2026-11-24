import { prStrategies } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { saveAgentAction } from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { Credentials } from "@/components/settings/credentials"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { credentialViews, settingsContext, spaceStore } from "@/lib/settings"
import { tenantSettingsStore } from "@/lib/tenant"

export const dynamic = "force-dynamic"

/** The CLIs a stage can run. Kiro is not runnable in this loop. */
const clis = [
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "opencode", label: "OpenCode" },
]

export default async function AgentSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const space = await (await spaceStore()).get(context.space.id)
  const settings = space?.settings
  const policy = (await (await tenantSettingsStore()).forSpace(context.space.id)).agents
  const offered = clis.filter((cli) => policy.clis.some((id) => id === cli.id) || cli.id === settings?.cli)
  const views = await credentialViews(context.space.id, context.person.id, [
    "anthropic",
    "openai",
  ])
  return (
    <SettingsFrame
      tab="agent"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <section className="space-y-3">
        <h2 className="font-semibold">Runtime</h2>
        <p className="text-xs text-muted-foreground">
          A run copies these when it starts; changing them does not change a run
          already going. The CLIs and models on offer are set in Tenant settings.
        </p>
        {settings ? (
          <ActionForm
            action={saveAgentAction.bind(null, context.space.id)}
            className="grid gap-3 sm:grid-cols-2"
          >
            <label className="space-y-1">
              <span className="text-xs font-medium">CLI</span>
              <select
                name="cli"
                defaultValue={settings.cli}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              >
                {offered.map((cli) => (
                  <option key={cli.id} value={cli.id}>
                    {cli.label}
                    {policy.clis.some((id) => id === cli.id) ? "" : " (no longer offered)"}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium">Model</span>
              {policy.models.length > 0 ? (
                <select
                  name="model"
                  defaultValue={settings.model}
                  disabled={!context.canEdit}
                  className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                >
                  {[...new Set([...policy.models, settings.model])].map((model) => (
                    <option key={model} value={model}>
                      {model}
                      {policy.models.includes(model) ? "" : " (no longer offered)"}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  name="model"
                  defaultValue={settings.model}
                  disabled={!context.canEdit}
                  className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                />
              )}
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium">
                Park release (seconds)
              </span>
              <input
                name="parkReleaseSeconds"
                type="number"
                min={0}
                defaultValue={settings.parkReleaseSeconds}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              />
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium">Parallelism</span>
              <input
                name="parallelism"
                type="number"
                min={1}
                max={32}
                defaultValue={settings.parallelism}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-xs font-medium">Pull requests</span>
              <select
                name="prStrategy"
                defaultValue={settings.prStrategy}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              >
                {prStrategies.map((strategy) => (
                  <option key={strategy} value={strategy}>
                    {strategy === "intent-pr"
                      ? "One pull request per intent"
                      : "One pull request per unit"}
                  </option>
                ))}
              </select>
            </label>
            {context.canEdit ? (
              <div className="sm:col-span-2">
                <Button type="submit">Save</Button>
              </div>
            ) : null}
          </ActionForm>
        ) : null}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Model keys</h2>
        <p className="text-xs text-muted-foreground">
          A run uses the key of the member who started it, then the
          space&apos;s, then the platform&apos;s. Keys are encrypted and never
          shown again.
        </p>
        <Credentials
          spaceId={context.space.id}
          path="/settings/agent"
          views={views}
          canEdit={context.canEdit}
        />
      </section>
    </SettingsFrame>
  )
}
