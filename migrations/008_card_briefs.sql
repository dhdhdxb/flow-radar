alter table signals add column if not exists summary_zh text;
alter table signals add column if not exists conclusion_zh text;

alter table opportunities add column if not exists summary text;
alter table opportunities add column if not exists conclusion text;

create index if not exists signals_brief_ready_idx
  on signals (theme, published_at desc)
  where summary_zh is not null and conclusion_zh is not null;
