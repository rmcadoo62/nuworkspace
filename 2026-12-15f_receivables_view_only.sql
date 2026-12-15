-- =============================================================================
-- 2026-12-15f_receivables_view_only.sql
-- New permission: view_receivables = see the Receivables page, change nothing.
--   Receive Money (record_payments) = see the page, receive money, undo, notes.
-- Billing Queue and Create Invoices no longer open Receivables by themselves.
-- Run after 2026-12-15e. Safe to re-run.
-- =============================================================================
begin;

create or replace function public.ar_can_view()
returns boolean language sql stable security definer set search_path = public as $$
  select has_capability('view_receivables') or has_capability('record_payments') or is_app_admin();
$$;

-- Notes are changed by people who receive money
create or replace function public.ar_can_edit_note(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select has_capability('record_payments') or is_app_admin();
$$;

-- p: group_id (null = new), client_id, kind, note, note_date,
--    add [{item_type:'invoice'|'opening'|'opening_credit', item_id}], remove [same]
create or replace function public.save_ar_note(p jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_group  uuid := nullif(p->>'group_id','')::uuid;
  v_client uuid := nullif(p->>'client_id','')::uuid;
  v_note   text := nullif(btrim(coalesce(p->>'note','')), '');
  v_kind   text := coalesce(nullif(p->>'kind',''), 'note');
  v_date   date := nullif(p->>'note_date','')::date;
  v_me     text := lower(auth.jwt() ->> 'email');
  v_by     uuid := auth.uid();
  v_email  text := v_me;
  v_at     timestamptz := now();
  x        record;
begin
  if not (has_capability('record_payments') or is_app_admin()) then raise exception 'Your Receivables permission is view only.'; end if;
  if v_note is null then raise exception 'Type a note.'; end if;
  if v_kind not in ('note','email','call','promise') then raise exception 'Pick a note type.'; end if;
  if v_date is null then raise exception 'Enter the date.'; end if;
  if v_date > (now() at time zone 'America/New_York')::date then raise exception 'The note date is in the future.'; end if;

  if v_group is null then
    v_group := gen_random_uuid();
  else
    perform 1 from ar_notes where group_id = v_group for update;
    if not found then raise exception 'That note was already deleted.'; end if;
    -- The customer and the original author stay as they were
    select client_id, created_by, created_by_email, created_at into v_client, v_by, v_email, v_at
      from ar_notes where group_id = v_group order by created_at limit 1;
    update ar_notes set kind = v_kind, note = v_note, note_date = v_date, updated_at = now(), updated_by_email = v_me
     where group_id = v_group;
  end if;

  for x in select e->>'item_type' as t, (e->>'item_id')::uuid as id from jsonb_array_elements(coalesce(p->'remove','[]'::jsonb)) e loop
    delete from ar_notes where group_id = v_group
       and case when x.t = 'invoice' then invoice_id = x.id else opening_item_id = x.id end;
  end loop;

  for x in select distinct e->>'item_type' as t, (e->>'item_id')::uuid as id from jsonb_array_elements(coalesce(p->'add','[]'::jsonb)) e loop
    if x.t = 'invoice' then
      if not exists (select 1 from invoices i where i.id = x.id and i.client_id = v_client
                       and i.project_id in (select visible_project_ids())) then
        raise exception 'That invoice does not belong to this customer.';
      end if;
    elsif x.t is null or x.t not in ('opening','opening_credit')
       or not exists (select 1 from ar_opening_items o where o.id = x.id and o.client_id = v_client) then
      raise exception 'That invoice does not belong to this customer.';
    end if;
    if not exists (select 1 from ar_notes n where n.group_id = v_group
                     and case when x.t = 'invoice' then n.invoice_id = x.id else n.opening_item_id = x.id end) then
      insert into ar_notes (group_id, client_id, invoice_id, opening_item_id, kind, note, note_date, created_by, created_by_email, created_at)
      values (v_group, v_client, case when x.t = 'invoice' then x.id end, case when x.t <> 'invoice' then x.id end,
              v_kind, v_note, v_date, v_by, v_email, v_at);
    end if;
  end loop;

  if not exists (select 1 from ar_notes where group_id = v_group) then
    raise exception 'Tick at least one invoice.';
  end if;
  return v_group;
end $$;

create or replace function public.delete_ar_note(p_group uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare n integer;
begin
  if not (has_capability('record_payments') or is_app_admin()) then raise exception 'Your Receivables permission is view only.'; end if;
  delete from ar_notes where group_id = p_group;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.ar_can_view()          from public, anon;
revoke all on function public.ar_can_edit_note(uuid) from public, anon, authenticated;
revoke all on function public.save_ar_note(jsonb)    from public, anon;
revoke all on function public.delete_ar_note(uuid)   from public, anon;
grant execute on function public.ar_can_view(), public.save_ar_note(jsonb), public.delete_ar_note(uuid) to authenticated;

commit;

-- Check: expect true
select pg_get_functiondef('public.ar_can_view()'::regprocedure) like '%view_receivables%' as view_only_ready;
