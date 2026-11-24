import { credentialInfo, platformEnv, platformCredential, type CredentialKind, type CredentialListing } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { removePlatformCredentialAction, setPlatformCredentialAction } from "@/app/(shell)/platform/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { loadEnvFile } from "@/lib/db"
import { credentialStore } from "@/lib/settings"

/**
 * Platform-level keys (slice 31). Every space's runs use them after the starting member's own key and the
 * space's key. A stored key wins over the worker's environment. Values are encrypted and never shown again.
 */
export async function PlatformCredentials(props: { kinds: readonly CredentialKind[]; path: string }) {
  const store = await credentialStore()
  if (!store) {
    return (
      <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
        Keys cannot be stored until the platform sets CAIDLC_SECRET_KEY. Runs use the worker&apos;s environment.
      </p>
    )
  }
  const listed = await store.listPlatform()
  loadEnvFile()
  return (
    <ul className="space-y-3">
      {props.kinds.map((kind) => {
        const stored: CredentialListing | undefined = listed.find((item) => item.kind === kind)
        const fromEnv = platformCredential(kind, process.env) !== undefined
        const fields = credentialInfo[kind].fields
        return (
          <li key={kind} className="space-y-2 rounded-md border p-3">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="font-medium">{credentialInfo[kind].label}</span>
              <span className="text-xs text-muted-foreground">for {credentialInfo[kind].usedBy}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 font-medium">Stored</span>
              {stored ? (
                <span>
                  <span className="font-mono">••••{stored.last4}</span>
                  {Object.entries(stored.meta).map(([key, value]) => (
                    <span key={key} className="ml-2 text-muted-foreground">
                      {key}: {value}
                    </span>
                  ))}
                  <span className="ml-2 text-muted-foreground">updated {stored.updatedAt.slice(0, 10)}</span>
                </span>
              ) : (
                <span className="text-muted-foreground">Not set</span>
              )}
              {stored ? (
                <ActionForm action={removePlatformCredentialAction.bind(null, props.path)} className="ml-auto">
                  <input type="hidden" name="kind" value={kind} />
                  <Button type="submit" variant="ghost" size="sm">
                    Remove
                  </Button>
                </ActionForm>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 font-medium">Environment</span>
              <span className={fromEnv ? "" : "text-muted-foreground"}>
                {fromEnv ? "Set" : "Not set"} (<code>{platformEnv[kind]}</code>){stored && fromEnv ? ", unused while a key is stored" : ""}
              </span>
            </div>
            <ActionForm action={setPlatformCredentialAction.bind(null, props.path)} className="flex flex-wrap items-center gap-2">
              <input type="hidden" name="kind" value={kind} />
              {fields.map((field) => (
                <input
                  key={field}
                  name={field}
                  defaultValue={stored?.meta[field] ?? ""}
                  placeholder={field}
                  aria-label={`${credentialInfo[kind].label} ${field}`}
                  className="h-8 w-44 rounded-md border bg-background px-2 text-xs"
                />
              ))}
              <input
                name="value"
                type="password"
                autoComplete="off"
                placeholder={stored ? "Replace key" : "Paste key"}
                aria-label={`${credentialInfo[kind].label}, platform`}
                className="h-8 min-w-48 flex-1 rounded-md border bg-background px-2 font-mono text-xs"
              />
              <Button type="submit" size="sm" variant="outline">
                {stored ? "Replace" : "Save"}
              </Button>
            </ActionForm>
          </li>
        )
      })}
    </ul>
  )
}
