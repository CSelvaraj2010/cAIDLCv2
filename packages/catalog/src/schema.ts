export const catalogSchemaSql = `
create table if not exists blobs (
  digest text primary key,
  byte_count integer not null check (byte_count >= 0),
  body text not null
);

create table if not exists blocks (
  owner text not null check (owner = 'SYSTEM' or owner ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  block_type text not null check (block_type in (
    'stage', 'agent', 'scope', 'rule', 'sensor', 'artifact', 'knowledge', 'skill', 'template'
  )),
  block_id text not null,
  version integer not null check (version > 0),
  latest boolean not null,
  digest text not null references blobs (digest),
  source_path text not null,
  primary key (owner, block_type, block_id, version)
);

create unique index if not exists blocks_one_latest
  on blocks (owner, block_type, block_id)
  where latest;

create table if not exists workflows (
  owner text not null check (owner = 'SYSTEM' or owner ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  workflow_id text not null,
  version integer not null check (version > 0),
  latest boolean not null,
  repository text not null,
  commit text not null,
  source_digest text not null,
  primary key (owner, workflow_id, version)
);

create unique index if not exists workflows_one_latest
  on workflows (owner, workflow_id)
  where latest;

create unique index if not exists workflows_one_commit
  on workflows (owner, workflow_id, commit);

create table if not exists workflow_phases (
  owner text not null,
  workflow_id text not null,
  version integer not null,
  phase_id text not null,
  position integer not null check (position >= 0),
  primary key (owner, workflow_id, version, phase_id),
  foreign key (owner, workflow_id, version) references workflows (owner, workflow_id, version)
);

create table if not exists workflow_placements (
  owner text not null,
  workflow_id text not null,
  version integer not null,
  stage_id text not null,
  phase_id text not null,
  position integer not null check (position >= 0),
  block_owner text not null,
  block_type text not null,
  block_version integer not null,
  scopes jsonb not null,
  primary key (owner, workflow_id, version, stage_id),
  foreign key (owner, workflow_id, version) references workflows (owner, workflow_id, version),
  foreign key (block_owner, block_type, stage_id, block_version)
    references blocks (owner, block_type, block_id, version)
);

create table if not exists workflow_scope_refs (
  owner text not null,
  workflow_id text not null,
  version integer not null,
  scope_id text not null,
  block_owner text not null,
  block_type text not null,
  block_version integer not null,
  primary key (owner, workflow_id, version, scope_id),
  foreign key (owner, workflow_id, version) references workflows (owner, workflow_id, version),
  foreign key (block_owner, block_type, scope_id, block_version)
    references blocks (owner, block_type, block_id, version)
);

create table if not exists workflow_rule_refs (
  owner text not null,
  workflow_id text not null,
  version integer not null,
  layer text not null,
  rule_id text not null,
  block_owner text not null,
  block_type text not null check (block_type = 'rule'),
  block_version integer not null,
  primary key (owner, workflow_id, version, layer, rule_id),
  foreign key (owner, workflow_id, version) references workflows (owner, workflow_id, version),
  foreign key (block_owner, block_type, rule_id, block_version)
    references blocks (owner, block_type, block_id, version)
);

-- Slice 28 (ADR 0004): forks and saved default workflow versions.
alter table blocks add column if not exists based_on integer;
alter table blocks add column if not exists saved_by text;
alter table blocks add column if not exists saved_at timestamptz not null default now();

alter table workflows alter column repository drop not null;
alter table workflows alter column commit drop not null;
alter table workflows alter column source_digest drop not null;
alter table workflows add column if not exists parent_owner text;
alter table workflows add column if not exists parent_workflow_id text;
alter table workflows add column if not exists parent_version integer;
alter table workflows add column if not exists saved_by text;
alter table workflows add column if not exists saved_at timestamptz not null default now();
alter table workflows add column if not exists note text;
-- Slice 48: how a tenant workflow began, and a deleted workflow (its versions stay for the runs that pinned them).
alter table workflows add column if not exists started text check (started in ('fork', 'blank'));
alter table workflows add column if not exists retired_at timestamptz;
-- Slice 50: a phase's name, given in the Composer.
alter table workflow_phases add column if not exists name text;
`;

/**
 * ADR 0010: forks and saved versions belong to a tenant. Rows owned by `default` (slices 28 to 30) move to the
 * default tenant's id, with every pin that names them: placements, scope and rule refs, parents, runs, and
 * space choices. The foreign keys between catalog tables are dropped for the move and put back as they were.
 */
export const tenantOwnerSql = `
do $$
declare
  tenant text;
  fk record;
begin
  alter table blocks drop constraint if exists blocks_owner_check;
  alter table workflows drop constraint if exists workflows_owner_check;
  if exists (select 1 from blocks where owner = 'default') or exists (select 1 from workflows where owner = 'default') then
    if to_regclass('tenants') is null then
      raise exception 'Tenants must exist before the catalog moves default rows to a tenant';
    end if;
    select id::text into tenant from tenants where slug = 'default';
    create temp table catalog_fks on commit drop as
      select conrelid::regclass::text as tbl, conname, pg_get_constraintdef(oid) as def
      from pg_constraint
      where contype = 'f' and conrelid in (
        'workflow_phases'::regclass, 'workflow_placements'::regclass,
        'workflow_scope_refs'::regclass, 'workflow_rule_refs'::regclass);
    for fk in select * from catalog_fks loop
      execute format('alter table %s drop constraint %I', fk.tbl, fk.conname);
    end loop;
    update blocks set owner = tenant where owner = 'default';
    update workflows set owner = tenant where owner = 'default';
    update workflows set parent_owner = tenant where parent_owner = 'default';
    update workflow_phases set owner = tenant where owner = 'default';
    update workflow_placements set owner = tenant where owner = 'default';
    update workflow_placements set block_owner = tenant where block_owner = 'default';
    update workflow_scope_refs set owner = tenant where owner = 'default';
    update workflow_scope_refs set block_owner = tenant where block_owner = 'default';
    update workflow_rule_refs set owner = tenant where owner = 'default';
    update workflow_rule_refs set block_owner = tenant where block_owner = 'default';
    for fk in select * from catalog_fks loop
      execute format('alter table %s add constraint %I %s', fk.tbl, fk.conname, fk.def);
    end loop;
    if to_regclass('executions') is not null then
      update executions set workflow_owner = tenant where workflow_owner = 'default';
    end if;
    if to_regclass('spaces') is not null then
      update spaces set workflow = jsonb_set(workflow, '{pin,owner}', to_jsonb(tenant))
      where workflow -> 'pin' ->> 'owner' = 'default';
    end if;
  end if;
  alter table blocks add constraint blocks_owner_check
    check (owner = 'SYSTEM' or owner ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
  alter table workflows add constraint workflows_owner_check
    check (owner = 'SYSTEM' or owner ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
end $$;
`;
