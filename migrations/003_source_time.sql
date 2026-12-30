alter table signals add column if not exists time_kind text not null default 'missing';

update signals
set time_kind = case
  when source_id in ('apple-top-free', 'apple-top-paid', 'github-trending') then 'snapshot'
  when published_at is null then 'missing'
  else 'source'
end;

update signals
set published_at = null,
    time_kind = 'snapshot'
where source_id in ('apple-top-free', 'apple-top-paid', 'github-trending');
