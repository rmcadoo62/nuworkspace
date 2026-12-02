-- =============================================================================
-- Receipts can carry their own attachments (the bill of lading is scanned ONCE
-- for the whole delivery instead of once per item).
--
-- Run in the Supabase SQL Editor with plain "Run". Safe to re-run.
-- Only widens the allowed record types; keeps every type already allowed
-- (test_article, packing_list, cal_record, purchase_order, vendor_bill).
-- =============================================================================
alter table public.attachments drop constraint if exists attachments_record_type_check;
alter table public.attachments add constraint attachments_record_type_check
  check (record_type in ('test_article','packing_list','cal_record','purchase_order','vendor_bill','receipt'));

-- Check: should list the constraint with 'receipt' in it
select conname, pg_get_constraintdef(oid) as definition
  from pg_constraint
 where conrelid = 'public.attachments'::regclass and contype = 'c';
