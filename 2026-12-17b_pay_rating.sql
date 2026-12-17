-- =============================================================================
-- 2026-12-17b_pay_rating.sql
-- How customers pay. Run BEFORE pushing the JS. Read only, safe to re-run.
--   terms_days            'Net 45' = 45; C.O.D. and Payment in Advance = 0
--   invoice_list          gets one more column at the end: due_date
--   client_pay_ratings()  green / yellow / red per customer
--   job_invoice_pay(job)  invoice, due and paid dates for a job's Invoicing tab
-- Anyone signed in can see these (Russ, Dec 17). Private jobs stay private.
-- Old Peachtree invoices have no terms of their own, so the customer's terms today
-- are used for them.
--
-- Rating = middle value of days past due on paid invoices:
--   green up to 7, yellow 8 to 21, red over 21. Last two years, or the last 10
--   invoices when fewer than 3 were paid in that time. Under 3 in all = no rating.
-- =============================================================================
begin;

create or replace function public.terms_days(p text) returns int
language sql immutable set search_path = public as $$
  select coalesce(substring(p from '[0-9]+')::int, 0)
$$;

create or replace view public.invoice_list with (security_invoker = true) as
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
       lower(concat_ws(' ', l.doc_number, c.name, l.customer_name, coalesce(l.job_number, pr.name), l.customer_po, l.paid_ref)) as find,
       coalesce(wi.due_date, oi.due_date, l.doc_date + public.terms_days(c.terms)) as due_date
  from l
  left join public.clients c on c.id = l.client_id
  left join public.projects pr on pr.id = l.project_id
  left join public.invoices wi on wi.id = l.invoice_id
  left join public.ar_opening_items oi on oi.id = l.opening_item_id
 where (select public.ar_can_view());

create or replace function public.client_pay_ratings()
returns table (client_id uuid, color text, n int, days int, late int, on_time int, since date)
language sql stable security definer set search_path = public as $$
  with w as (   -- paid with money; a credit says nothing about how they pay
    select a.invoice_id, a.opening_item_id, max(a.applied_date) as dt
      from receipt_applications a where a.undone_at is null
     group by 1, 2 having bool_or(a.receipt_id is not null)
  ), inv as (
    select h.client_id, h.doc_date, h.paid_date, h.doc_date + terms_days(c.terms) as due
      from peachtree_invoices h join clients c on c.id = h.client_id
     where h.total > 0 and h.paid_date is not null
       and not exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.doc_number = h.doc_number)
    union all
    select o.client_id, o.doc_date, w.dt, coalesce(o.due_date, o.doc_date + terms_days(c.terms))
      from ar_opening_items o join w on w.opening_item_id = o.id join clients c on c.id = o.client_id
     where o.kind = 'invoice' and o.paid_at is not null
    union all
    select i.client_id, i.invoice_date, w.dt, coalesce(i.due_date, i.invoice_date + terms_days(c.terms))
      from invoices i join w on w.invoice_id = i.id join clients c on c.id = i.client_id
     where i.status = 'sent' and i.paid_at is not null
  ), r as (
    select inv.*, row_number() over (partition by inv.client_id order by inv.paid_date desc, inv.doc_date desc) as rn,
           count(*) filter (where inv.paid_date >= current_date - 730) over (partition by inv.client_id) as recent
      from inv
  ), g as (
    select r.client_id, count(*)::int as n,
           percentile_cont(0.5) within group (order by greatest(r.paid_date - r.doc_date, 0)) as d,
           percentile_cont(0.5) within group (order by r.paid_date - r.due) as l,
           count(*) filter (where r.paid_date <= r.due)::int as ok, min(r.doc_date) as since
      from r
     where case when r.recent >= 3 then r.paid_date >= current_date - 730 else r.rn <= 10 end
     group by 1 having count(*) >= 3
  )
  select g.client_id, case when g.l <= 7 then 'green' when g.l <= 21 then 'yellow' else 'red' end,
         g.n, round(g.d)::int, round(g.l)::int, g.ok, g.since
    from g where auth.uid() is not null;
$$;

create or replace function public.job_invoice_pay(p_project uuid)
returns table (doc_number text, doc_date date, due_date date, paid_date date, status text)
language sql stable security definer set search_path = public as $$
  with docs as (
    select distinct t.peachtree_inv as num from tasks t
     where t.project_id = p_project and nullif(trim(t.peachtree_inv), '') is not null
       and auth.uid() is not null and p_project in (select visible_project_ids())
  ), pay as (
    select a.invoice_id, a.opening_item_id, sum(a.amount) as amt, max(a.applied_date) as dt
      from receipt_applications a where a.undone_at is null group by 1, 2
  )
  select i.invoice_number, i.invoice_date, coalesce(i.due_date, i.invoice_date + terms_days(c.terms)), p.dt,
         case when i.total - coalesce(p.amt, 0) <= 0 then 'paid' when coalesce(p.amt, 0) > 0 then 'partial' else 'open' end
    from docs join invoices i on i.invoice_number = docs.num and i.status = 'sent'
    left join clients c on c.id = i.client_id left join pay p on p.invoice_id = i.id
  union all
  select o.doc_number, o.doc_date, coalesce(o.due_date, o.doc_date + terms_days(c.terms)), p.dt,
         case when o.opening_balance - coalesce(p.amt, 0) <= 0 then 'paid'
              when o.opening_balance - coalesce(p.amt, 0) < o.original_amount then 'partial' else 'open' end
    from docs join ar_opening_items o on o.doc_number = docs.num and o.kind = 'invoice'
    left join clients c on c.id = o.client_id left join pay p on p.opening_item_id = o.id
  union all
  select h.doc_number, h.doc_date, h.doc_date + terms_days(c.terms), h.paid_date, 'paid'
    from docs join peachtree_invoices h on h.doc_number = docs.num
    left join clients c on c.id = h.client_id
   where not exists (select 1 from ar_opening_items o where o.kind = 'invoice' and o.doc_number = h.doc_number);
$$;

revoke all on function public.client_pay_ratings(), public.job_invoice_pay(uuid) from public, anon;
grant execute on function public.client_pay_ratings(), public.job_invoice_pay(uuid) to authenticated;
commit;

-- Should show about 135 green, 111 yellow, 81 red
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000000"}', false) is not null as ready;
select color, count(*) as customers from public.client_pay_ratings() group by 1 order by 1;
