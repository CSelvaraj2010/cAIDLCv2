export const catalogSchemaSql = `
create table if not exists blobs (
  digest text primary key,
  byte_count integer not null check (byte_count >= 0),
  body text not null
);

create table if not exists blocks (
  owner text not null check (owner in ('SYSTEM', 'default')),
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
  owner text not null check (owner in ('SYSTEM', 'default')),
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
`;
