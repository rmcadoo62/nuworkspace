-- =============================================================================
-- 2026-12-15c_receivables.sql
-- Receivables page: aged A/R + Receive Money on one screen (agreed Dec 15, 2026)
-- Run in the Supabase SQL Editor BEFORE the receivables JS. Safe to re-run.
-- Nothing visible changes and no money is loaded by this file.
--   1. ar_opening_items      open Peachtree invoices / credits (loaded separately)
--   2. customer_receipts     one row per check / wire
--   3. receipt_applications  what each check (or credit) paid
--   4. ar_notes              Linda's dated follow-up notes
--   5. ar_open_items (view)  the aging list: INV- invoices + Peachtree + credits
--   6. receive_money / apply_credit / undo_receipt / undo_credit
--   7. void_invoice          also refuses an invoice with money on it
-- New permission: record_payments
-- =============================================================================
begin;

-- Who may see receivables
create or replace function public.ar_can_view()
returns boolean language sql stable security definer set search_path = public as $$
  select has_capability('record_payments') or has_capability('create_invoices')
      or has_capability('view_billing') or is_app_admin();
$$;

-- 1. Opening A/R from Peachtree -----------------------------------------------
create table if not exists public.ar_opening_items (
  id              uuid primary key default gen_random_uuid(),
  client_id       uuid not null references public.clients(id),
  kind            text not null check (kind in ('invoice','credit')),
  doc_number      text not null,                  -- 23xxx, or the prepayment reference
  doc_date        date not null,
  due_date        date,
  terms           text,
  customer_po     text,
  original_amount numeric(12,2) not null check (original_amount > 0),
  opening_balance numeric(12,2) not null check (opening_balance > 0),  -- always positive; kind says which way
  memo            text,
  load_batch      text not null,                  -- 'trial' in December, 'final' in January
  paid_at         date,
  xero_invoice_id text,
  created_at      timestamptz not null default now(),
  unique (client_id, kind, doc_number)
);

-- 2. Money received -----------------------------------------------------------
create table if not exists public.customer_receipts (
  id                  uuid primary key default gen_random_uuid(),
  request_id          uuid not null unique,       -- from the browser: a double click can't post twice
  client_id           uuid not null references public.clients(id),
  method              text not null check (method in ('check','wire')),
  reference           text,
  received_date       date not null,
  amount              numeric(12,2) not null check (amount > 0),
  notes               text,
  status              text not null default 'posted' check (status in ('posted','undone')),
  undone_at           timestamptz,
  undone_by           uuid,
  undo_reason         text,
  xero_status         text not null default 'pending'
                      check (xero_status in ('pending','posted','removed','skip')),  -- skip = before xero_push_from
  xero_id             text,
  xero_overpayment_id text,
  xero_error          text,
  xero_pushed_at      timestamptz,
  created_by          uuid,
  created_by_email    text,
  created_at          timestamptz not null default now()
);
create index if not exists customer_receipts_client_idx on public.customer_receipts (client_id);
create index if not exists customer_receipts_date_idx   on public.customer_receipts (received_date);

-- 3. What it paid -------------------------------------------------------------
-- Source: a receipt, or an opening credit. Target: an INV- invoice, or a Peachtree invoice.
create table if not exists public.receipt_applications (
  id               uuid primary key default gen_random_uuid(),
  receipt_id       uuid references public.customer_receipts(id),
  credit_item_id   uuid references public.ar_opening_items(id),
  from_credit      boolean not null default false,   -- applied later from money on account
  invoice_id       uuid references public.invoices(id),
  opening_item_id  uuid references public.ar_opening_items(id),
  amount           numeric(12,2) not null check (amount > 0),
  applied_date     date not null,
  undone_at        timestamptz,
  undone_by        uuid,
  undo_reason      text,
  xero_status      text not null default 'pending'
                   check (xero_status in ('pending','posted','removed','skip')),
  xero_id          text,
  xero_error       text,
  created_by       uuid,
  created_by_email text,
  created_at       timestamptz not null default now(),
  check (num_nonnulls(receipt_id, credit_item_id) = 1),
  check (num_nonnulls(invoice_id, opening_item_id) = 1)
);
create index if not exists receipt_applications_receipt_idx on public.receipt_applications (receipt_id);
create index if not exists receipt_applications_credit_idx  on public.receipt_applications (credit_item_id);
create index if not exists receipt_applications_invoice_idx on public.receipt_applications (invoice_id);
create index if not exists receipt_applications_opening_idx on public.receipt_applications (opening_item_id);

