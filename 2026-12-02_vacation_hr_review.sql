-- =============================================================================
-- 2026-12-02_vacation_hr_review.sql
-- Vacation requests: two-step approval. HR reviews first, then the supervisor.
-- Run in the Supabase SQL Editor BEFORE pushing the JS change.
--
-- Status flow:
--   hr_review  new request, waiting on whoever holds "HR Review Time Off"
--   pending    HR approved (or no HR step applied), waiting on the supervisor
--   approved   supervisor approved; calendar block created
--   rejected   turned down at either step
-- Existing rows keep their status; anything already pending stays with the
-- supervisor.
-- =============================================================================

alter table public.vacation_requests
  add column if not exists hr_reviewed_by uuid,
  add column if not exists hr_reviewed_at timestamptz;

-- Replace any existing CHECK constraint on status, whatever it is named.
do $$
declare c record;
begin
  for c in
    select con.conname
    from pg_constraint con
    where con.conrelid = 'public.vacation_requests'::regclass
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%status%'
  loop
    execute format('alter table public.vacation_requests drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.vacation_requests add constraint vacation_requests_status_check
  check (status in ('hr_review','pending','approved','rejected'));

-- Who can do the HR step: app admin, or role has hr_review_time_off.
create or replace function public.can_hr_review_time_off()
returns boolean language sql stable security definer set search_path = public as $$
  select public.is_app_admin() or exists (
    select 1
    from public.employees e
    join public.permission_roles r on r.id = e.role_id
    where lower(e.email) = lower((select auth.jwt() ->> 'email'))
      and coalesce(e.is_active, true)
      and (r.capabilities ->> 'hr_review_time_off') = 'true'
  );
$$;

revoke execute on function public.can_hr_review_time_off() from public;
grant execute on function public.can_hr_review_time_off() to authenticated;

-- HR reviewers can see and act on every request. These are permissive, so they
-- add to whatever policies already exist rather than replacing them.
drop policy if exists vacation_requests_hr_select on public.vacation_requests;
drop policy if exists vacation_requests_hr_update on public.vacation_requests;

create policy vacation_requests_hr_select on public.vacation_requests
  for select to authenticated using ((select public.can_hr_review_time_off()));

create policy vacation_requests_hr_update on public.vacation_requests
  for update to authenticated
  using ((select public.can_hr_review_time_off()))
  with check ((select public.can_hr_review_time_off()));

-- Checks: paste these results back.
select status, count(*) from public.vacation_requests group by status;
select policyname, cmd, permissive, qual, with_check from pg_policies where tablename = 'vacation_requests';
