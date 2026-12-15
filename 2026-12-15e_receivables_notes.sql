-- =============================================================================
-- 2026-12-15e_receivables_notes.sql
-- Receivables notes: one note can cover several invoices, can be dated, edited
-- and deleted. Run BEFORE refreshing the page. Safe to re-run. Keeps existing notes.
--   A note typed once for three invoices is three rows sharing a group_id, so an
--   edit or delete changes all of them together.
-- =============================================================================
begin;

alter table public.ar_notes add column if not exists group_id uuid not null default gen_random_uuid();
alter table public.ar_notes add column if not exists updated_at timestamptz;
alter table public.ar_notes add column if not exists updated_by_email text;
create index if not exists ar_notes_group_idx on public.ar_notes (group_id);

-- Who may change or delete a note: whoever wrote it, anyone who receives money, or an admin
create or replace function public.ar_can_edit_note(p_group uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select ar_can_view() and (has_capability('record_payments') or is_app_admin()
      or not exists (select 1 from ar_notes where group_id = p_group and created_by is distinct from auth.uid()));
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
  if not ar_can_view() then raise exception 'Your role does not include Receivables.'; end if;
  if v_note is null then raise exception 'Type a note.'; end if;
  if v_kind not in ('note','email','call','promise') then raise exception 'Pick a note type.'; end if;
  if v_date is null then raise exception 'Enter the date.'; end if;
  if v_date > (now() at time zone 'America/New_York')::date then raise exception 'The note date is in the future.'; end if;

  if v_group is null then
    v_group := gen_random_uuid();
  else
    perform 1 from ar_notes where group_id = v_group for update;
    if not found then raise exception 'That note was already deleted.'; end if;
    if not ar_can_edit_note(v_group) then raise exception 'Only the person who wrote this note can change it.'; end if;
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
  if not ar_can_edit_note(p_group) then raise exception 'Only the person who wrote this note can delete it.'; end if;
  delete from ar_notes where group_id = p_group;
  get diagnostics n = row_count;
  return n;
end $$;

-- Notes are now written only through the functions above
drop policy if exists ar_notes_insert on public.ar_notes;
drop policy if exists ar_notes_delete on public.ar_notes;
revoke insert, update, delete on public.ar_notes from authenticated;
revoke all on function public.ar_can_edit_note(uuid) from public, anon, authenticated;
revoke all on function public.save_ar_note(jsonb)    from public, anon;
revoke all on function public.delete_ar_note(uuid)   from public, anon;
grant execute on function public.save_ar_note(jsonb), public.delete_ar_note(uuid) to authenticated;

commit;

-- Check: expect 2 functions, and your existing notes still counted
select (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and proname in ('save_ar_note','delete_ar_note')) as functions_2,
       (select count(*) from ar_notes) as notes_kept;
