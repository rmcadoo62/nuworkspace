-- =============================================================================
-- 2026-12-18_send_after_paid.sql — release a procedure on a promised check
--
--   task_releases          one row per procedure sent before its invoice was paid:
--                          check number, promised date, note, who and when.
--   fn_promise_reminders() daily: if the check is 3+ days past the promised date and
--                          the invoice is still unpaid, tell Linda and Russ (once).
--   cron 'promise-reminders' 13:07 UTC = 8:07 am Eastern.
--
-- Reports are never released this way: they go out when nothing on the job is unpaid.
-- Logging the payment clears the tag as usual. Run BEFORE pushing the JS. Safe to re-run.
-- =============================================================================
begin;

create table if not exists public.task_releases (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null unique references public.tasks(id) on delete cascade,
  project_id  uuid not null references public.projects(id) on delete cascade,
  doc_number  text not null,                 -- the unpaid invoice, e.g. INV-0005 or a Peachtree number
  invoice_id  uuid references public.invoices(id) on delete set null,
  check_no    text,
  promised_on date not null,
  note        text,
  released_by uuid references public.employees(id) on delete set null default public.current_employee_id(),
  released_at timestamptz not null default now(),
  reminded_at timestamptz
);
create index if not exists task_releases_project_idx on public.task_releases(project_id);

alter table public.task_releases enable row level security;
drop policy if exists auth_only on public.task_releases;
create policy auth_only on public.task_releases for all to authenticated
  using ((select auth.uid()) is not null)
  with check ((select auth.uid()) is not null);
drop policy if exists private_project_guard on public.task_releases;
create policy private_project_guard on public.task_releases as restrictive for all to authenticated
  using (project_id in (select public.visible_project_ids()))
  with check (project_id in (select public.visible_project_ids()));
grant select, insert, update, delete on public.task_releases to authenticated;

-- Is this invoice still owed? Same sources as job_open_invoices().
create or replace function public.release_doc_unpaid(p_job uuid, p_doc text, p_inv uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from invoices i where i.status = 'sent'
                   and (i.id = p_inv or (p_inv is null and i.project_id = p_job and i.invoice_number = p_doc))
                   and i.total > coalesce((select sum(a.amount) from receipt_applications a where a.invoice_id = i.id and a.undone_at is null), 0))
      or exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.project_id = p_job and o.doc_number = p_doc
                   and o.opening_balance > coalesce((select sum(a.amount) from receipt_applications a where a.opening_item_id = o.id and a.undone_at is null), 0))
      or exists (select 1 from tasks t where t.project_id = p_job and t.status = 'billed' and t.peachtree_inv = p_doc
                   and p_doc ~ '^[12][0-9]{4}$' and t.billed_date >= date '2026-12-01'
                   and not exists (select 1 from peachtree_invoices h where h.doc_number = p_doc)
                   and not exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.doc_number = p_doc));
$$;
revoke all on function public.release_doc_unpaid(uuid, text, uuid) from public, anon, authenticated;

-- One notice per job + invoice, to Linda and Russ, the first day it is 3+ days late.
create or replace function public.fn_promise_reminders()
returns integer language plpgsql security definer set search_path = public as $$
declare
  v_today date := (now() at time zone 'America/New_York')::date;
  r record;
  n integer := 0;
begin
  for r in
    select x.project_id, x.doc_number, p.name as job,
           max(x.check_no) as check_no, min(x.promised_on) as promised_on,
           string_agg(t.name, ', ' order by t.task_num) as items, array_agg(x.id) as ids
      from task_releases x join projects p on p.id = x.project_id join tasks t on t.id = x.task_id
     where x.reminded_at is null and x.promised_on + 3 < v_today
       and public.release_doc_unpaid(x.project_id, x.doc_number, x.invoice_id)
     group by x.project_id, x.doc_number, p.name
  loop
    insert into chatter_notifs (employee_id, proj_id, from_name, from_initials, from_color, preview)
    select e.id, r.project_id, 'Receivables', '$', '#d04040',
           'Job ' || r.job || ': ' || r.doc_number || ' still unpaid. Check' || coalesce(' #' || nullif(trim(r.check_no), ''), '')
           || ' was promised ' || to_char(r.promised_on, 'FMMM/FMDD') || '. Sent on promise: ' || r.items
      from employees e
     where e.is_active is not false and lower(e.email) in ('ldanieli@nulabs.com', 'rmcadoo@nulabs.com');
    update task_releases set reminded_at = now() where id = any(r.ids);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.fn_promise_reminders() from public, anon, authenticated;

commit;

-- Daily at 8:07 am Eastern
select cron.unschedule('promise-reminders') where exists (select 1 from cron.job where jobname = 'promise-reminders');
select cron.schedule('promise-reminders', '7 13 * * *', $cron$ select public.fn_promise_reminders(); $cron$);

-- Check
select (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'task_releases') as columns_11,
       (select schedule from cron.job where jobname = 'promise-reminders') as daily_job;
