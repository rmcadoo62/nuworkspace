-- 2026-12-17 Receivables live updates
-- Lets an open Receivables page hear about payments, credits, undos and invoices
-- as they are saved. Who can see them does not change (the same view rules apply).
-- Safe to run twice. Run this BEFORE pushing js/receivables.js.
do $$
declare t text;
begin
  foreach t in array array['customer_receipts','receipt_applications','invoices'] loop
    if not exists (select 1 from pg_publication_tables
                   where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Should list all three tables
select tablename from pg_publication_tables
 where pubname = 'supabase_realtime' and tablename in ('customer_receipts','receipt_applications','invoices');
