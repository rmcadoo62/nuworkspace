-- =====================================================================
-- Shipping live updates + data fix  (Dec 8, 2026)
--
-- Run in the Supabase SQL Editor BEFORE pushing the JS
-- (supabase-client.js subscribes to these tables).
--
-- 1. Add test_articles and packing_lists to the realtime feed, so one
--    person's shipment / receipt / packing-list change reaches everyone's
--    screen without a reload.
-- 2. Data fix: job 13745 flowmeters were shipped 10/28 via UPS but still
--    show In House (same stale-save problem as PL-2026-0018, which was
--    already fixed directly today).
-- =====================================================================

alter publication supabase_realtime add table public.test_articles;
alter publication supabase_realtime add table public.packing_lists;

update public.test_articles a
   set status = 'shipped'
  from public.projects p
 where p.id = a.project_id
   and p.name = '13745'
   and a.description = 'U1000 MK2 Ultrasonic Flowmeter, 2 units'
   and a.shipped_date = '2026-10-28'
   and a.status = 'in_house';

-- Check: should return no rows.
select a.description, a.status, a.shipped_date, p.name as job
  from public.test_articles a
  left join public.projects p on p.id = a.project_id
 where a.shipped_date is not null and a.status <> 'shipped';
