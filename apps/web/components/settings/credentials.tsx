import {
  credentialInfo,
  platformEnv,
  type CredentialListing,
} from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import {
  removeCredentialAction,
  setCredentialAction,
} from "@/app/(shell)/settings/actions"
import type { CredentialView } from "@/lib/settings"
import { ActionForm } from "./action-form"

function Stored({ listing }: { listing: CredentialListing | null }) {
  if (!listing) return <span className="text-muted-foreground">Not set</span>
  return (
    <span>
      <span className="font-mono">••••{listing.last4}</span>
      {Object.entries(listing.meta).map(([key, value]) => (
        <span key={key} className="ml-2 text-muted-foreground">
          {key}: {value}
        </span>
      ))}
      <span className="ml-2 text-muted-foreground">
        updated {listing.updatedAt.slice(0, 10)}
      </span>
    </span>
  )
}

function Level(props: {
  spaceId: string
  path: string
  view: CredentialView
  level: "personal" | "space"
  editable: boolean
}) {
  const listing =
    props.level === "personal" ? props.view.personal : props.view.space
  const fields = credentialInfo[props.view.kind].fields
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="w-20 font-medium">
          {props.level === "personal" ? "Yours" : "Space"}
        </span>
        <Stored listing={listing} />
        {props.view.uses === props.level ? (
          <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">
            used
          </span>
        ) : null}
        {listing && props.editable ? (
          <ActionForm
            action={removeCredentialAction.bind(
              null,
              props.spaceId,
              props.path
            )}
            className="ml-auto"
          >
            <input type="hidden" name="kind" value={props.view.kind} />
            <input type="hidden" name="level" value={props.level} />
            <Button type="submit" variant="ghost" size="sm">
              Remove
            </Button>
          </ActionForm>
        ) : null}
      </div>
      {props.editable ? (
        <ActionForm
          action={setCredentialAction.bind(null, props.spaceId, props.path)}
          className="flex flex-wrap items-center gap-2 pl-22"
        >
          <input type="hidden" name="kind" value={props.view.kind} />
          <input type="hidden" name="level" value={props.level} />
          {fields.map((field) => (
            <input
              key={field}
              name={field}
              defaultValue={listing?.meta[field] ?? ""}
              placeholder={field}
              aria-label={`${credentialInfo[props.view.kind].label} ${field}`}
              className="h-8 w-40 rounded-md border bg-background px-2 text-xs"
            />
          ))}
          <input
            name="value"
            type="password"
            autoComplete="off"
            placeholder={listing ? "Replace key" : "Paste key"}
            aria-label={`${credentialInfo[props.view.kind].label}, ${props.level === "personal" ? "yours" : "space"}`}
            className="h-8 min-w-48 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
          />
          <Button type="submit" size="sm" variant="outline">
            {listing ? "Replace" : "Save"}
          </Button>
        </ActionForm>
      ) : null}
    </div>
  )
}

/**
 * Keys at three levels and the install. A run uses the starting member's own key, then the space's, then the
 * tenant's, then the install's (the worker's environment). Stored keys are encrypted and never shown again: only their last four.
 */
export function Credentials(props: {
  spaceId: string
  path: string
  views: CredentialView[] | null
  canEdit: boolean
}) {
  if (!props.views) {
    return (
      <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
        Keys cannot be stored until the platform sets CAIDLC_SECRET_KEY. Runs
        use the worker&apos;s environment.
      </p>
    )
  }
  return (
    <ul className="space-y-3">
      {props.views.map((view) => (
        <li key={view.kind} className="space-y-2 rounded-md border p-3">
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-medium">
              {credentialInfo[view.kind].label}
            </span>
            <span className="text-xs text-muted-foreground">
              for {credentialInfo[view.kind].usedBy}
            </span>
          </div>
          <Level
            spaceId={props.spaceId}
            path={props.path}
            view={view}
            level="personal"
            editable
          />
          <Level
            spaceId={props.spaceId}
            path={props.path}
            view={view}
            level="space"
            editable={props.canEdit}
          />
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="w-20 font-medium">Tenant</span>
            <span className={cn(view.platform ? "" : "text-muted-foreground")}>
              {view.platformStored ? (
                <>Set by a tenant admin, ••••{view.platformStored.last4}</>
              ) : view.platform ? (
                <>
                  Set by the operator for the install (<code>{platformEnv[view.kind]}</code>)
                </>
              ) : (
                <>
                  Not set (Tenant settings, or <code>{platformEnv[view.kind]}</code>)
                </>
              )}
            </span>
            {view.uses === "platform" ? (
              <span className="rounded bg-brand/15 px-1.5 text-[10px] font-semibold text-brand">
                used
              </span>
            ) : null}
            {view.uses === null ? (
              <span className="text-destructive">No key at any level</span>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  )
}
