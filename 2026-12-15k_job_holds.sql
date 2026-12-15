-- =============================================================================
-- 2026-12-15k_job_holds.sql
-- Job buttons: Hold Reports Until Paid, Bill When Complete. Run BEFORE the JS.
--   project_info.hold_reports        null = automatic (on when the customer is C.O.D.)
--   project_info.bill_when_complete
--   job_open_invoices()              unpaid invoices by job (INV- and Peachtree)
--   notice to Linda when a held procedure or report is paid for
-- Safe to re-run.
-- =============================================================================
begin;

alter table public.project_info add column if not exists hold_reports boolean;
alter table public.project_info add column if not exists bill_when_complete boolean not null default false;

-- Unpaid invoices by job. balance is null for a Peachtree number typed in since
-- the last load, where Workspace can't tell whether it was paid.
create or replace function public.job_open_invoices()
returns table (project_id uuid, doc_number text, doc_date date, total numeric, balance numeric, invoice_id uuid, terms text)
language sql stable security definer set search_path = public as $$
  with d as (
    select i.project_id, i.invoice_number, i.invoice_date, i.total,
           i.total - coalesce((select sum(a.amount) from receipt_applications a where a.invoice_id = i.id and a.undone_at is null), 0) as bal,
           i.id as invoice_id, i.terms
      from invoices i where i.status = 'sent'
    union all
    select o.project_id, o.doc_number, o.doc_date, o.original_amount,
           o.opening_balance - coalesce((select sum(a.amount) from receipt_applications a where a.opening_item_id = o.id and a.undone_at is null), 0),
           null, o.terms
      from ar_opening_items o where o.kind = 'invoice' and o.project_id is not null
    union all
    select t.project_id, t.peachtree_inv, min(t.billed_date), sum(coalesce(t.fixed_price, 0)), null, null, null
      from tasks t
     where t.status = 'billed' and t.peachtree_inv ~ '^[12][0-9]{4}$' and t.billed_date >= date '2026-12-01'
       and not exists (select 1 from peachtree_invoices h where h.doc_number = t.peachtree_inv)
       and not exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.doc_number = t.peachtree_inv)
     group by 1, 2
  )
  select d.project_id, d.invoice_number, d.invoice_date, d.total, d.bal, d.invoice_id, d.terms
    from d
   where (d.bal is null or d.bal > 0)
     and auth.uid() is not null
     and d.project_id in (select visible_project_ids())
   order by d.invoice_date, d.invoice_number;
$$;
revoke all on function public.job_open_invoices() from public, anon;
grant execute on function public.job_open_invoices() to authenticated;

-- When an invoice on a held job is paid in full, tell Linda what can now be sent:
-- a procedure when its own invoice is paid, reports when nothing on the job is unpaid.
-- Never stops a payment from being saved.
create or replace function public.fn_hold_reports_paid()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_job   uuid := new.project_id;
  v_num   text := coalesce(to_jsonb(new) ->> 'invoice_number', to_jsonb(new) ->> 'doc_number');
  v_hold  boolean;
  v_name  text;
  v_clear boolean;
  v_items text;
begin
  if v_job is null then return null; end if;
  select coalesce(pi.hold_reports, c.terms ~* '^c\.?o\.?d', false), p.name into v_hold, v_name
    from projects p left join project_info pi on pi.project_id = p.id left join clients c on c.id = pi.client_id
   where p.id = v_job;
  if not coalesce(v_hold, false) then return null; end if;

  v_clear := not (
       exists (select 1 from invoices i where i.project_id = v_job and i.status = 'sent'
                and i.total > coalesce((select sum(a.amount) from receipt_applications a where a.invoice_id = i.id and a.undone_at is null), 0))
    or exists (select 1 from ar_opening_items o where o.project_id = v_job and o.kind = 'invoice'
                and o.opening_balance > coalesce((select sum(a.amount) from receipt_applications a where a.opening_item_id = o.id and a.undone_at is null), 0))
    or exists (select 1 from tasks t where t.project_id = v_job and t.status = 'billed' and t.peachtree_inv ~ '^[12][0-9]{4}$'
                and t.billed_date >= date '2026-12-01'
                and not exists (select 1 from peachtree_invoices h where h.doc_number = t.peachtree_inv)
                and not exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.doc_number = t.peachtree_inv)));

  select string_agg(t.name, ', ' order by t.task_num) into v_items
    from tasks t
   where t.project_id = v_job and t.status = 'billed' and coalesce(t.revenue_type, '') <> 'nocharge'
     and ((t.sales_category in ('42', '44') and t.peachtree_inv = v_num)
       or (t.sales_category in ('41', '43') and v_clear and nullif(trim(t.peachtree_inv), '') is not null));
  if v_items is null then return null; end if;

  insert into chatter_notifs (employee_id, proj_id, from_name, from_initials, from_color, preview)
  select e.id, v_job, 'Receivables', '$', '#2e9e62', 'Job ' || v_name || ': ' || v_num || ' is paid. OK to send: ' || v_items
    from employees e
   where e.is_active is not false and lower(e.email) = 'ldanieli@nulabs.com';   -- Linda only, for now (Russ, Dec 15)
  return null;
exception when others then
  raise warning 'hold reports notice failed: %', sqlerrm;
  return null;
end $$;

drop trigger if exists trg_hold_reports_paid on public.invoices;
create trigger trg_hold_reports_paid after update of paid_at on public.invoices
  for each row when (old.paid_at is null and new.paid_at is not null) execute function public.fn_hold_reports_paid();
drop trigger if exists trg_hold_reports_paid on public.ar_opening_items;
create trigger trg_hold_reports_paid after update of paid_at on public.ar_opening_items
  for each row when (old.paid_at is null and new.paid_at is not null) execute function public.fn_hold_reports_paid();

-- Log both buttons on the job's Activity
update public.audit_config
   set config = jsonb_set(config, '{projects}', (config -> 'projects') ||
         (select coalesce(jsonb_agg(f), '[]'::jsonb) from unnest(array['hold_reports', 'bill_when_complete']) f
           where not (config -> 'projects') ? f))
 where id = 1 and config ? 'projects';
commit;

-- Check: jobs where Hold Reports Until Paid will be on by itself
select p.name as job, c.name as customer, pi.status
  from public.project_info pi join public.projects p on p.id = pi.project_id join public.clients c on c.id = pi.client_id
 where coalesce(pi.hold_reports, c.terms ~* '^c\.?o\.?d') and pi.status not in ('closed', 'cancelled')
 order by 1;
