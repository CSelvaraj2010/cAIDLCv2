export const artifactSchemaSql = `
create table if not exists artifacts (
  id uuid primary key,
  session_id uuid not null references sessions (id),
  stage text not null,
  version integer not null,
  body text not null,
  execution_id text not null,
  stage_instance_id text not null,
  created_at timestamptz not null default now(),
  superseded_at timestamptz,
  unique (session_id, stage, version)
);

create unique index if not exists artifacts_current_head
  on artifacts (session_id, stage)
  where superseded_at is null;

alter table artifacts add column if not exists artifact_type text;
alter table artifacts add column if not exists title text;
alter table artifacts add column if not exists props jsonb not null default '{}';
`;
