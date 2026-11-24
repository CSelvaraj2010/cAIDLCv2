import { credentialInfo, platformEnv, platformCredential, type CredentialKind, type CredentialListing } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { removeTenantCredentialAction, setTenantCredentialAction } from "@/app/(shell)/tenant/settings/actions"
import { ActionForm } from "@/components/settings/action-form"
import { loadEnvFile } from "@/lib/db"
import { credentialStore } from "@/lib/settings"

/**
 * Tenant keys (slice 31, ADR 0010). The tenant's runs use them after the starting member's own key and the
 * space's key; the install's environment comes last. Values are encrypted and never shown again.
 */
export async function TenantCredentials(props: { tenantId: string; kinds: readonly CredentialKind[]; path: string }) {
  const store = await credentialStore()
  if (!store) {
    return (
      <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
        Keys cannot be stored until the install sets CAIDLC_SECRET_KEY. Runs use the install&apos;s environment.
      </p>
    )
  }
  const listed = await store.listTenant(props.tenantId)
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
                <ActionForm action={removeTenantCredentialAction.bind(null, props.tenantId, props.path)} className="ml-auto">
                  <input type="hidden" name="kind" value={kind} />
                  <Button type="submit" variant="ghost" size="sm">
                    Remove
                  </Button>
                </ActionForm>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="w-24 font-medium">Install</span>
              <span className={fromEnv ? "" : "text-muted-foreground"}>
                {fromEnv ? "Set by the operator" : "Not set"} (<code>{platformEnv[kind]}</code>){stored && fromEnv ? ", unused while a tenant key is stored" : ""}
              </span>
            </div>
            <ActionForm action={setTenantCredentialAction.bind(null, props.tenantId, props.path)} className="flex flex-wrap items-center gap-2">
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
                aria-label={`${credentialInfo[kind].label}, tenant`}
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
