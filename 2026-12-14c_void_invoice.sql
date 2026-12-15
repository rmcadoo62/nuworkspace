-- Void a Workspace invoice (Dec 14, 2026)
-- Rules: needs void_invoices (or app admin); invoice must be Sent (not already
-- voided); not paid; not yet in Xero (Xero void comes with the push in 3b).
-- Effect: invoice status 'voided' (number stays used — no gaps, no reuse);
-- its tasks go back to Complete with no invoice link, so they reappear in the
-- Billing Queue. The PDF and lines stay for history.
-- December pilot: the same INV- number must also be voided/deleted in Peachtree.

create or replace function public.void_invoice(p_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_inv   invoices%rowtype;
  v_tasks integer;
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
  if v_inv.paid_at is not null or (v_inv.amount_due is not null and v_inv.amount_due < v_inv.total) then
    raise exception '% has a payment on it — it can''t be voided.', v_inv.invoice_number;
  end if;
  if v_inv.xero_invoice_id is not null then
    raise exception '% is already in Xero — void it there first (Workspace void for Xero comes later).', v_inv.invoice_number;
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

-- Check (expect 1)
select count(*) as fn from pg_proc where proname = 'void_invoice';