-- 4. Follow-up notes ----------------------------------------------------------
create table if not exists public.ar_notes (
  id               uuid primary key default gen_random_uuid(),
  client_id        uuid not null references public.clients(id),
  invoice_id       uuid references public.invoices(id),
  opening_item_id  uuid references public.ar_opening_items(id) on delete cascade,
  kind             text not null default 'note' check (kind in ('note','email','call','promise')),
  note             text not null check (btrim(note) <> ''),
  note_date        date not null default ((now() at time zone 'America/New_York')::date),
  created_by       uuid default auth.uid(),
  created_by_email text default lower(auth.jwt() ->> 'email'),
  created_at       timestamptz not null default now(),
  check (num_nonnulls(invoice_id, opening_item_id) <= 1)
);
create index if not exists ar_notes_client_idx on public.ar_notes (client_id);

-- Security: read for billing people; money is written only by the functions below
alter table public.ar_opening_items     enable row level security;
alter table public.customer_receipts    enable row level security;
alter table public.receipt_applications enable row level security;
alter table public.ar_notes             enable row level security;

drop policy if exists ar_opening_items_select     on public.ar_opening_items;
drop policy if exists customer_receipts_select    on public.customer_receipts;
drop policy if exists receipt_applications_select on public.receipt_applications;
drop policy if exists ar_notes_select on public.ar_notes;
drop policy if exists ar_notes_insert on public.ar_notes;
drop policy if exists ar_notes_delete on public.ar_notes;
create policy ar_opening_items_select     on public.ar_opening_items     for select to authenticated using ((select ar_can_view()));
create policy customer_receipts_select    on public.customer_receipts    for select to authenticated using ((select ar_can_view()));
create policy receipt_applications_select on public.receipt_applications for select to authenticated using ((select ar_can_view()));
create policy ar_notes_select on public.ar_notes for select to authenticated using ((select ar_can_view()));
create policy ar_notes_insert on public.ar_notes for insert to authenticated
  with check ((select ar_can_view()) and created_by = (select auth.uid()));
create policy ar_notes_delete on public.ar_notes for delete to authenticated
  using (created_by = (select auth.uid()) or (select is_app_admin()));

revoke all on public.ar_opening_items, public.customer_receipts, public.receipt_applications, public.ar_notes from anon, authenticated;
grant select on public.ar_opening_items, public.customer_receipts, public.receipt_applications to authenticated;
grant select, insert, delete on public.ar_notes to authenticated;
grant all on public.ar_opening_items, public.customer_receipts, public.receipt_applications, public.ar_notes to service_role;

-- 5. The aging list -----------------------------------------------------------
-- Balances are always worked out from the payments, never from a stored number.
-- Credits and money on account come out negative.
create or replace view public.ar_open_items with (security_invoker = true) as
with app as (
  select * from receipt_applications where undone_at is null
), items as (
  select 'invoice'::text as item_type, i.id as item_id, i.client_id, i.invoice_number as doc_number,
         i.project_id, i.customer_po, i.invoice_date as doc_date, i.due_date, i.terms,
         null::text as memo, i.total as original_amount,
         i.total - coalesce((select sum(a.amount) from app a where a.invoice_id = i.id), 0) as balance
    from invoices i
   where i.status = 'sent'
  union all
  select 'opening', o.id, o.client_id, o.doc_number, null, o.customer_po, o.doc_date, o.due_date, o.terms,
         o.memo, o.original_amount,
         o.opening_balance - coalesce((select sum(a.amount) from app a where a.opening_item_id = o.id), 0)
    from ar_opening_items o
   where o.kind = 'invoice'
  union all
  select 'opening_credit', o.id, o.client_id, o.doc_number, null, o.customer_po, o.doc_date, null, null,
         o.memo, -o.original_amount,
         -(o.opening_balance - coalesce((select sum(a.amount) from app a where a.credit_item_id = o.id), 0))
    from ar_opening_items o
   where o.kind = 'credit'
  union all
  select 'on_account', r.id, r.client_id, coalesce(r.reference, 'On account'), null, null, r.received_date, null, null,
         r.notes, -r.amount,
         -(r.amount - coalesce((select sum(a.amount) from app a where a.receipt_id = r.id), 0))
    from customer_receipts r
   where r.status = 'posted'
)
select it.*, c.name as client_name, c.phone as client_phone, c.peachtree_customer_id, p.name as job_number
  from items it
  left join clients  c on c.id = it.client_id
  left join projects p on p.id = it.project_id
 where it.balance <> 0 and (select ar_can_view());

