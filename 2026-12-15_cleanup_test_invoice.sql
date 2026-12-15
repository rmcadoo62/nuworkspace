-- Remove the INV-0001 test invoice (sent to Russ, voided Dec 15) and reset numbering.
-- The task (13747 #2 Lightweight Shock – Setup) is already back to Complete, unlinked.
delete from public.invoices
 where invoice_number = 'INV-0001' and status = 'voided' and sent_to = 'rmcadoo@nulabs.com';   -- lines go with it (cascade)
update public.invoice_settings set next_number = 1, updated_at = now() where id = 1;

-- Check (expect: 0 invoices, next_number 1)
select (select count(*) from public.invoices) as invoices,
       (select next_number from public.invoice_settings where id = 1) as next_number;
