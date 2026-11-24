# Tenants

Status: accepted, 2026-11-24. It narrows `docs/adr/0009-platform-settings.md` and `docs/adr/0004-editable-composer-and-forks.md`: what they made install-wide ("platform") now belongs to a tenant.

cAIDLCv2 is heading to hosting several customers on one install (`docs/parity-verification-prd.md`: tenant export and deletion, two-customer isolation). Slices 28 to 31 built workflow versions, forks, platform admins, agent policy, toolchains, and platform keys as install-wide. In a multi-tenant install each of these belongs to a customer.

## Decision

- A tenant is a customer organization. It owns its spaces, its tenant admins, its settings (agent policy and toolchains), its keys, and, from slice 31c, its forks and saved workflow versions. A tenant may name the WorkOS organization its people sign in through. A person can belong to several tenants.
- Spaces. Every space belongs to one tenant. Space names are unique within a tenant. A tenant admin creates spaces, and the creator becomes the space's Owner.
- Tenant admins are listed by email, so one can be added before first sign-in. A tenant keeps at least one. A tenant admin has every space role in that tenant's spaces, edits its tenant settings, and (from slice 31c) edits its workflows in the Composer.
- Operator. The install-wide flag (`people.platform_admin`, shown as Operator) creates tenants with their first admin, imports the SYSTEM baseline, and acts as a tenant admin in every tenant. The worker's environment keys are the operator's: the last fallback for every tenant. `CAIDLC_BOOTSTRAP_ADMIN_EMAIL` becomes an operator and the default tenant's admin.
- Keys resolve in this order: the starting member's key, then the space's, then the tenant's, then the install's environment. The `platform` credential level becomes `tenant`, owned by the tenant id.
- Settings. The agent policy and toolchains are per tenant. A start checks the policy of the space's tenant and takes the toolchain from that tenant's list.
- The shell. The current tenant is the current space's tenant. The space switcher groups spaces by tenant. The sidebar's Platform group becomes Tenant (Tenant settings, for tenant admins), and Operator (Tenants, Workflows until slice 31c) appears for operators. Tenant settings has the Admin tabs plus Spaces.
- Isolation. Every tenant-scoped read names its tenant. A tenant admin never sees another tenant's spaces, people, keys, or settings.
- Migration. One `default` tenant takes every existing space, the stored platform settings, and the platform-level keys. Every existing platform admin becomes an operator and a tenant admin of `default`.

## Slices

- 31b: tenants, spaces per tenant, tenant admins, tenant settings and keys, the Operator's Tenants page, and the shell.
- 31c: the catalog per tenant. SYSTEM stays install-wide. Forks and saved versions are owned by a tenant instead of `default`. A space's workflow choice resolves within its tenant. Composer editing moves from operators to tenant admins.

## Considered options

- An install per tenant, with no tenant id in the data. Rejected by the user: one install hosts several customer organizations.
- WorkOS organizations as the tenant record. Rejected, for the reason ADR 0002 keeps the member row: the tenant row stays ours and may name its WorkOS organization.

## Slice 31c addendum: the catalog per tenant

- A catalog owner is `SYSTEM` or a tenant's id. `SYSTEM` is the imported baseline: install-wide and never edited. A tenant's forks and saved versions are owned by its id. They shadow `SYSTEM` for that tenant's spaces only.
- The catalog writes (fork, edit, revert, save) take the tenant. A tenant's edit base is its own latest saved version, else the latest `SYSTEM` version. A save from another tenant's version is refused as stale.
- Runs. A start may pin `SYSTEM`'s versions or its space's tenant's. Another tenant's version answers 404, "not in the catalog", so its existence is not revealed. A space's workflow choice resolves within its tenant, and Space settings lists only that tenant's versions and `SYSTEM`'s.
- The Composer moved to `/tenant/workflows`, for the current tenant's admins (and operators). Its writes take the tenant from the server's current space, never from the browser. URLs say `fork` and `saved:n` instead of tenant ids. `/platform/workflows` redirects.
- Migration. Rows owned by `default` move to the default tenant's id, along with every pin that names them: placements, scope and rule refs, parents, runs, and space choices. The catalog's foreign keys are dropped for the move and put back as they were.