revoke all on public.ar_open_items from anon, authenticated;
grant select on public.ar_open_items to authenticated, service_role;

-- 6. Functions ----------------------------------------------------------------
-- Internal: apply one source to a list of invoices, and mark the paid ones Paid.
create or replace function public.ar_apply_lines(
  p_client uuid, p_receipt uuid, p_credit uuid, p_from_credit boolean,
  p_date date, p_xero text, p_lines jsonb)
returns numeric language plpgsql security definer set search_path = public as $$
declare
  l       record;
  v_inv   invoices%rowtype;
  v_op    ar_opening_items%rowtype;
  v_bal   numeric;
  v_sum   numeric := 0;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' then raise exception 'No invoices were sent.'; end if;
  -- Sorted, so two people paying the same invoices can't lock each other up
  for l in
    select x->>'item_type' as t, (x->>'item_id')::uuid as id, (x->>'amount')::numeric as amt
      from jsonb_array_elements(p_lines) x order by 1, 2
  loop
    if l.amt is null or l.amt <= 0 or l.amt <> round(l.amt, 2) then
      raise exception 'Each payment amount must be more than zero, in dollars and cents.';
    end if;
    if l.t = 'invoice' then
      select * into v_inv from invoices where id = l.id for update;
      if not found or v_inv.client_id is distinct from p_client
         or not exists (select 1 from visible_project_ids() v where v = v_inv.project_id) then
        raise exception 'That invoice does not belong to this customer.';
      end if;
      if v_inv.status <> 'sent' then raise exception '% is not an open invoice.', v_inv.invoice_number; end if;
      select v_inv.total - coalesce(sum(amount), 0) into v_bal
        from receipt_applications where invoice_id = l.id and undone_at is null;
      if l.amt > v_bal then
        raise exception '% has only $% left to pay.', v_inv.invoice_number, to_char(v_bal, 'FM999,999,990.00');
      end if;
      insert into receipt_applications (receipt_id, credit_item_id, from_credit, invoice_id, amount, applied_date, xero_status, created_by, created_by_email)
      values (p_receipt, p_credit, p_from_credit, l.id, l.amt, p_date, p_xero, auth.uid(), lower(auth.jwt() ->> 'email'));
      update invoices set amount_due = v_bal - l.amt,
                          paid_at = case when v_bal = l.amt then p_date else null end
       where id = l.id;
    elsif l.t = 'opening' then
      select * into v_op from ar_opening_items where id = l.id and kind = 'invoice' for update;
      if not found or v_op.client_id <> p_client then
        raise exception 'That invoice does not belong to this customer.';
      end if;
      select v_op.opening_balance - coalesce(sum(amount), 0) into v_bal
        from receipt_applications where opening_item_id = l.id and undone_at is null;
      if l.amt > v_bal then
        raise exception '% has only $% left to pay.', v_op.doc_number, to_char(v_bal, 'FM999,999,990.00');
      end if;
      insert into receipt_applications (receipt_id, credit_item_id, from_credit, opening_item_id, amount, applied_date, xero_status, created_by, created_by_email)
      values (p_receipt, p_credit, p_from_credit, l.id, l.amt, p_date, p_xero, auth.uid(), lower(auth.jwt() ->> 'email'));
      update ar_opening_items set paid_at = case when v_bal = l.amt then p_date else null end where id = l.id;
    else
      raise exception 'Unknown invoice type.';
    end if;
    v_sum := v_sum + l.amt;
  end loop;
  return v_sum;
