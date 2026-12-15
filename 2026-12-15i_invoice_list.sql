-- =============================================================================
-- 2026-12-15i_invoice_list.sql
-- Receivables > All Invoices: the master list. Run BEFORE the j files and the JS.
--   peachtree_invoices   old Peachtree invoices (filled by the 2026-12-15j files)
--   invoice_list         one row per invoice: Workspace (INV-), Peachtree history,
--                        and Peachtree numbers typed in since the history was loaded
--   invoice_list_years   count and totals by year
-- Read only. Same access as Receivables (ar_can_view). Safe to re-run.
-- =============================================================================
begin;

create table if not exists public.peachtree_invoices (
  doc_number    text primary key,
  doc_date      date not null,
  client_id     uuid references public.clients(id) on delete set null,
  customer_name text,
  project_id    uuid references public.projects(id) on delete set null,
  job_number    text,
  customer_po   text,
  total         numeric(12,2) not null,
  paid_date     date,           -- last payment, only when paid in full
  paid_ref      text,
  load_batch    text
);
create index if not exists peachtree_invoices_date_idx on public.peachtree_invoices(doc_date);
create index if not exists tasks_peachtree_inv_idx on public.tasks(peachtree_inv) where peachtree_inv is not null;

alter table public.peachtree_invoices enable row level security;
drop policy if exists peachtree_invoices_select on public.peachtree_invoices;
create policy peachtree_invoices_select on public.peachtree_invoices for select to authenticated
  using ((select public.ar_can_view()));
revoke all on public.peachtree_invoices from anon, authenticated;
grant select on public.peachtree_invoices to authenticated;

drop view if exists public.invoice_list_years;
drop view if exists public.invoice_list;
create view public.invoice_list as
with pay as (
  select a.invoice_id, a.opening_item_id, sum(a.amount) as amt, max(a.applied_date) as dt,
         string_agg(distinct coalesce(r.reference, ci.doc_number), ', ') as ref
    from public.receipt_applications a
    left join public.customer_receipts r on r.id = a.receipt_id
    left join public.ar_opening_items ci on ci.id = a.credit_item_id
   where a.undone_at is null
   group by 1, 2
), opening as (
  select o.*, o.opening_balance - coalesce(p.amt, 0) as bal, p.dt, p.ref
    from public.ar_opening_items o left join pay p on p.opening_item_id = o.id
   where o.kind = 'invoice'
), typed as (   -- Peachtree numbers on tasks that are in neither list
  select t.peachtree_inv as num, min(t.billed_date) as dt, sum(coalesce(t.fixed_price, 0)) as total,
         (array_agg(t.project_id order by t.id))[1] as project_id
    from public.tasks t
   where t.peachtree_inv ~ '^[12][0-9]{4}$' and t.billed_date is not null
     and not exists (select 1 from public.peachtree_invoices h where h.doc_number = t.peachtree_inv)
     and not exists (select 1 from public.ar_opening_items o where o.kind = 'invoice' and o.doc_number = t.peachtree_inv)
   group by 1
), l as (
  select 'workspace'::text as source, i.id as invoice_id, null::uuid as opening_item_id, i.invoice_number as doc_number,
         i.invoice_date as doc_date, i.client_id, null::text as customer_name, i.project_id, null::text as job_number,
         i.customer_po, i.total,
         case when i.status = 'sent' then i.total - coalesce(p.amt, 0) else 0 end as balance,
         case when i.status <> 'sent' then 'void' when i.total - coalesce(p.amt, 0) <= 0 then 'paid'
              when coalesce(p.amt, 0) > 0 then 'partial' else 'open' end as status,
         p.dt as paid_date, p.ref as paid_ref, i.xero_invoice_id, i.xero_status, i.xero_push_error, i.pdf_path is not null as has_pdf
    from public.invoices i left join pay p on p.invoice_id = i.id
  union all
  select 'peachtree', null, o.id, h.doc_number, h.doc_date, coalesce(o.client_id, h.client_id), h.customer_name,
         coalesce(h.project_id, o.project_id), h.job_number, h.customer_po, h.total, coalesce(o.bal, 0),
         case when o.id is null or o.bal <= 0 then 'paid' when o.bal < h.total then 'partial' else 'open' end,
         case when o.id is null then h.paid_date else o.dt end, case when o.id is null then h.paid_ref else o.ref end,
         null, null, null, false
    from public.peachtree_invoices h left join opening o on o.doc_number = h.doc_number
  union all
  select 'peachtree', null, o.id, o.doc_number, o.doc_date, o.client_id, null, o.project_id, null, o.customer_po,
         o.original_amount, o.bal,
         case when o.bal <= 0 then 'paid' when o.bal < o.original_amount then 'partial' else 'open' end, o.dt, o.ref,
         null, null, null, false
    from opening o where not exists (select 1 from public.peachtree_invoices h where h.doc_number = o.doc_number)
  union all
  select 'peachtree', null, null, t.num, t.dt, pi.client_id, null, t.project_id, null, null, t.total, null, 'unknown',
         null, null, null, null, null, false
    from typed t left join public.project_info pi on pi.project_id = t.project_id
)
select l.source, l.invoice_id, l.opening_item_id, l.doc_number, l.doc_date, extract(year from l.doc_date)::int as year,
       l.client_id, coalesce(c.name, l.customer_name) as client_name, l.project_id, coalesce(l.job_number, pr.name) as job_number,
       l.customer_po, l.total, l.balance, l.status, l.paid_date, l.paid_ref,
       l.xero_invoice_id, l.xero_status, l.xero_push_error, l.has_pdf,
       lower(concat_ws(' ', l.doc_number, c.name, l.customer_name, coalesce(l.job_number, pr.name), l.customer_po, l.paid_ref)) as find
  from l
  left join public.clients c on c.id = l.client_id
  left join public.projects pr on pr.id = l.project_id
 where (select public.ar_can_view());

create view public.invoice_list_years as
select year, count(*)::int as n, sum(total) filter (where status <> 'void') as total, sum(coalesce(balance, 0)) as balance
  from public.invoice_list group by year;

revoke all on public.invoice_list, public.invoice_list_years from anon, authenticated;
grant select on public.invoice_list, public.invoice_list_years to authenticated;
commit;

select 'ready for the history load' as invoice_list;
