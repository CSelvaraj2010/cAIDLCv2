import { Button } from "@workspace/ui/components/button"
import {
  addEnvironmentAction,
  removeEnvironmentAction,
} from "@/app/(shell)/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

/** The space's deployment environments: Operation stages are told about them and name one with `environment: <name>`. */
export default async function EnvironmentSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const environments = await (await spaceStore()).environments(context.space.id)
  return (
    <SettingsFrame
      tab="environment"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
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
