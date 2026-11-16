export const knowledgeSchemaSql = `
-- space_id joins a space by application id. There is no foreign key, so this migrate runs without the spaces table.
create table if not exists domain_knowledge (
  space_id uuid not null,
  path text not null check (
    path ~ '^([A-Za-z0-9][A-Za-z0-9._-]*/)*[A-Za-z0-9][A-Za-z0-9._-]*\\.md$'
    and char_length(path) <= 256
  ),
  body text not null check (length(body) > 0),
  intent_id uuid not null,
  execution_id text not null,
  stage_instance_id text not null,
  updated_at timestamptz not null default now(),
  primary key (space_id, path)
);
`;
