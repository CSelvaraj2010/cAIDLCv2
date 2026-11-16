export const codekbSchemaSql = `
-- space_id joins a space by application id. There is no foreign key, so this migrate runs without the spaces table.
create table if not exists codekb_stores (
  space_id uuid not null,
  repo text not null check (repo ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  generation integer not null check (generation > 0),
  intent_id uuid not null,
  execution_id text not null,
  stage_instance_id text not null,
  published_at timestamptz not null default now(),
  primary key (space_id, repo)
);

create table if not exists codekb_documents (
  space_id uuid not null,
  repo text not null,
  slug text not null check (slug in (
    'business-overview',
    'architecture',
    'code-structure',
    'api-documentation',
    'component-inventory',
    'technology-stack',
    'dependencies',
    'code-quality-assessment',
    'reverse-engineering-timestamp'
  )),
  body text not null check (length(body) > 0),
  primary key (space_id, repo, slug),
  foreign key (space_id, repo) references codekb_stores (space_id, repo)
);

create table if not exists codekb_staged (
  intent_id uuid not null,
  repo text not null check (repo ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$'),
  slug text not null check (slug in (
    'business-overview',
    'architecture',
    'code-structure',
    'api-documentation',
    'component-inventory',
    'technology-stack',
    'dependencies',
    'code-quality-assessment',
    'reverse-engineering-timestamp'
  )),
  body text not null check (length(body) > 0),
  primary key (intent_id, repo, slug)
);
`;
