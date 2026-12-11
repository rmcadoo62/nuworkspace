-- =============================================================================
-- 2026-12-11c_xero_exclude_client.sql
-- Clients that never go to Xero (we don't bill ourselves). Run in the SQL
-- Editor before redeploying the xero function. Safe to re-run.
-- =============================================================================
alter table public.clients add column if not exists xero_exclude boolean not null default false;

update public.clients set xero_exclude = true where name = 'NU Laboratories, Inc.';

-- Check: expect exactly one row, NU Laboratories, Inc.
select id, name, xero_exclude from public.clients where xero_exclude;
