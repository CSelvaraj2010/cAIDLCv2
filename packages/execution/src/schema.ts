export const executionSchemaSql = `
create table if not exists executions (
  id text primary key,
  intent_id uuid not null references sessions (id),
  status text not null check (status in (
    'DRAFT', 'CREATED', 'RUNNING', 'WAITING', 'SUCCEEDED', 'FAILED', 'CANCELLED'
  )),
  workflow_owner text not null,
  workflow_id text not null,
  workflow_version integer not null check (workflow_version > 0),
  scope_id text,
  space_id uuid,
  cli text,
  model text,
  park_release_seconds integer,
  parallelism integer,
  pr_strategy text,
  started_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table executions add column if not exists scope_id text;
-- space_id joins a space by application id. There is no foreign key, so this migrate runs before the spaces table exists.
alter table executions add column if not exists space_id uuid;
alter table executions add column if not exists cli text;
alter table executions add column if not exists model text;
alter table executions add column if not exists park_release_seconds integer;
alter table executions add column if not exists parallelism integer;
alter table executions add column if not exists pr_strategy text;
alter table executions add column if not exists automation jsonb;

alter table executions drop constraint if exists executions_snapshot_complete;
alter table executions add constraint executions_snapshot_complete check (
  (
    space_id is null
    and cli is null
    and model is null
    and park_release_seconds is null
    and parallelism is null
    and pr_strategy is null
  )
  or (
    space_id is not null
    and cli is not null
    and cli in ('claude', 'kiro', 'opencode', 'codex')
    and model is not null
    and length(model) > 0
    and park_release_seconds is not null
    and park_release_seconds >= 0
    and parallelism is not null
    and parallelism between 1 and 32
    and pr_strategy is not null
    and pr_strategy in ('intent-pr', 'pr-per-unit')
  )
);

create table if not exists execution_stages (
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  stage_id text not null,
  status text not null check (status in ('PENDING', 'RUNNING', 'AWAITING_APPROVAL', 'REVISING', 'SUCCEEDED', 'SKIPPED', 'FAILED')),
  attempt integer not null check (attempt > 0),
  updated_at timestamptz not null default now(),
  primary key (execution_id, stage_instance_id)
);

create table if not exists execution_gates (
  execution_id text not null references executions (id),
  gate_id text not null,
  stage_instance_id text not null,
  status text not null check (status in ('PENDING', 'ANSWERED')),
  answer text,
  check (
    (status = 'PENDING' and answer is null)
    or (status = 'ANSWERED' and answer is not null and length(answer) > 0)
  ),
  updated_at timestamptz not null default now(),
  primary key (execution_id, gate_id)
);

create table if not exists execution_events (
  execution_id text not null references executions (id),
  seq bigint not null,
  at timestamptz not null default now(),
  type text not null,
  payload jsonb not null,
  primary key (execution_id, seq)
);

create table if not exists execution_outputs (
  execution_id text not null references executions (id),
  seq bigint not null,
  stage_instance_id text not null,
  body text not null,
  at timestamptz not null default now(),
  primary key (execution_id, seq)
);

create table if not exists execution_reviews (
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  iteration integer not null check (iteration > 0),
  reviewer text not null,
  review_class text not null check (review_class in ('adversarial', 'advisory')),
  artifact_type text not null,
  artifact_version integer not null check (artifact_version > 0),
  verdict text not null check (verdict in ('READY', 'NOT-READY')),
  rule_verdict text not null check (rule_verdict in ('READY', 'NOT-READY')),
  findings jsonb not null,
  prior jsonb not null,
  summary text not null,
  body text not null,
  recorded_at timestamptz not null default now(),
  primary key (execution_id, stage_instance_id, iteration)
);

create table if not exists execution_questions (
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  revision integer not null check (revision >= 0),
  round integer not null check (round > 0),
  question_id text not null,
  text text not null,
  choices jsonb not null,
  recommended text,
  why text,
  answer text,
  asked_at timestamptz not null default now(),
  answered_at timestamptz,
  primary key (execution_id, stage_instance_id, revision, round, question_id)
);

create table if not exists execution_cli_sessions (
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  cli_session_id text not null,
  files jsonb not null,
  saved_at timestamptz not null default now(),
  primary key (execution_id, stage_instance_id)
);

create table if not exists execution_sensors (
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  sensor_id text not null,
  verdict text not null check (verdict in ('passed', 'failed', 'could_not_run')),
  severity text not null check (severity in ('advisory', 'blocking')),
  detail text not null check (length(detail) > 0 and length(detail) <= 2000),
  recorded_at timestamptz not null default now(),
  primary key (execution_id, stage_instance_id, sensor_id)
);

create table if not exists execution_metrics (
  execution_id text not null references executions (id),
  metric_id text not null,
  at timestamptz not null default now(),
  name text not null,
  value double precision not null,
  stage_instance_id text,
  primary key (execution_id, metric_id)
);

create table if not exists execution_lanes (
  execution_id text not null references executions (id),
  lane_id text not null,
  unit_slug text not null,
  status text not null check (status in ('READY', 'RUNNING', 'BLOCKED', 'COMPLETE')),
  depends_on text[] not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (execution_id, lane_id)
);

-- Slice 32 (ADR 0005): lanes run, integrate, fail, or are skipped; each has its own run, branch, and wave.
alter table execution_lanes drop constraint if exists execution_lanes_status_check;
alter table execution_lanes add constraint execution_lanes_status_check
  check (status in ('READY', 'RUNNING', 'BLOCKED', 'COMPLETE', 'MERGED', 'FAILED', 'SKIPPED'));
alter table execution_lanes add column if not exists run_id text;
alter table execution_lanes add column if not exists branch text;
alter table execution_lanes add column if not exists wave integer;

create table if not exists execution_delivery (
  execution_id text primary key references executions (id),
  body jsonb not null
);

create table if not exists execution_waits (
  execution_id text not null references executions (id),
  wait_id text not null,
  kind text not null check (kind in ('PR', 'TRACKER')),
  status text not null,
  next_check_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (execution_id, wait_id)
);

-- The upstream AI-DLC stage states (slice 4). Re-run safely on every migrate.
alter table execution_stages drop constraint if exists execution_stages_status_check;
alter table execution_stages add constraint execution_stages_status_check
  check (status in ('PENDING', 'RUNNING', 'AWAITING_APPROVAL', 'REVISING', 'SUCCEEDED', 'SKIPPED', 'FAILED'));

-- Live intent channel (slice 5). Each change to a run's records sends a small notice on caidlc_intent;
-- the realtime server loads the row and pushes it to that intent's subscribers. NOTIFY payloads are
-- capped at 8000 bytes, so rows are never sent whole here.
create or replace function caidlc_notify_intent() returns trigger language plpgsql as $notify$
declare
  changed jsonb := to_jsonb(NEW);
begin
  perform pg_notify('caidlc_intent', json_build_object(
    'table', TG_TABLE_NAME,
    'op', TG_OP,
    'executionId', coalesce(changed->>'execution_id', changed->>'id'),
    'key', coalesce(changed->>'seq', changed->>'gate_id', changed->>'stage_instance_id')
  )::text);
  return NEW;
end
$notify$;

create or replace trigger caidlc_notify_executions after update on executions
  for each row execute function caidlc_notify_intent();
create or replace trigger caidlc_notify_events after insert on execution_events
  for each row execute function caidlc_notify_intent();
create or replace trigger caidlc_notify_outputs after insert on execution_outputs
  for each row execute function caidlc_notify_intent();
create or replace trigger caidlc_notify_gates after insert or update on execution_gates
  for each row execute function caidlc_notify_intent();
create or replace trigger caidlc_notify_stages after insert or update on execution_stages
  for each row execute function caidlc_notify_intent();

-- Slice 22: the MCP tool calls agents made, for the Audit tab. A target is an id-like argument, never content.
create table if not exists execution_mcp_calls (
  id bigserial primary key,
  execution_id text not null references executions (id),
  stage_instance_id text not null,
  tool text not null,
  target text,
  ok boolean not null,
  ms integer not null check (ms >= 0),
  at timestamptz not null default now()
);
create index if not exists execution_mcp_calls_execution on execution_mcp_calls (execution_id, id);
`;
