-- Invoicing Phase 3a — create & send (Dec 14, 2026)
-- December pilot: Workspace invoices can be created and emailed; nothing is pushed
-- to Xero before invoice_settings.xero_push_from (Jan 1, 2027).
-- Safe to re-run. invoices / invoice_lines were empty when written (checked Dec 14).

-- 1. Invoice number is assigned by issue_invoice() at Send (gapless counter),
--    not by a sequence default on insert.
alter table public.invoices alter column invoice_number drop default;

-- 2. New invoice fields
alter table public.invoices
  add column if not exists due_date      date,
  add column if not exists sent_to       text,   -- addresses it went to, ";"-separated
  add column if not exists email_subject text,
  add column if not exists pdf_path      text,   -- storage path in bucket 'invoices'
  add column if not exists emailed_at    timestamptz,
  add column if not exists email_error   text;   -- set if the email step failed (Resend offered)

-- Portals (Exostar, Coupa, ...) besides WAWF
alter table public.invoices drop constraint if exists invoices_sent_method_check;
alter table public.invoices
  add constraint invoices_sent_method_check check (sent_method in ('email','wawf','portal'));

-- 3. Client terms (shared clients table — tell Jordan). Peachtree terms load later.
alter table public.clients
  add column if not exists terms text not null default 'Net 30';

-- 4. Invoice settings — one company-wide row (not tied to who is logged in)
create table if not exists public.invoice_settings (
  id              integer primary key default 1 check (id = 1),
  from_name       text not null default 'Linda Danieli',
  from_email      text not null default 'ldanieli@mail.nulabs.com',
  reply_to        text not null default 'ldanieli@nulabs.com',
  bcc             text          default 'ldanieli@nulabs.com',
  subject_with_po text not null default 'PO {po} · Invoice {inv}',
  subject_no_po   text not null default 'NU Labs Invoice {inv}',
  body            text not null default 'Please see the attached invoice for work recently performed. Please process accordingly. Thank you for your business.',
  signature       text not null default E'Linda Danieli\nNU Laboratories, Inc.\nldanieli@nulabs.com',
  footer          text not null default 'Payment due by {due}. Thank you for your business. Questions: ldanieli@nulabs.com',
  xero_push_from  date not null default date '2027-01-01',
  next_number     integer not null default 1,
  updated_at      timestamptz not null default now()
);
insert into public.invoice_settings (id) values (1) on conflict (id) do nothing;

alter table public.invoice_settings enable row level security;
drop policy if exists invoice_settings_select on public.invoice_settings;
create policy invoice_settings_select on public.invoice_settings
  for select to authenticated using (true);
drop policy if exists invoice_settings_update on public.invoice_settings;
create policy invoice_settings_update on public.invoice_settings
  for update to authenticated
  using (has_capability('create_invoices') or is_app_admin())
  with check (has_capability('create_invoices') or is_app_admin());

-- 5. Private storage bucket for invoice PDFs (no deletes — sent invoices stay)
insert into storage.buckets (id, name, public) values ('invoices', 'invoices', false)
  on conflict (id) do nothing;
drop policy if exists inv_pdf_read on storage.objects;
create policy inv_pdf_read on storage.objects
  for select to authenticated using (bucket_id = 'invoices');
drop policy if exists inv_pdf_insert on storage.objects;
create policy inv_pdf_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'invoices' and (public.has_capability('create_invoices') or public.is_app_admin()));
drop policy if exists inv_pdf_update on storage.objects;
create policy inv_pdf_update on storage.objects
  for update to authenticated
  using (bucket_id = 'invoices' and (public.has_capability('create_invoices') or public.is_app_admin()))
  with check (bucket_id = 'invoices' and (public.has_capability('create_invoices') or public.is_app_admin()));

