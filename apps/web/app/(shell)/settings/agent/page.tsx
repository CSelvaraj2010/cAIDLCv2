import { builtinModels, type CliId } from "@caidlc/core"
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
          already going. The CLIs and models on offer, and each CLI's default model, are set in Tenant settings. Park release, parallel units and
          pull requests are in General.
        </p>
        {settings ? (
          <ActionForm action={saveAgentAction.bind(null, context.space.id)} className="space-y-4">
            <fieldset className="space-y-1">
              <legend className="text-xs font-medium">Recommended CLI</legend>
              <p className="text-xs text-muted-foreground">
                Compose marks it as recommended; whoever starts an intent still chooses its CLI. Auto-start uses it.
              </p>
              <div className="flex flex-wrap gap-4 pt-1">
                {offered.map((cli) => (
                  <label key={cli.id} className="flex items-center gap-2 text-sm">
                    <input type="radio" name="cli" value={cli.id} defaultChecked={settings.cli === cli.id} disabled={!context.canEdit} />
                    {cli.label}
                    {policy.clis.some((id) => id === cli.id) ? null : <span className="text-xs text-muted-foreground">(no longer offered)</span>}
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="space-y-2">
              <legend className="text-xs font-medium">Model override</legend>
              <p className="text-xs text-muted-foreground">
                Pin a model per CLI for this space. Leave it on the tenant default to follow Tenant settings.
              </p>
              <div className="grid gap-3 sm:grid-cols-3">
                {offered.map((cli) => {
                  const override = settings.models ? (settings.models[cli.id as CliId] ?? "") : cli.id === settings.cli ? settings.model : ""
                  const fallback = policy.defaultModels?.[cli.id as CliId] ?? builtinModels[cli.id as CliId]
                  return (
                    <label key={cli.id} className="space-y-1">
                      <span className="text-xs">{cli.label}</span>
                      {policy.models.length > 0 ? (
                        <select
                          name={`model:${cli.id}`}
                          defaultValue={override}
                          disabled={!context.canEdit}
                          className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                        >
                          <option value="">Tenant default ({fallback})</option>
                          {[...new Set([...policy.models, ...(override ? [override] : [])])].map((model) => (
                            <option key={model} value={model}>
                              {model}
                              {policy.models.includes(model) ? "" : " (no longer offered)"}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          name={`model:${cli.id}`}
                          defaultValue={override}
                          placeholder={`Tenant default (${fallback})`}
                          disabled={!context.canEdit}
                          className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                        />
                      )}
                    </label>
                  )
                })}
              </div>
            </fieldset>
            {context.canEdit ? <Button type="submit">Save</Button> : null}
          </ActionForm>
        ) : null}
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Model keys</h2>
        <p className="text-xs text-muted-foreground">
          A run uses the key of the member who started it, then the
          space&apos;s, then the tenant&apos;s, then the install&apos;s. Keys are
          encrypted and never shown again.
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
