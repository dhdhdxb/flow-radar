create table if not exists sources (
  id text primary key,
  name text not null,
  url text not null,
  kind text not null,
  track_hint text not null default 'mixed',
  builtin boolean not null default false,
  enabled boolean not null default true,
  last_fetch_at timestamptz,
  last_status text,
  last_error text,
  last_item_count integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists signals (
  id text primary key,
  url text not null,
  url_norm text not null unique,
  title text not null,
  title_zh text,
  title_norm text not null,
  excerpt text,
  excerpt_zh text,
  source_id text,
  source_name text not null,
  track text not null,
  severity text not null,
  angle text not null,
  heat_score integer not null default 0,
  engagement integer not null default 0,
  published_at timestamptz,
  fetched_at timestamptz not null default now()
);

create index if not exists signals_track_published_idx on signals (track, published_at desc);
create index if not exists signals_severity_idx on signals (severity);
create index if not exists signals_fetched_idx on signals (fetched_at desc);
create index if not exists signals_title_norm_idx on signals (title_norm);
create index if not exists signals_heat_idx on signals (heat_score desc);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

create table if not exists sync_runs (
  id serial primary key,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  status text,
  new_count integer not null default 0,
  total_fetched integer not null default 0,
  error text
);

create table if not exists notification_log (
  id serial primary key,
  sent_at timestamptz not null default now(),
  channel text,
  ok boolean,
  detail text
);