-- 6. issue_invoice(p) — runs at Send. All or nothing.
-- p = { project_id, client_id, customer_po, terms, due_date (opt), sent_method,
--       sent_to, email_subject, notes,
--       lines: [ { task_id (opt), description, amount, account_code, line_type } ] }
-- Checks every task is on this job, status 'complete' and on no invoice; takes the
-- next number; saves invoice + lines; links tasks, status Billed, local billed_date.
-- Job status recompute stays in JS (computeAndApplyJobStatus) after the call.
create or replace function public.issue_invoice(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proj   uuid := nullif(p->>'project_id','')::uuid;
  v_today  date := (now() at time zone 'America/New_York')::date;
  v_tasks  uuid[];
  v_found  integer;
  v_bad    text;
  v_num    integer;
  v_inv    text;
  v_id     uuid;
  v_total  numeric;
  v_terms  text := coalesce(nullif(p->>'terms',''), 'Net 30');
  v_due    date := nullif(p->>'due_date','')::date;
  v_days   integer;
begin
  if not (has_capability('create_invoices') or is_app_admin()) then
    raise exception 'You need the Create invoices permission.';
  end if;
  if v_proj is null or not exists (select 1 from visible_project_ids() v where v = v_proj) then
    raise exception 'Job not found.';
  end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') = 0 then
    raise exception 'The invoice has no lines.';
  end if;

  select coalesce(array_agg(distinct (l->>'task_id')::uuid) filter (where nullif(l->>'task_id','') is not null), '{}')
    into v_tasks
    from jsonb_array_elements(p->'lines') l;

  -- Lock the tasks so two people can't invoice the same ones at once
  perform 1 from tasks where id = any(v_tasks) for update;
  select count(*) into v_found from tasks where id = any(v_tasks);
  if v_found <> cardinality(v_tasks) then
    raise exception 'A task on this invoice no longer exists — refresh and try again.';
  end if;
  select string_agg(coalesce(name,'(unnamed)'), ', ') into v_bad
    from tasks
   where id = any(v_tasks)
     and (invoice_id is not null or status <> 'complete' or project_id <> v_proj);
  if v_bad is not null then
    raise exception 'Already billed, not complete, or on another job: %', v_bad;
  end if;

  select coalesce(sum(coalesce((l->>'amount')::numeric, 0)), 0) into v_total
    from jsonb_array_elements(p->'lines') l;

  if v_due is null then
    v_days := nullif(substring(v_terms from '(\d+)'), '')::integer;
    v_due  := case when v_days is not null then v_today + v_days else v_today end;
  end if;

  -- Gapless number: the settings row is locked until this transaction ends
  update invoice_settings set next_number = next_number + 1, updated_at = now()
   where id = 1
   returning next_number - 1 into v_num;
  if v_num is null then raise exception 'invoice_settings row missing.'; end if;
  v_inv := 'INV-' || lpad(v_num::text, 4, '0');

  insert into invoices (invoice_number, project_id, client_id, type, status, invoice_date,
                        due_date, terms, customer_po, subtotal, total, sent_method, sent_at,
                        sent_by, sent_to, email_subject, notes, created_by)
  values (v_inv, v_proj, nullif(p->>'client_id','')::uuid, 'regular', 'sent', v_today,
          v_due, v_terms, nullif(p->>'customer_po',''), v_total, v_total,
          coalesce(nullif(p->>'sent_method',''), 'email'), now(),
          auth.uid(), nullif(p->>'sent_to',''), nullif(p->>'email_subject',''),
          nullif(p->>'notes',''), auth.uid())
  returning id into v_id;

  insert into invoice_lines (invoice_id, task_id, line_type, sort_order, description, amount, account_code)
  select v_id,
         nullif(l->>'task_id','')::uuid,
         coalesce(nullif(l->>'line_type',''), 'task'),
         (o - 1)::integer,
         l->>'description',
         coalesce((l->>'amount')::numeric, 0),
         nullif(l->>'account_code','')
    from jsonb_array_elements(p->'lines') with ordinality as x(l, o);

  update tasks
     set invoice_id     = v_id,
         status         = 'billed',
         billed_date    = v_today,
         completed_date = coalesce(completed_date, v_today)
   where id = any(v_tasks);

  return jsonb_build_object('id', v_id, 'invoice_number', v_inv, 'invoice_date', v_today,
                            'due_date', v_due, 'total', v_total);
end;
$$;

revoke all on function public.issue_invoice(jsonb) from public, anon;
grant execute on function public.issue_invoice(jsonb) to authenticated;

-- Check (expect: 1 settings row, next_number 1, bucket present, function present)
select (select next_number from public.invoice_settings where id = 1) as next_number,
       (select count(*) from storage.buckets where id = 'invoices')     as bucket,
       (select count(*) from pg_proc where proname = 'issue_invoice')    as fn;
