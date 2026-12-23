create table if not exists playbooks (
  id text primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);
