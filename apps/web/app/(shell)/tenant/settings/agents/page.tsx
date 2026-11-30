import { agentPolicyProblem, builtinModels, type CliId } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { saveAgentPolicyAction } from "@/app/(shell)/tenant/settings/actions"
import { TenantCredentials } from "@/components/tenant/tenant-credentials"
import { TenantFrame } from "@/components/tenant/tenant-frame"
import { ActionForm } from "@/components/settings/action-form"
import { requireTenantAdmin, tenantSettingsStore } from "@/lib/tenant"
import { spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** The CLIs a stage can run. Kiro stays out (docs/features.md). */
const clis = [
  { id: "claude", label: "Claude Code", note: "Anthropic key" },
  { id: "codex", label: "Codex", note: "OpenAI key" },
  { id: "opencode", label: "OpenCode", note: "Anthropic key" },
] as const

/** Which CLIs and models spaces may choose, the tenant's model keys, and what each space runs now. */
export default async function TenantAgentsPage() {
  const { tenant } = await requireTenantAdmin()
  const settings = await (await tenantSettingsStore()).get(tenant.id)
  const spaces = await (await spaceStore()).overview(tenant.id)
  return (
    <TenantFrame tab="agents" tenantName={tenant.name}>
      <section className="space-y-3">
        <h2 className="font-semibold">Offered to spaces</h2>
        <p className="text-xs text-muted-foreground">
          Space settings &gt; Agent offers only these. A start is refused while a space&apos;s CLI or model is not offered, so change
          the spaces listed below when you withdraw one.
        </p>
        <ActionForm action={saveAgentPolicyAction.bind(null, tenant.id)} className="space-y-3">
          <fieldset className="flex flex-wrap gap-4">
            <legend className="mb-1 text-xs font-medium">CLIs</legend>
            {clis.map((cli) => (
              <label key={cli.id} className="flex items-center gap-2">
                <input type="checkbox" name="clis" value={cli.id} defaultChecked={settings.agents.clis.some((id) => id === cli.id)} className="size-4" />
                {cli.label} <span className="text-xs text-muted-foreground">({cli.note})</span>
              </label>
            ))}
          </fieldset>
          <label className="block space-y-1">
            <span className="text-xs font-medium">Models</span>
            <textarea
              name="models"
              defaultValue={settings.agents.models.join("\n")}
              rows={4}
              placeholder="One model id per line. Empty allows any model."
              className="w-full max-w-lg rounded-md border bg-background p-2 font-mono text-xs"
            />
          </label>
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">Default models</legend>
            <p className="text-xs text-muted-foreground">
              The model each CLI runs in this tenant's spaces unless a space overrides it (Space settings &gt; Agent). Empty uses the
              built-in default.
            </p>
            <div className="grid max-w-2xl gap-3 sm:grid-cols-3">
              {clis.map((cli) => (
                <label key={cli.id} className="space-y-1">
                  <span className="text-xs">{cli.label}</span>
                  <input
                    name={`default:${cli.id}`}
                    defaultValue={settings.agents.defaultModels?.[cli.id as CliId] ?? ""}
                    placeholder={`Built-in (${builtinModels[cli.id as CliId]})`}
                    className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                  />
                </label>
              ))}
            </div>
          </fieldset>
          <Button type="submit">Save</Button>
        </ActionForm>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Spaces</h2>
        <table className="w-full text-left text-sm">
          <thead className="border-b text-xs text-muted-foreground">
            <tr>
              <th className="py-2 font-medium">Space</th>
              <th className="py-2 font-medium">CLI</th>
              <th className="py-2 font-medium">Model</th>
              <th className="py-2 font-medium" />
            </tr>
          </thead>
          <tbody className="divide-y">
            {spaces.map((space) => {
              const problem = agentPolicyProblem(settings.agents, { cli: space.cli as never, model: space.model })
              return (
                <tr key={space.id}>
                  <td className="py-2 font-medium">{space.name}</td>
                  <td className="py-2">{space.cli}</td>
                  <td className="py-2 font-mono text-xs">{space.model}</td>
                  <td className="py-2 text-xs text-destructive">{problem ? "Not offered: its starts are refused" : ""}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </section>
      <section className="space-y-3">
        <h2 className="font-semibold">Tenant model keys</h2>
        <p className="text-xs text-muted-foreground">
          A run uses the starting member&apos;s key, then the space&apos;s, then these.
        </p>
        <TenantCredentials tenantId={tenant.id} kinds={["anthropic", "openai"]} path="/tenant/settings/agents" />
      </section>
    </TenantFrame>
  )
}
