-- Read paths filter by theme, source, grade, and recency.
-- Production uses Postgres; local preview uses PGlite. Neither is SQLite,
-- so these indexes are the read-speed equivalent of a WAL-backed lookup.
create index if not exists signals_source_published_idx
  on signals (source_id, published_at desc);

create index if not exists signals_theme_source_published_idx
  on signals (theme, source_id, published_at desc);

create index if not exists signals_grade_published_idx
  on signals (grade, published_at desc);

create index if not exists signals_theme_grade_published_idx
  on signals (theme, grade, published_at desc);

create index if not exists signals_pending_title_idx
  on signals (fetched_at desc)
  where title_zh is null;

create index if not exists opportunities_updated_idx
  on opportunities (updated_at desc);
