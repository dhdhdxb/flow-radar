alter table signals add column if not exists grade text;

create table if not exists review_notes (
  viewer_id text not null,
  item_id text not null,
  note text not null default '',
  saved_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (viewer_id, item_id)
);
