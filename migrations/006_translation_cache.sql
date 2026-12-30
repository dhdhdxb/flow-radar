create table if not exists translation_cache (
  source_hash text primary key,
  source_text text not null,
  zh_text text not null,
  updated_at timestamptz not null default now()
);
