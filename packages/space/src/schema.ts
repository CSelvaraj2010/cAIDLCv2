export const spaceSchemaSql = `
create table if not exists spaces (
  id uuid primary key,
  name text not null unique,
  cli text not null check (cli in ('claude', 'kiro', 'opencode', 'codex')),
  model text not null check (length(model) > 0),
  park_release_seconds integer not null check (park_release_seconds >= 0),
  parallelism integer not null check (parallelism between 1 and 32),
  pr_strategy text not null check (pr_strategy in ('intent-pr', 'pr-per-unit')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists space_repositories (
  space_id uuid primary key references spaces (id),
  name text not null,
  url text not null,
  base_branch text not null,
  updated_at timestamptz not null default now()
);
`;
