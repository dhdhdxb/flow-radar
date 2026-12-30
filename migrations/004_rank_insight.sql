alter table signals add column if not exists sectors jsonb not null default '[]'::jsonb;
alter table signals add column if not exists resonance boolean not null default false;
alter table signals add column if not exists rank_delta integer;
alter table signals add column if not exists rank_state text;

create table if not exists chart_snapshots (
  id serial primary key,
  chart_id text not null,
  captured_at timestamptz not null default now(),
  items jsonb not null default '[]'::jsonb
);

create index if not exists chart_snapshots_chart_time_idx
  on chart_snapshots (chart_id, captured_at desc);

create table if not exists opportunities (
  id text primary key,
  title text not null,
  product text not null,
  trend text not null,
  idea text not null,
  metrics jsonb not null default '[]'::jsonb,
  source_label text not null default '',
  url text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists saved_marks (
  viewer_key text not null,
  item_id text not null,
  saved_at timestamptz not null default now(),
  primary key (viewer_key, item_id)
);
