-- =============================================================================
-- 2026-12-11b_xero_contact_sync.sql
-- Invoicing -> Xero, Phase 2: client -> Xero contact sync.
-- Run in the Supabase SQL Editor BEFORE deploying the xero function / admin.js.
-- Safe to re-run.
--   * clients: Xero name, last sync time, and the reason when a client needs review
--   * xero_connection: on/off switch for the nightly sync + last run summary
--     (OFF until someone clicks "Sync clients now" in Setup > Xero Connection)
--   * pg_cron: nightly at 06:27 UTC (1:27 am ET), ten minutes after the keepalive.
--     The function skips the run while the switch is off.
-- =============================================================================
begin;

alter table public.clients add column if not exists xero_contact_name text;   -- name as it is in Xero (city/state added when names clash)
alter table public.clients add column if not exists xero_synced_at    timestamptz;
alter table public.clients add column if not exists xero_sync_error   text;   -- set = needs review, shown in Xero Connection

alter table public.xero_connection add column if not exists contact_sync_enabled      boolean not null default false;
alter table public.xero_connection add column if not exists last_contact_sync_at      timestamptz;
alter table public.xero_connection add column if not exists last_contact_sync_summary jsonb;

commit;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'xero-contact-sync') then
    perform cron.unschedule('xero-contact-sync');
  end if;
end $$;

select cron.schedule(
  'xero-contact-sync',
  '27 6 * * *',
  $cron$
  select net.http_post(
    url     := 'https://swuuxzmgmldvvomsgmjf.supabase.co/functions/v1/xero',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-key', (select cron_key from public.xero_connection where id = 1)),
    body    := '{"action":"sync_contacts"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $cron$
);

-- Checks
select jobname, schedule, active from cron.job where jobname like 'xero-%' order by jobname;
select contact_sync_enabled from public.xero_connection where id = 1;   -- expect false
select count(distinct client_id) as clients_with_a_project
  from public.project_info where client_id is not null;                 -- expect ~448
