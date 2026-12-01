export const membershipSchemaSql = `
create table if not exists people (
  id text primary key,
  email text not null unique,
  name text,
  platform_admin boolean not null default false,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

create table if not exists space_members (
  space_id uuid not null references spaces (id),
  email text not null,
  person_id text references people (id),
  role text not null check (role in ('Owner', 'Member')),
  business_roles jsonb not null default '[]'::jsonb,
  status text not null check (status in ('INVITED', 'ACTIVE')),
  invited_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (space_id, email),
  check ((status = 'ACTIVE') = (person_id is not null))
);

create index if not exists space_members_person on space_members (person_id);
`;
