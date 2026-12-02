import { roleAllows, workflowLabel } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { deleteSpaceAction, saveDefaultScopeAction, saveGeneralAction, saveRunSettingsAction, saveWorkflowChoiceAction } from "@/app/(shell)/settings/actions"
import { WorkflowChoice } from "@/components/settings/workflow-choice"
import { catalog } from "@/lib/catalog"
import { BoardToggles } from "@/components/work/board-toggles"
import { composeCatalog } from "@/lib/drafts"
import { ActionForm } from "@/components/settings/action-form"
import { NotMember, SettingsFrame } from "@/components/settings/settings-frame"
import { settingsContext, spaceStore } from "@/lib/settings"

export const dynamic = "force-dynamic"

export default async function GeneralSettingsPage() {
  const context = await settingsContext()
  if (!context) return <NotMember />
  const store = await spaceStore()
  const profile = await store.profile(context.space.id)
  const current = await store.get(context.space.id)
  const automation = current?.settings.automation
  const runSettings = current?.settings
  const { scopes, workflow } = await composeCatalog(context.space.id)
  // The tenant's own saved versions, then SYSTEM's: never another tenant's (ADR 0010).
  const tenantId = await store.tenantOf(context.space.id)
  // Slice 48: every workflow the tenant has, and each one's versions.
  const heads = tenantId ? ((await catalog().listWorkflowHeads?.(tenantId)) ?? []) : []
  const workflowIds = [...new Set(["aidlc-v2", ...heads.map((head) => head.workflowId)])]
  const versions = []
  for (const workflowId of workflowIds) {
    const listed = [
      ...(tenantId ? await catalog().listWorkflows(tenantId, workflowId) : []),
      ...(workflowId === "aidlc-v2" ? await catalog().listWorkflows("SYSTEM", workflowId) : []),
    ]
    for (const version of listed) {
      versions.push({
        value: `${version.owner === "SYSTEM" ? "SYSTEM" : "saved"}:${workflowId}:${version.version}`,
        label: `${workflowLabel({ ...version, workflowId })}${version.latest ? " (latest)" : ""}${"note" in version && version.note ? `: ${version.note}` : ""}`,
      })
    }
  }
  const choice = await store.workflow(context.space.id)
  // The default space stays: the worker's own commands use it (slice 38).
  const isDefault = (await store.ensureDefault()).id === context.space.id
  return (
    <SettingsFrame
      tab="general"
      spaceName={context.space.name}
      canEdit={context.canEdit}
    >
      <ActionForm
        action={saveGeneralAction.bind(null, context.space.id)}
        className="space-y-3"
      >
        <label className="block space-y-1">
          <span className="text-xs font-medium">Name</span>
          <input
            name="name"
            defaultValue={profile?.name ?? ""}
            maxLength={80}
            disabled={!context.canEdit}
            className="h-9 w-full rounded-md border bg-background px-2"
          />
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium">Description</span>
          <textarea
            name="description"
            defaultValue={profile?.description ?? ""}
            maxLength={1000}
            rows={3}
            disabled={!context.canEdit}
            placeholder="What this space's intents work on"
            className="w-full rounded-md border bg-background p-2"
          />
        </label>
        <p className="text-xs text-muted-foreground">
          Space id <code>{context.space.id}</code>. Your role here:{" "}
          {context.role}.
        </p>
        {context.canEdit ? <Button type="submit">Save</Button> : null}
      </ActionForm>
      {runSettings ? (
        <section aria-labelledby="runs-heading" className="mt-8 space-y-3 border-t pt-6">
          <div className="space-y-1">
            <h2 id="runs-heading" className="text-sm font-semibold">
              Runs
            </h2>
            <p className="text-xs text-muted-foreground">
              A run copies these when it starts, so changing them leaves open runs as they are.
            </p>
          </div>
          <ActionForm action={saveRunSettingsAction.bind(null, context.space.id)} className="grid max-w-2xl gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="text-xs font-medium">Park release (seconds, 0 to 900)</span>
              <input
                name="parkReleaseSeconds"
                type="number"
                min={0}
                max={900}
                defaultValue={Math.min(runSettings.parkReleaseSeconds, 900)}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              />
              <span className="block text-xs text-muted-foreground">How long a run waiting on a person keeps its place before it parks.</span>
            </label>
            <label className="space-y-1">
              <span className="text-xs font-medium">Max parallel units (1 to 32)</span>
              <input
                name="parallelism"
                type="number"
                min={1}
                max={32}
                defaultValue={runSettings.parallelism}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              />
              <span className="block text-xs text-muted-foreground">Construction lanes that run at once, after the walking skeleton.</span>
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="text-xs font-medium">Pull requests</span>
              <select
                name="prStrategy"
                defaultValue={runSettings.prStrategy}
                disabled={!context.canEdit}
                className="h-9 w-full rounded-md border bg-background px-2"
              >
                <option value="intent-pr">One pull request per intent</option>
                <option value="pr-per-unit">One pull request per unit</option>
              </select>
            </label>
            {context.canEdit ? (
              <div className="sm:col-span-2">
                <Button type="submit" variant="outline" size="sm">
                  Save run settings
                </Button>
              </div>
            ) : null}
          </ActionForm>
        </section>
      ) : null}
      <section aria-labelledby="workflow-heading" className="mt-8 space-y-3 border-t pt-6">
        <div className="space-y-1">
          <h2 id="workflow-heading" className="text-sm font-semibold">
            Workflow
          </h2>
          <p className="text-xs text-muted-foreground">
            The workflow version new intents in this space run. Tenant admins edit versions in the Composer. A run keeps
            the version it started on, so changing this leaves open runs as they are.
            {workflow ? ` New intents run on ${workflow.label}.` : " The chosen version is not in the catalog."}
          </p>
        </div>
        <ActionForm action={saveWorkflowChoiceAction.bind(null, context.space.id)} className="space-y-2">
          <WorkflowChoice
            key={choice.mode === "pinned" ? `pinned:${choice.pin.owner}:${choice.pin.workflowId}:${choice.pin.version}` : `${choice.mode}:${choice.mode === "latest" ? (choice.workflowId ?? "") : ""}`}
            mode={choice.mode}
            pinned={choice.mode === "pinned" ? `${choice.pin.owner === "SYSTEM" ? "SYSTEM" : "saved"}:${choice.pin.workflowId}:${choice.pin.version}` : null}
            workflowId={choice.mode === "latest" ? (choice.workflowId ?? "aidlc-v2") : "aidlc-v2"}
            workflows={workflowIds}
            versions={versions}
            canEdit={context.canEdit}
          />
          {context.canEdit ? (
            <Button type="submit" variant="outline" size="sm">
              Save workflow
            </Button>
          ) : null}
        </ActionForm>
      </section>
      {automation ? (
        <section aria-labelledby="automation-heading" className="mt-8 space-y-4 border-t pt-6">
          <div className="space-y-1">
            <h2 id="automation-heading" className="text-sm font-semibold">
              Work board automation
            </h2>
            <p className="text-xs text-muted-foreground">
              Both are off by default and also sit on the Work board. A run copies them when it starts, so changing them
              leaves runs already open as they were.
            </p>
          </div>
          <ActionForm action={saveDefaultScopeAction.bind(null, context.space.id)} className="space-y-2">
            <label className="block space-y-1">
              <span className="block text-xs font-medium">Default scope</span>
              <select
                key={automation.defaultScopeId ?? "none"}
                name="defaultScopeId"
                defaultValue={automation.defaultScopeId ?? ""}
                disabled={!context.canEdit}
                className="h-9 w-full max-w-sm rounded-md border bg-background px-2"
              >
                <option value="">None (Auto-start stays off)</option>
                {scopes.map((scope) => (
                  <option key={scope.id} value={scope.id}>
                    {scope.id} ({scope.depth})
                  </option>
                ))}
              </select>
            </label>
            <p className="text-xs text-muted-foreground">
              The scope an auto-started intent runs, with the space&apos;s CLI and the scope&apos;s own depth and test strategy.
            </p>
            {context.canEdit ? (
              <Button type="submit" variant="outline" size="sm">
                Save default scope
              </Button>
            ) : null}
          </ActionForm>
          <BoardToggles
            spaceId={context.space.id}
            canEdit={context.canEdit}
            autoStart={automation.autoStart}
            autoApprovePlans={automation.autoApprovePlans}
            layout="stacked"
          />
        </section>
      ) : null}
      {roleAllows(context.role, "delete-space") && !isDefault ? (
        <section aria-labelledby="delete-space-heading" className="mt-8 space-y-3 rounded-md border border-destructive/40 p-4">
          <div className="space-y-1">
            <h2 id="delete-space-heading" className="text-sm font-semibold text-destructive">
              Delete space
            </h2>
            <p className="text-xs text-muted-foreground">
              Deletes {context.space.name} and everything in it: every intent and run with its artifacts, graph and discussions, its
              drafts, members, repository and tracker bindings, keys, memory and knowledge. Branches already pushed stay in the
              repository. A space with a run in progress cannot be deleted; waiting runs are cancelled. This cannot be undone.
            </p>
          </div>
          <ActionForm action={deleteSpaceAction.bind(null, context.space.id)} className="flex flex-wrap items-center gap-2">
            <input
              name="confirm"
              required
              placeholder={`type ${context.space.name}`}
              aria-label={`Type ${context.space.name} to delete this space`}
              className="h-9 w-56 rounded-md border bg-background px-2 text-sm"
            />
            <Button type="submit" variant="destructive" size="sm">
              Delete space
            </Button>
          </ActionForm>
        </section>
      ) : null}
    </SettingsFrame>
  )
}
