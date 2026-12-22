-- =============================================================================
-- 2026-12-22_vacation_half_day.sql — half-day vacation requests
--
--   vacation_requests.half_day   null = full day(s), 'am' = morning, 'pm' = afternoon
--   A half day must be a single date.
--
-- Existing requests are not changed. Run BEFORE pushing the JS. Safe to re-run.
-- =============================================================================
begin;

alter table public.vacation_requests add column if not exists half_day text;

alter table public.vacation_requests drop constraint if exists vacation_requests_half_day_check;
alter table public.vacation_requests add constraint vacation_requests_half_day_check
  check (half_day is null or (half_day in ('am', 'pm') and start_date = end_date));

commit;

notify pgrst, 'reload schema';
