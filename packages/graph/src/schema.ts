export const graphSchemaSql = `
create table if not exists graph_heads (
  artifact_id uuid not null references artifacts (id),
  version integer not null,
  intent_id uuid not null references sessions (id),
  artifact_types text[] not null,
  citations text[] not null,
  content_hash text not null,
  execution_id text not null,
  stage_instance_id text not null,
  superseded_at timestamptz,
  primary key (artifact_id, version)
);

create unique index if not exists graph_heads_current
  on graph_heads (artifact_id)
  where superseded_at is null;

create index if not exists graph_heads_current_intent
  on graph_heads (intent_id)
  where superseded_at is null;

create table if not exists graph_sections (
  artifact_id uuid not null,
  version integer not null,
  ordinal integer not null,
  slug text not null,
  heading text not null,
  level integer not null,
  start_line integer not null,
  end_line integer not null,
  content text not null,
  content_hash text not null,
  superseded_at timestamptz,
  primary key (artifact_id, version, ordinal),
  foreign key (artifact_id, version) references graph_heads (artifact_id, version)
);

create table if not exists graph_items (
  artifact_id uuid not null,
  version integer not null,
  ordinal integer not null,
  item_type text not null,
  slug text not null,
  label text not null,
  title text not null,
  props jsonb not null,
  superseded_at timestamptz,
  primary key (artifact_id, version, item_type, ordinal),
  foreign key (artifact_id, version) references graph_heads (artifact_id, version),
  check (item_type in (
    'requirements',
    'stories',
    'personas',
    'components',
    'decisions',
    'unit-of-work-story-map',
    'unit-of-work-dependency'
  ))
);

create table if not exists graph_edges (
  id uuid primary key,
  intent_id uuid not null references sessions (id),
  source_kind text not null,
  source_type text not null,
  source_slug text not null,
  label text not null,
  target_kind text not null,
  target_type text not null,
  target_slug text not null,
  superseded_at timestamptz,
  check (source_kind in ('artifact', 'section', 'item')),
  check (target_kind in ('artifact', 'section', 'item')),
  check (label in (
    'HAS_SECTION',
    'HAS_ITEM',
    'DERIVED_FROM',
    'CITES',
    'COVERS',
    'FOR_PERSONA',
    'DEPENDS_ON',
    'IMPLEMENTS',
    'PRODUCES',
    'CONSUMES',
    'RELATES_TO'
  ))
);

create unique index if not exists graph_edges_current
  on graph_edges (
    intent_id,
    source_kind,
    source_type,
    source_slug,
    label,
    target_kind,
    target_type,
    target_slug
  )
  where superseded_at is null;

create table if not exists graph_links (
  intent_id uuid not null references sessions (id),
  from_stage text not null,
  edge text not null,
  to_stage text not null,
  primary key (intent_id, from_stage, edge, to_stage),
  check (edge in ('PRODUCES', 'CONSUMES', 'DERIVED_FROM', 'RELATES_TO', 'DEPENDS_ON'))
);
`;
