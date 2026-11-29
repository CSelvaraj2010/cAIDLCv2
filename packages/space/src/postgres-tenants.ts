import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  DEFAULT_TENANT_SLUG,
  defaultRuntimeSettings,
  emailSchema,
  runtimeSettingsSchema,
  tenantCreateSchema,
  tenantSchema,
  type Tenant,
  type TenantAdmin,
  type TenantCreate,
  type TenantStore,
} from "@caidlc/core";
import { PostgresSpace } from "./postgres-space.js";

type TenantRow = { id: string; slug: string; name: string; workos_org_id: string | null };

const toTenant = (row: TenantRow): Tenant =>
  tenantSchema.parse({ id: row.id, slug: row.slug, name: row.name, workosOrgId: row.workos_org_id });

/** Tenants and their admins (ADR 0010). The tenants table itself is created with the spaces it owns. */
export class PostgresTenants implements TenantStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await new PostgresSpace(this.pool).migrate();
    await this.pool.query(`
      create table if not exists tenant_admins (
        tenant_id uuid not null references tenants (id),
        email text not null,
        added_by text,
        created_at timestamptz not null default now(),
        primary key (tenant_id, email)
      )`);
    // Platform admins from before tenants administer the default tenant (and stay operators).
    await this.pool.query(`
      do $$ begin
        if to_regclass('people') is not null then
          insert into tenant_admins (tenant_id, email, added_by)
          select t.id, lower(p.email), 'migration' from people p, tenants t
          where p.platform_admin and t.slug = '${DEFAULT_TENANT_SLUG}'
          on conflict do nothing;
        end if;
      end $$`);
  }

  async ensureDefault(): Promise<Tenant> {
    const result = await this.pool.query<TenantRow>("select id, slug, name, workos_org_id from tenants where slug = $1", [DEFAULT_TENANT_SLUG]);
    const row = result.rows[0];
    if (!row) throw new Error("The default tenant is missing: migrate first");
    return toTenant(row);
  }

  async get(id: string): Promise<Tenant | undefined> {
    const result = await this.pool.query<TenantRow>("select id, slug, name, workos_org_id from tenants where id = $1", [id]);
    return result.rows[0] ? toTenant(result.rows[0]) : undefined;
  }

  async list(): Promise<(Tenant & { spaces: number; admins: number })[]> {
    const result = await this.pool.query<TenantRow & { spaces: string; admins: string }>(
      `select t.id, t.slug, t.name, t.workos_org_id,
         (select count(*) from spaces s where s.tenant_id = t.id) as spaces,
         (select count(*) from tenant_admins a where a.tenant_id = t.id) as admins
       from tenants t order by t.slug = '${DEFAULT_TENANT_SLUG}' desc, t.name`,
    );
    return result.rows.map((row) => ({ ...toTenant(row), spaces: Number(row.spaces), admins: Number(row.admins) }));
  }

  async create(input: TenantCreate, by: string): Promise<{ tenant: Tenant; spaceId: string }> {
    const parsed = tenantCreateSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const id = randomUUID();
      const inserted = await client.query<TenantRow>(
        `insert into tenants (id, slug, name, workos_org_id) values ($1, $2, $3, $4)
         on conflict do nothing returning id, slug, name, workos_org_id`,
        [id, parsed.slug, parsed.name, parsed.workosOrgId],
      );
      const row = inserted.rows[0];
      if (!row) throw new Error(`A tenant with slug ${parsed.slug} or that WorkOS organization already exists`);
      await client.query("insert into tenant_admins (tenant_id, email, added_by) values ($1, $2, $3)", [id, parsed.firstAdmin, by]);
      // A tenant opens with one space, so its admin lands somewhere on first sign-in.
      const spaceId = randomUUID();
      const settings = runtimeSettingsSchema.parse(defaultRuntimeSettings);
      await client.query(
        `insert into spaces (id, name, cli, model, park_release_seconds, parallelism, pr_strategy, tenant_id)
         values ($1, 'Main', $2, $3, $4, $5, $6, $7)`,
        [spaceId, settings.cli, settings.model, settings.parkReleaseSeconds, settings.parallelism, settings.prStrategy, id],
      );
      await client.query("commit");
      return { tenant: toTenant(row), spaceId };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async ofSpace(spaceId: string): Promise<Tenant | undefined> {
    const result = await this.pool.query<TenantRow>(
      "select t.id, t.slug, t.name, t.workos_org_id from tenants t join spaces s on s.tenant_id = t.id where s.id = $1",
      [spaceId],
    );
    return result.rows[0] ? toTenant(result.rows[0]) : undefined;
  }

  async admins(tenantId: string): Promise<TenantAdmin[]> {
    const result = await this.pool.query<{ email: string; added_by: string | null; person_id: string | null; name: string | null }>(
      `select a.email, a.added_by, p.id as person_id, p.name from tenant_admins a
       left join people p on lower(p.email) = a.email
       where a.tenant_id = $1 order by a.email`,
      [tenantId],
    );
    return result.rows.map((row) => ({ email: row.email, personId: row.person_id, name: row.name, addedBy: row.added_by }));
  }

  async addAdmin(tenantId: string, email: string, by: string): Promise<void> {
    await this.pool.query("insert into tenant_admins (tenant_id, email, added_by) values ($1, $2, $3) on conflict do nothing", [
      tenantId,
      emailSchema.parse(email),
      by,
    ]);
  }

  async removeAdmin(tenantId: string, email: string): Promise<void> {
    const target = emailSchema.parse(email);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(81421004, hashtext($1))", [tenantId]);
      const admins = await client.query<{ email: string }>("select email from tenant_admins where tenant_id = $1", [tenantId]);
      if (admins.rows.length === 1 && admins.rows[0]?.email === target) throw new Error("A tenant keeps at least one admin");
      await client.query("delete from tenant_admins where tenant_id = $1 and email = $2", [tenantId, target]);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Deletes a tenant with its spaces, admins, settings, keys and workflow versions (slice 37). The default tenant
   * stays, and a tenant whose spaces have runs is refused: runs are the record, and nothing here deletes them.
   * Everything goes in one transaction, child rows first; a table this install has not created is passed over.
   */
  async remove(tenantId: string): Promise<{ spaces: number }> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock(81421004, hashtext($1))", [tenantId]);
      const tenant = await client.query<{ slug: string }>("select slug from tenants where id = $1", [tenantId]);
      const slug = tenant.rows[0]?.slug;
      if (!slug) throw new Error("This tenant does not exist");
      if (slug === DEFAULT_TENANT_SLUG) throw new Error("The default tenant cannot be deleted");
      const spaces = (await client.query<{ id: string }>("select id from spaces where tenant_id = $1", [tenantId])).rows.map((row) => row.id);
      const present = async (table: string) =>
        (await client.query<{ found: string | null }>("select to_regclass($1)::text as found", [table])).rows[0]?.found !== null;
      if (spaces.length > 0 && (await present("executions"))) {
        const runs = await client.query<{ n: number }>("select count(*)::int as n from executions where space_id = any($1)", [spaces]);
        const count = runs.rows[0]?.n ?? 0;
        if (count > 0) throw new Error(`This tenant's spaces have ${count} run${count === 1 ? "" : "s"}; a tenant with runs cannot be deleted`);
      }
      const bySpace = [
        "notifications",
        "intent_drafts",
        "space_trackers",
        "space_repositories",
        "space_members",
        "space_memory",
        "memory_templates",
        "domain_knowledge",
        "codekb_documents",
        "codekb_stores",
      ];
      for (const table of bySpace) {
        if (spaces.length > 0 && (await present(table))) await client.query(`delete from ${table} where space_id = any($1)`, [spaces]);
      }
      if (await present("credentials")) {
        await client.query("delete from credentials where (level = 'space' and owner_id = any($1)) or (level = 'tenant' and owner_id = $2)", [
          spaces,
          tenantId,
        ]);
      }
      // The tenant's forks and saved workflow versions (ADR 0010): references first, then versions, then blocks.
      for (const table of ["workflow_placements", "workflow_scope_refs", "workflow_rule_refs", "workflow_phases", "workflows", "blocks"]) {
        if (await present(table)) await client.query(`delete from ${table} where owner = $1`, [tenantId]);
      }
      await client.query("delete from spaces where tenant_id = $1", [tenantId]);
      if (await present("tenant_settings")) await client.query("delete from tenant_settings where tenant_id = $1", [tenantId]);
      await client.query("delete from tenant_admins where tenant_id = $1", [tenantId]);
      await client.query("delete from tenants where id = $1", [tenantId]);
      await client.query("commit");
      return { spaces: spaces.length };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async administeredBy(email: string): Promise<string[]> {
    const result = await this.pool.query<{ tenant_id: string }>("select tenant_id from tenant_admins where email = $1", [email.trim().toLowerCase()]);
    return result.rows.map((row) => row.tenant_id);
  }
}
