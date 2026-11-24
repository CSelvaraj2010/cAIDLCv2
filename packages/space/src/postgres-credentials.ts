import type { Pool } from "pg";
import { PostgresSpace } from "./postgres-space.js";
import {
  credentialKindSchema,
  credentialListingSchema,
  credentialValueSchema,
  DEFAULT_TENANT_SLUG,
  openSecret,
  sealSecret,
  type CredentialLevel,
  type CredentialKind,
  type CredentialListing,
  type CredentialStore,
} from "@caidlc/core";

const credentialSql = `
create table if not exists credentials (
  kind text not null,
  level text not null check (level in ('personal', 'space')),
  owner_id text not null,
  sealed text not null,
  last4 text not null,
  meta jsonb not null default '{}'::jsonb,
  set_by text,
  updated_at timestamptz not null default now(),
  primary key (kind, level, owner_id)
);
`;

type Row = { kind: string; level: string; owner_id: string; last4: string; meta: Record<string, string>; set_by: string | null; updated_at: Date };

function toListing(row: Row): CredentialListing {
  return credentialListingSchema.parse({
    kind: row.kind,
    level: row.level,
    ownerId: row.owner_id,
    last4: row.last4,
    meta: row.meta,
    setBy: row.set_by,
    updatedAt: row.updated_at.toISOString(),
  });
}

/**
 * Personal, space, and tenant credentials, encrypted with the install's secret key. The install's own keys
 * stay in the worker's environment. Nothing here returns a value except resolve(), which only the worker
 * calls when a run needs one.
 */
export class PostgresCredentials implements CredentialStore {
  constructor(
    private readonly pool: Pool,
    private readonly key: Buffer,
  ) {}

  async migrate(): Promise<void> {
    // Tenant keys are owned by tenants, so the tenants (and the spaces they own) migrate first.
    await new PostgresSpace(this.pool).migrate();
    await this.pool.query(credentialSql);
    // Slice 31 stored install-wide keys at a 'platform' level; ADR 0010 makes them the default tenant's.
    await this.pool.query(`
      alter table credentials drop constraint if exists credentials_level_check;
      do $$ begin
        if to_regclass('tenants') is not null then
          update credentials set level = 'tenant', owner_id = (select id::text from tenants where slug = '${DEFAULT_TENANT_SLUG}')
          where level = 'platform';
        end if;
      end $$;
      alter table credentials add constraint credentials_level_check check (level in ('personal', 'space', 'tenant'));
    `);
  }

  async set(input: {
    kind: CredentialKind;
    level: CredentialLevel;
    ownerId: string;
    value: string;
    meta?: Record<string, string>;
    setBy: string;
  }): Promise<CredentialListing> {
    const kind = credentialKindSchema.parse(input.kind);
    const value = credentialValueSchema.parse(input.value);
    const result = await this.pool.query<Row>(
      `insert into credentials (kind, level, owner_id, sealed, last4, meta, set_by)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7)
       on conflict (kind, level, owner_id)
       do update set sealed = excluded.sealed, last4 = excluded.last4, meta = excluded.meta, set_by = excluded.set_by, updated_at = now()
       returning kind, level, owner_id, last4, meta, set_by, updated_at`,
      [kind, input.level, input.ownerId, sealSecret(value, this.key), value.slice(-4), JSON.stringify(input.meta ?? {}), input.setBy],
    );
    return toListing(result.rows[0] as Row);
  }

  async remove(input: { kind: CredentialKind; level: CredentialLevel; ownerId: string }): Promise<void> {
    await this.pool.query("delete from credentials where kind = $1 and level = $2 and owner_id = $3", [
      credentialKindSchema.parse(input.kind),
      input.level,
      input.ownerId,
    ]);
  }

  async list(input: { spaceId: string; personId: string | null }): Promise<CredentialListing[]> {
    const result = await this.pool.query<Row>(
      `select kind, level, owner_id, last4, meta, set_by, updated_at from credentials
       where (level = 'space' and owner_id = $1) or (level = 'personal' and owner_id = $2)
          or (level = 'tenant' and owner_id = (select tenant_id::text from spaces where id::text = $1))
       order by kind, level`,
      [input.spaceId, input.personId ?? ""],
    );
    return result.rows.map(toListing);
  }

  async listTenant(tenantId: string): Promise<CredentialListing[]> {
    const result = await this.pool.query<Row>(
      `select kind, level, owner_id, last4, meta, set_by, updated_at from credentials where level = 'tenant' and owner_id = $1 order by kind`,
      [tenantId],
    );
    return result.rows.map(toListing);
  }

  async resolve(input: {
    kind: CredentialKind;
    spaceId: string;
    personId: string | null;
  }): Promise<{ value: string; level: CredentialLevel; meta: Record<string, string> } | undefined> {
    const result = await this.pool.query<{ level: CredentialLevel; sealed: string; meta: Record<string, string> }>(
      `select level, sealed, meta from credentials
       where kind = $1 and ((level = 'personal' and owner_id = $3) or (level = 'space' and owner_id = $2)
         or (level = 'tenant' and owner_id = (select tenant_id::text from spaces where id::text = $2)))
       order by case level when 'personal' then 0 when 'space' then 1 else 2 end limit 1`,
      [credentialKindSchema.parse(input.kind), input.spaceId, input.personId ?? ""],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return { value: openSecret(row.sealed, this.key), level: row.level, meta: row.meta };
  }
}
