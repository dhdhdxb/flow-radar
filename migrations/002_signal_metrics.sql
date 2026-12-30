alter table signals add column if not exists theme text not null default 'invest';
alter table signals add column if not exists metrics jsonb not null default '[]'::jsonb;
alter table signals add column if not exists credibility text not null default '主流媒体';
alter table signals add column if not exists rank integer;

create index if not exists signals_theme_published_idx on signals (theme, published_at desc);

create table if not exists leaderboards (
  id text primary key,
  title text not null,
  source_label text not null,
  fetched_at timestamptz not null default now(),
  items jsonb not null default '[]'::jsonb
);
