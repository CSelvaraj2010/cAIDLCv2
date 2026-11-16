export const memorySchemaSql = `
-- space_id and intent_id join by application id. There is no foreign key, so this migrate runs alone.
create table if not exists space_memory (
  space_id uuid not null,
  file text not null check (file in ('org.md', 'team.md', 'project.md')),
  body text not null check (length(body) > 0),
  intent_id uuid,
  execution_id text,
  stage_instance_id text,
  updated_at timestamptz not null default now(),
  primary key (space_id, file),
  check (
    (intent_id is null and execution_id is null and stage_instance_id is null)
    or (intent_id is not null and execution_id is not null and stage_instance_id is not null)
  )
);

create table if not exists learning_candidates (
  execution_id text not null,
  stage_instance_id text not null,
  stage_id text not null check (
    stage_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and char_length(stage_id) <= 64
  ),
  candidate_id text not null check (candidate_id ~ '^c[0-9a-f]{12}$'),
  heading text not null check (heading in ('Corrections', 'Testing Posture', 'Forbidden')),
  text text not null check (
    length(text) > 0 and length(text) <= 500
    and position('<!--' in text) = 0
    and position(E'\\n' in text) = 0
    and position(E'\\r' in text) = 0
  ),
  primary key (execution_id, stage_instance_id, candidate_id)
);

create table if not exists memory_templates (
  space_id uuid not null,
  template_id text not null check (length(template_id) > 0),
  body text not null check (length(body) > 0),
  primary key (space_id, template_id)
);

create table if not exists stage_diaries (
  intent_id uuid not null,
  stage_id text not null check (
    stage_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'
    and char_length(stage_id) <= 64
  ),
  body text not null check (length(body) > 0),
  execution_id text not null,
  stage_instance_id text not null,
  updated_at timestamptz not null default now(),
  primary key (intent_id, stage_id)
);
`;
