-- Invoicing 3b — Xero push + void rules (Dec 15, 2026)
-- Run BEFORE deploying the new xero edge function.

-- 1. void_invoice: current month only (Eastern); allowed when already voided in Xero.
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
  if v_inv.paid_at is not null or (v_inv.amount_due is not null and v_inv.amount_due < v_inv.total and coalesce(v_inv.xero_status,'') <> 'VOIDED') then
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

revoke all on function public.void_invoice(uuid, text) from public, anon;
grant execute on function public.void_invoice(uuid, text) to authenticated;

-- 2. Nightly push: 04:37 UTC = 11:37 pm Eastern (12:37 am in summer time)
select cron.unschedule('xero-invoice-push') where exists (select 1 from cron.job where jobname = 'xero-invoice-push');
select cron.schedule('xero-invoice-push', '37 4 * * *', $cron$
  select net.http_post(
    url     := 'https://swuuxzmgmldvvomsgmjf.supabase.co/functions/v1/xero',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-key', (select cron_key from public.xero_connection where id = 1)),
    body    := '{"action":"push_invoices"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);

-- Check (expect: the job listed)
select jobname, schedule from cron.job where jobname = 'xero-invoice-push';
