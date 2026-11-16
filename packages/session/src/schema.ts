export const sessionSchemaSql = `
create table if not exists sessions (
  id uuid primary key,
  created_at timestamptz not null default now()
);

create table if not exists events (
  session_id uuid not null references sessions (id),
  seq bigint not null,
  at timestamptz not null default now(),
  type text not null,
  payload jsonb not null,
  primary key (session_id, seq)
);

drop table if exists plan_files;

alter table sessions drop constraint if exists sessions_plan_pin_complete;
alter table sessions drop column if exists plan_repository;
alter table sessions drop column if exists plan_commit;
alter table sessions drop column if exists plan_digest;

alter table sessions drop constraint if exists sessions_workflow_pin_complete;
alter table sessions drop column if exists workflow_owner;
alter table sessions drop column if exists workflow_id;
alter table sessions drop column if exists workflow_version;
`;
