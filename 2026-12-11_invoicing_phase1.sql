-- =============================================================================
-- 2026-12-11_invoicing_phase1.sql
-- Invoicing -> Xero, Phase 1 (groundwork). Design: claude/invoicing-xero-design.md
-- Run in the Supabase SQL Editor BEFORE pushing the reports.js change.
-- Nothing visible changes; safe to re-run.
--   1. clients.xero_contact_id
--   2. invoices + invoice_lines (INV-0001 numbering)
--   3. tasks.invoice_id
--   4. invoice_account_map (exceptions only; default rule is 40 + category)
--   5. sync_billed_revenue_monthly counts status='billed' OR invoice_id set
--   6. RLS (same pattern as tasks: signed-in + private-project guard; writes
--      need create_invoices / void_invoices, or app admin; account exceptions
--      editable by create_invoices too)
-- =============================================================================
begin;

-- 1. Client -> Xero contact ---------------------------------------------------
alter table public.clients add column if not exists xero_contact_id text;
create unique index if not exists clients_xero_contact_id_key
  on public.clients (xero_contact_id) where xero_contact_id is not null;

-- 2. Invoices -----------------------------------------------------------------
create sequence if not exists public.invoice_number_seq start 1;

create table if not exists public.invoices (
  id               uuid primary key default gen_random_uuid(),
  invoice_number   text not null unique
                   default ('INV-' || lpad(nextval('public.invoice_number_seq')::text, 4, '0')),
  project_id       uuid not null references public.projects(id),
  client_id        uuid references public.clients(id),
  type             text not null default 'regular' check (type in ('regular','advance')),
  status           text not null default 'draft'   check (status in ('draft','sent','voided')),
  invoice_date     date not null default current_date,
  terms            text,                       -- e.g. 'Net 30', 'Payment in Advance'
  customer_po      text,
  subtotal         numeric(12,2) not null default 0,
  total            numeric(12,2) not null default 0,   -- no tax, so = subtotal
  sent_method      text check (sent_method in ('email','wawf')),
  sent_at          timestamptz,
  sent_by          uuid,
  voided_at        timestamptz,
  voided_by        uuid,
  void_reason      text,
  xero_invoice_id  text unique,
  xero_status      text,                       -- AUTHORISED / PAID / VOIDED ...
  amount_due       numeric(12,2),
  paid_at          date,
  xero_pushed_at   timestamptz,
  xero_synced_at   timestamptz,
  xero_push_error  text,                       -- set -> "Not in Xero" flag
  notes            text,
  created_by       uuid,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists invoices_project_id_idx on public.invoices (project_id);
create index if not exists invoices_client_id_idx  on public.invoices (client_id);
create index if not exists invoices_status_idx     on public.invoices (status);

create table if not exists public.invoice_lines (
  id            uuid primary key default gen_random_uuid(),
  invoice_id    uuid not null references public.invoices(id) on delete cascade,
  task_id       uuid references public.tasks(id) on delete set null,   -- null for freight / cc fee
  line_type     text not null default 'task' check (line_type in ('task','freight','cc_fee')),
  sort_order    integer not null default 0,
  description   text,
  amount        numeric(12,2) not null default 0,
  account_code  text,
  created_at    timestamptz not null default now()
);
create index if not exists invoice_lines_invoice_id_idx on public.invoice_lines (invoice_id);
create index if not exists invoice_lines_task_id_idx    on public.invoice_lines (task_id);

create or replace function public.invoices_touch_updated_at()
returns trigger language plpgsql set search_path = public as $$
begin new.updated_at := now(); return new; end; $$;
drop trigger if exists trg_invoices_updated_at on public.invoices;
create trigger trg_invoices_updated_at before update on public.invoices
  for each row execute function public.invoices_touch_updated_at();

-- 3. Task -> invoice link -----------------------------------------------------
alter table public.tasks add column if not exists invoice_id uuid
  references public.invoices(id) on delete set null;
create index if not exists tasks_invoice_id_idx on public.tasks (invoice_id) where invoice_id is not null;

-- 4. Account exceptions (empty to start) --------------------------------------
create table if not exists public.invoice_account_map (
  sales_category text primary key,
  account_code   text not null,
  note           text,
  updated_at     timestamptz not null default now()
);

-- Account for a task line: exception if mapped, else 40 + two-digit category.
create or replace function public.invoice_account_for(p_category text)
returns text language sql stable set search_path = public as $$
  select coalesce(
    (select account_code from public.invoice_account_map where sales_category = p_category),
    case when p_category ~ '^\d{1,2}$' then '40' || lpad(p_category, 2, '0') end);
$$;

-- 5. Billed revenue trigger ---------------------------------------------------
-- A task counts when status='billed' OR it is on an invoice (prepaid).
-- Dating unchanged: billed_date, falling back to completed_date as before.
create or replace function public.sync_billed_revenue_monthly()
returns trigger language plpgsql set search_path to 'public' as $function$
declare
  v_month     text;
  v_total     numeric;
  v_cat       text;
  v_cat_total numeric;
begin
  -- OLD side: DELETE, or UPDATE where the row previously counted
  if TG_OP = 'DELETE' or (TG_OP = 'UPDATE' and (OLD.status = 'billed' or OLD.invoice_id is not null)) then
    v_month := to_char(coalesce(OLD.billed_date, OLD.completed_date, now())::date, 'YYYY-MM');

    select coalesce(sum(fixed_price), 0) into v_total
      from tasks
     where project_id = OLD.project_id
       and (status = 'billed' or invoice_id is not null)
       and to_char(coalesce(billed_date, completed_date, now()::date), 'YYYY-MM') = v_month;
    if v_total = 0 then
      delete from billed_revenue_monthly where project_id = OLD.project_id and year_month = v_month;
    else
      insert into billed_revenue_monthly (project_id, year_month, amount)
      values (OLD.project_id, v_month, v_total)
      on conflict (project_id, year_month) do update set amount = excluded.amount;
    end if;

    v_cat := coalesce(OLD.sales_category, 'Uncategorized');
    select coalesce(sum(fixed_price), 0) into v_cat_total
      from tasks
     where project_id = OLD.project_id
       and (status = 'billed' or invoice_id is not null)
       and to_char(coalesce(billed_date, completed_date, now()::date), 'YYYY-MM') = v_month
       and coalesce(sales_category, 'Uncategorized') = v_cat;
    if v_cat_total = 0 then
      delete from billed_revenue_by_category
       where project_id = OLD.project_id and year_month = v_month and sales_category = v_cat;
    else
      insert into billed_revenue_by_category (project_id, year_month, sales_category, amount)
      values (OLD.project_id, v_month, v_cat, v_cat_total)
      on conflict (project_id, year_month, sales_category) do update set amount = excluded.amount;
    end if;
  end if;

  -- NEW side: INSERT, or UPDATE where the row now counts
  if TG_OP = 'INSERT' or (TG_OP = 'UPDATE' and (NEW.status = 'billed' or NEW.invoice_id is not null)) then
    v_month := to_char(coalesce(NEW.billed_date, NEW.completed_date, now())::date, 'YYYY-MM');

    select coalesce(sum(fixed_price), 0) into v_total
      from tasks
     where project_id = NEW.project_id
       and (status = 'billed' or invoice_id is not null)
       and to_char(coalesce(billed_date, completed_date, now()::date), 'YYYY-MM') = v_month;
    insert into billed_revenue_monthly (project_id, year_month, amount)
    values (NEW.project_id, v_month, v_total)
    on conflict (project_id, year_month) do update set amount = excluded.amount;

    v_cat := coalesce(NEW.sales_category, 'Uncategorized');
    select coalesce(sum(fixed_price), 0) into v_cat_total
      from tasks
     where project_id = NEW.project_id
       and (status = 'billed' or invoice_id is not null)
       and to_char(coalesce(billed_date, completed_date, now()::date), 'YYYY-MM') = v_month
       and coalesce(sales_category, 'Uncategorized') = v_cat;
    insert into billed_revenue_by_category (project_id, year_month, sales_category, amount)
    values (NEW.project_id, v_month, v_cat, v_cat_total)
    on conflict (project_id, year_month, sales_category) do update set amount = excluded.amount;
  end if;

  return NEW;
end;
$function$;

-- 6. RLS ----------------------------------------------------------------------
alter table public.invoices            enable row level security;
alter table public.invoice_lines       enable row level security;
alter table public.invoice_account_map enable row level security;

-- invoices: everyone signed in reads; writes need an invoicing capability
drop policy if exists invoices_select on public.invoices;
drop policy if exists invoices_insert on public.invoices;
drop policy if exists invoices_update on public.invoices;
drop policy if exists invoices_delete on public.invoices;
drop policy if exists private_project_guard on public.invoices;
create policy invoices_select on public.invoices for select to authenticated using (true);
create policy invoices_insert on public.invoices for insert to authenticated
  with check (public.has_capability('create_invoices') or public.is_app_admin());
create policy invoices_update on public.invoices for update to authenticated
  using      (public.has_capability('create_invoices') or public.has_capability('void_invoices') or public.is_app_admin())
  with check (public.has_capability('create_invoices') or public.has_capability('void_invoices') or public.is_app_admin());
-- only drafts can be deleted; sent invoices are voided instead
create policy invoices_delete on public.invoices for delete to authenticated
  using (status = 'draft' and (public.has_capability('create_invoices') or public.is_app_admin()));
create policy private_project_guard on public.invoices as restrictive for all to authenticated
  using      (project_id in (select public.visible_project_ids()))
  with check (project_id in (select public.visible_project_ids()));

-- invoice_lines follow their invoice
drop policy if exists invoice_lines_select on public.invoice_lines;
drop policy if exists invoice_lines_write  on public.invoice_lines;
create policy invoice_lines_select on public.invoice_lines for select to authenticated
  using (invoice_id in (select id from public.invoices));
create policy invoice_lines_write on public.invoice_lines for all to authenticated
  using      (public.has_capability('create_invoices') or public.is_app_admin())
  with check (public.has_capability('create_invoices') or public.is_app_admin());

-- account exceptions: read for all; edit by whoever can create invoices (Linda), or admin
drop policy if exists invoice_account_map_select on public.invoice_account_map;
drop policy if exists invoice_account_map_write  on public.invoice_account_map;
create policy invoice_account_map_select on public.invoice_account_map for select to authenticated using (true);
create policy invoice_account_map_write  on public.invoice_account_map for all to authenticated
  using      (public.has_capability('create_invoices') or public.is_app_admin())
  with check (public.has_capability('create_invoices') or public.is_app_admin());

grant usage on sequence public.invoice_number_seq to authenticated;

commit;

-- Checks ----------------------------------------------------------------------
-- Revenue totals must be unchanged: all three should be 32191370.25 today.
select (select sum(amount) from billed_revenue_monthly)     as monthly_total,
       (select sum(amount) from billed_revenue_by_category) as category_total,
       (select sum(fixed_price) from tasks where status = 'billed' or invoice_id is not null) as tasks_total;
-- Account rule spot-check: expect 4011, 4041, 4091
select public.invoice_account_for('11'), public.invoice_account_for('41'), public.invoice_account_for('91');
