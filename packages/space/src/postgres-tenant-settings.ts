import type { Pool } from "pg";
import { DEFAULT_TENANT_SLUG, parseTenantSettings, tenantSettingsSchema, type TenantSettings, type TenantSettingsStore } from "@caidlc/core";

/** Tenant settings (ADR 0009, per tenant since ADR 0010): one row per tenant. Absent, the defaults apply. */
export class PostgresTenantSettings implements TenantSettingsStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(`
      create table if not exists tenant_settings (
        tenant_id uuid primary key references tenants (id),
        value jsonb not null,
        updated_by text,
        updated_at timestamptz not null default now()
      )`);
    // Slice 31 kept one install-wide row; it becomes the default tenant's.
    await this.pool.query(`
      do $$ begin
        if to_regclass('platform_settings') is not null then
          insert into tenant_settings (tenant_id, value, updated_by)
          select t.id, p.value, p.updated_by from platform_settings p, tenants t
          where p.key = 'settings' and t.slug = '${DEFAULT_TENANT_SLUG}'
          on conflict do nothing;
        end if;
      end $$`);
  }

  async get(tenantId: string): Promise<TenantSettings> {
    const result = await this.pool.query<{ value: unknown }>("select value from tenant_settings where tenant_id = $1", [tenantId]);
    return parseTenantSettings(result.rows[0]?.value);
  }

  async forSpace(spaceId: string): Promise<TenantSettings> {
    const result = await this.pool.query<{ value: unknown }>(
      "select ts.value from spaces s left join tenant_settings ts on ts.tenant_id = s.tenant_id where s.id = $1",
      [spaceId],
    );
    return parseTenantSettings(result.rows[0]?.value);
  }

  async save(tenantId: string, settings: TenantSettings, by: string): Promise<TenantSettings> {
    const parsed = tenantSettingsSchema.parse(settings);
    await this.pool.query(
      `insert into tenant_settings (tenant_id, value, updated_by) values ($1, $2::jsonb, $3)
       on conflict (tenant_id) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
      [tenantId, JSON.stringify(parsed), by],
    );
    return parsed;
  }
}
