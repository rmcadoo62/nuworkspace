-- =============================================================================
-- 2026-12-15h_receipts_to_xero.sql
-- Receipts -> Xero: tracking columns, safer undo, nightly catch-up.
-- Run BEFORE deploying the new xero edge function. Safe to re-run.
-- Nothing is sent to Xero by this file, and receipts dated before
-- invoice_settings.xero_push_from (Jan 1, 2027) are never sent.
-- =============================================================================
begin;

alter table public.customer_receipts    add column if not exists xero_is_batch    boolean not null default false;
alter table public.customer_receipts    add column if not exists xero_bank_txn_id text;
alter table public.customer_receipts    add column if not exists xero_claimed_at  timestamptz;  -- being sent right now
alter table public.customer_receipts    add column if not exists xero_attempt     text;         -- part in flight, if a call was cut off
alter table public.receipt_applications add column if not exists xero_claimed_at  timestamptz;
alter table public.receipt_applications add column if not exists xero_attempt     text;

-- Undo a whole check / wire. Refused while any part of it is in Xero or on its way.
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
  perform 1 from receipt_applications where receipt_id = p_id for update;
  if v_r.xero_claimed_at > now() - interval '5 minutes'
     or exists (select 1 from receipt_applications where receipt_id = p_id and undone_at is null and xero_status <> 'removed' and xero_claimed_at > now() - interval '5 minutes') then
    raise exception 'That receipt is being sent to Xero right now. Try again in a minute.';
  end if;
  if v_r.xero_status = 'posted' or v_r.xero_id is not null or v_r.xero_overpayment_id is not null or v_r.xero_attempt is not null
     or exists (select 1 from receipt_applications where receipt_id = p_id and undone_at is null
                  and from_credit and (xero_status = 'posted' or xero_attempt is not null)) then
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
  if v_a.xero_status <> 'removed' and v_a.xero_claimed_at > now() - interval '5 minutes' then
    raise exception 'That credit is being sent to Xero right now. Try again in a minute.';
  end if;
  if v_a.xero_status = 'posted' or v_a.xero_attempt is not null then raise exception 'That credit is in Xero and not removed there yet.'; end if;
  update receipt_applications set undone_at = now(), undone_by = auth.uid(), undo_reason = btrim(p_reason) where id = v_a.id;
  perform ar_reopen(v_a.invoice_id, v_a.opening_item_id);
  return jsonb_build_object('id', v_a.id, 'amount', v_a.amount);
end $$;

revoke all on function public.undo_receipt(uuid,text) from public, anon;
revoke all on function public.undo_credit(uuid,text)  from public, anon;
grant execute on function public.undo_receipt(uuid,text), public.undo_credit(uuid,text) to authenticated;

commit;

-- Nightly catch-up, 15 minutes after the invoice push: 04:52 UTC = 11:52 pm Eastern
select cron.unschedule('xero-receipts-push') where exists (select 1 from cron.job where jobname = 'xero-receipts-push');
select cron.schedule('xero-receipts-push', '52 4 * * *', $cron$
  select net.http_post(
    url     := 'https://swuuxzmgmldvvomsgmjf.supabase.co/functions/v1/xero',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-key', (select cron_key from public.xero_connection where id = 1)),
    body    := '{"action":"push_receipts"}'::jsonb,
    timeout_milliseconds := 120000
  );
$cron$);

-- Check: expect 6 columns and the job listed
select (select count(*) from information_schema.columns where table_schema = 'public'
          and ((table_name = 'customer_receipts' and column_name in ('xero_is_batch','xero_bank_txn_id','xero_claimed_at','xero_attempt'))
            or (table_name = 'receipt_applications' and column_name in ('xero_claimed_at','xero_attempt')))) as columns_6,
       (select schedule from cron.job where jobname = 'xero-receipts-push') as nightly_job;