end $$;

-- Internal: after an undo, put the invoice back to open.
create or replace function public.ar_reopen(p_invoice uuid, p_opening uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if p_invoice is not null then
    update invoices i set paid_at = null,
           amount_due = i.total - coalesce((select sum(a.amount) from receipt_applications a
                                             where a.invoice_id = i.id and a.undone_at is null), 0)
     where i.id = p_invoice;
  end if;
  if p_opening is not null then
    update ar_opening_items set paid_at = null where id = p_opening;
  end if;
end $$;

-- Receive Money
-- p: request_id, client_id, method, reference, received_date, amount, on_account (true/false),
--    notes, lines [{item_type:'invoice'|'opening', item_id, amount}]
create or replace function public.receive_money(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_req    uuid := nullif(p->>'request_id','')::uuid;
  v_client uuid := nullif(p->>'client_id','')::uuid;
  v_method text := p->>'method';
  v_ref    text := nullif(btrim(coalesce(p->>'reference','')), '');
  v_date   date := nullif(p->>'received_date','')::date;
  v_amt    numeric := nullif(p->>'amount','')::numeric;
  v_today  date := (now() at time zone 'America/New_York')::date;
  v_id     uuid;
  v_sum    numeric;
  v_xero   text;
begin
  if not (has_capability('record_payments') or is_app_admin()) then
    raise exception 'You need the Receive Money permission.';
  end if;
  if v_req is null then raise exception 'request_id is missing.'; end if;
  if v_client is null then raise exception 'Pick a customer.'; end if;
  perform 1 from clients where id = v_client for update;   -- one receipt at a time per customer
  if not found then raise exception 'Customer not found.'; end if;

  select id into v_id from customer_receipts where request_id = v_req;
  if found then return jsonb_build_object('id', v_id, 'already_saved', true); end if;

  if v_method is null or v_method not in ('check','wire') then raise exception 'Pick Check or Wire.'; end if;
  if v_method = 'check' and v_ref is null then raise exception 'Enter the check number.'; end if;
  if v_date is null then raise exception 'Enter the date received.'; end if;
  if v_date > v_today then raise exception 'The date received is in the future.'; end if;
  if v_amt is null or v_amt <= 0 or v_amt <> round(v_amt, 2) then raise exception 'Enter the amount received.'; end if;
  if v_method = 'check' and exists (select 1 from customer_receipts
       where client_id = v_client and method = 'check' and lower(reference) = lower(v_ref) and status = 'posted') then
    raise exception 'Check % from this customer is already logged.', v_ref;
  end if;

  select case when v_date < s.xero_push_from then 'skip' else 'pending' end into v_xero
    from invoice_settings s where s.id = 1;

  insert into customer_receipts (request_id, client_id, method, reference, received_date, amount, notes,
                                 xero_status, created_by, created_by_email)
  values (v_req, v_client, v_method, v_ref, v_date, v_amt, nullif(btrim(coalesce(p->>'notes','')), ''),
          coalesce(v_xero, 'pending'), auth.uid(), lower(auth.jwt() ->> 'email'))
  returning id into v_id;

  v_sum := ar_apply_lines(v_client, v_id, null, false, v_date, coalesce(v_xero, 'pending'), coalesce(p->'lines', '[]'::jsonb));
  if v_sum > v_amt then
    raise exception 'The invoices add up to more than the money received.';
  end if;
  if v_sum < v_amt and not coalesce((p->>'on_account')::boolean, false) then
    raise exception '$% is not applied to an invoice.', to_char(v_amt - v_sum, 'FM999,999,990.00');
  end if;
  return jsonb_build_object('id', v_id, 'applied', v_sum, 'on_account', v_amt - v_sum);
end $$;

-- Apply money on account, or an opening credit
-- p: source_type 'on_account'|'opening_credit', source_id, lines [...]
create or replace function public.apply_credit(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_type   text := p->>'source_type';
  v_src    uuid := nullif(p->>'source_id','')::uuid;
  v_today  date := (now() at time zone 'America/New_York')::date;
  v_client uuid;
  v_left   numeric;
  v_sum    numeric;
  v_xero   text;
begin
  if not (has_capability('record_payments') or is_app_admin()) then
    raise exception 'You need the Receive Money permission.';
  end if;
  select case when v_today < s.xero_push_from then 'skip' else 'pending' end into v_xero
    from invoice_settings s where s.id = 1;

  if v_type = 'on_account' then
    select client_id, amount into v_client, v_left from customer_receipts where id = v_src and status = 'posted' for update;
    if not found then raise exception 'Credit not found.'; end if;
    select v_left - coalesce(sum(amount), 0) into v_left from receipt_applications where receipt_id = v_src and undone_at is null;
    v_sum := ar_apply_lines(v_client, v_src, null, true, v_today, coalesce(v_xero, 'pending'), p->'lines');
  elsif v_type = 'opening_credit' then
    select client_id, opening_balance into v_client, v_left from ar_opening_items where id = v_src and kind = 'credit' for update;
    if not found then raise exception 'Credit not found.'; end if;
    select v_left - coalesce(sum(amount), 0) into v_left from receipt_applications where credit_item_id = v_src and undone_at is null;
    v_sum := ar_apply_lines(v_client, null, v_src, true, v_today, coalesce(v_xero, 'pending'), p->'lines');
  else
    raise exception 'Unknown credit type.';
  end if;
  if v_sum = 0 then raise exception 'Check the invoices to pay.'; end if;
  if v_sum > v_left then
    raise exception 'Only $% of credit is left.', to_char(v_left, 'FM999,999,990.00');
  end if;
  return jsonb_build_object('applied', v_sum, 'left', v_left - v_sum);
end $$;

-- Undo a whole check / wire. Once it is in Xero it has to be removed there first.
create or replace function public.undo_receipt(p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_r customer_receipts%rowtype; a record;
begin
  if not (has_capability('record_payments') or is_app_admin()) then
    raise exception 'You need the Receive Money permission.';
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then raise exception 'Give a reason for the undo.'; end if;
  select * into v_r from customer_receipts where id = p_id for update;
  if not found then raise exception 'Receipt not found.'; end if;
  if v_r.status = 'undone' then raise exception 'That receipt was already undone.'; end if;
  if v_r.xero_status = 'posted'
     or exists (select 1 from receipt_applications where receipt_id = p_id and undone_at is null and xero_status = 'posted') then
    raise exception 'That receipt is in Xero and not removed there yet.';
  end if;
  for a in update receipt_applications
              set undone_at = now(), undone_by = auth.uid(), undo_reason = btrim(p_reason)
            where receipt_id = p_id and undone_at is null
        returning invoice_id, opening_item_id
  loop perform ar_reopen(a.invoice_id, a.opening_item_id); end loop;
  update customer_receipts set status = 'undone', undone_at = now(), undone_by = auth.uid(), undo_reason = btrim(p_reason)
   where id = p_id;
  return jsonb_build_object('id', p_id, 'amount', v_r.amount);
end $$;

-- Undo one use of a credit (the money goes back on account)
create or replace function public.undo_credit(p_application_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_a receipt_applications%rowtype;
begin
  if not (has_capability('record_payments') or is_app_admin()) then
    raise exception 'You need the Receive Money permission.';
  end if;
  if nullif(btrim(coalesce(p_reason,'')), '') is null then raise exception 'Give a reason for the undo.'; end if;
  select * into v_a from receipt_applications where id = p_application_id for update;
  if not found or not v_a.from_credit then raise exception 'Applied credit not found.'; end if;
  if v_a.undone_at is not null then raise exception 'That was already undone.'; end if;
  if v_a.xero_status = 'posted' then raise exception 'That credit is in Xero and not removed there yet.'; end if;
  update receipt_applications set undone_at = now(), undone_by = auth.uid(), undo_reason = btrim(p_reason) where id = v_a.id;
  perform ar_reopen(v_a.invoice_id, v_a.opening_item_id);
  return jsonb_build_object('id', v_a.id, 'amount', v_a.amount);
end $$;

-- 7. A void is refused once money is on the invoice (otherwise unchanged) ------
create or replace function public.void_invoice(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv   invoices%rowtype;
  v_tasks integer;
  v_today date := (now() at time zone 'America/New_York')::date;
begin
  if not (has_capability('void_invoices') or is_app_admin()) then
    raise exception 'You need the Undo / Void Invoices permission.';
  end if;
  if nullif(trim(coalesce(p_reason,'')), '') is null then
    raise exception 'Give a reason for the void.';
  end if;

  select * into v_inv from invoices where id = p_id for update;
  if not found or not exists (select 1 from visible_project_ids() v where v = v_inv.project_id) then
    raise exception 'Invoice not found.';
  end if;
  if v_inv.status = 'voided' then
    raise exception '% is already void.', v_inv.invoice_number;
  end if;
  if v_inv.status <> 'sent' then
    raise exception '% has not been sent.', v_inv.invoice_number;
  end if;
  if date_trunc('month', v_inv.invoice_date) <> date_trunc('month', v_today) then
    raise exception '% is from an earlier month — use a credit memo instead of a void.', v_inv.invoice_number;
  end if;
  if v_inv.paid_at is not null
     or exists (select 1 from receipt_applications a where a.invoice_id = p_id and a.undone_at is null)
     or (v_inv.amount_due is not null and v_inv.amount_due < v_inv.total and coalesce(v_inv.xero_status,'') <> 'VOIDED') then
    raise exception '% has a payment on it — it can''t be voided.', v_inv.invoice_number;
  end if;
  if v_inv.xero_invoice_id is not null and coalesce(v_inv.xero_status,'') <> 'VOIDED' then
    raise exception '% is in Xero and not voided there yet.', v_inv.invoice_number;
  end if;

  update tasks
     set invoice_id    = null,
         status        = 'complete',
         billed_date   = null,
         peachtree_inv = case when peachtree_inv = v_inv.invoice_number then null else peachtree_inv end
   where invoice_id = p_id;
  get diagnostics v_tasks = row_count;

  update invoices
     set status = 'voided', voided_at = now(), voided_by = auth.uid(),
         void_reason = trim(p_reason), updated_at = now()
   where id = p_id;

  return jsonb_build_object('invoice_number', v_inv.invoice_number,
                            'project_id', v_inv.project_id, 'tasks', v_tasks);
end;
$$;

-- Internal helpers can't be called from the browser; the rest need a sign-in
revoke all on function public.ar_apply_lines(uuid,uuid,uuid,boolean,date,text,jsonb) from public, anon, authenticated;
revoke all on function public.ar_reopen(uuid,uuid)      from public, anon, authenticated;
revoke all on function public.ar_can_view()             from public, anon;
revoke all on function public.receive_money(jsonb)      from public, anon;
revoke all on function public.apply_credit(jsonb)       from public, anon;
revoke all on function public.undo_receipt(uuid,text)   from public, anon;
revoke all on function public.undo_credit(uuid,text)    from public, anon;
revoke all on function public.void_invoice(uuid,text)   from public, anon;
grant execute on function public.ar_can_view(), public.receive_money(jsonb), public.apply_credit(jsonb),
  public.undo_receipt(uuid,text), public.undo_credit(uuid,text), public.void_invoice(uuid,text) to authenticated;

commit;

-- Check: expect 4 tables, 7 functions, 0 receipts
select (select count(*) from information_schema.tables where table_schema='public'
          and table_name in ('ar_opening_items','customer_receipts','receipt_applications','ar_notes')) as tables_4,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public'
          and proname in ('ar_can_view','ar_apply_lines','ar_reopen','receive_money','apply_credit','undo_receipt','undo_credit')) as functions_7,
       (select count(*) from customer_receipts) as receipts_0;
