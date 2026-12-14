-- Test articles: ownership + Retained close-out (Dec 14, 2026)
-- owner: 'client' (default) or 'nu_labs' — our own stand/fixture that travels with a job.
-- status 'retained' (text column, no constraint) = NU Labs property closed out without shipping.
alter table public.test_articles
  add column if not exists owner text not null default 'client',
  add column if not exists retained_date date,
  add column if not exists retained_by text,
  add column if not exists retained_note text;

alter table public.test_articles drop constraint if exists test_articles_owner_check;
alter table public.test_articles
  add constraint test_articles_owner_check check (owner in ('client', 'nu_labs'));
