-- 2026-12-30  Delete a job opened by mistake: all of it, or none of it.
-- Called by deleteProject() in js/chatter.js.
-- Refuses if ANYTHING real is attached. "Real" = any table that points at the job
-- or its tasks and is not on the short v_ok list below, so tables added later
-- block a delete by default instead of being silently lost.
-- Safe to run more than once. Running this deletes nothing.

create or replace function public.delete_mistake_project(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  -- Set-up data that goes with the job, in delete order.
  v_ok constant text[] := array['chatter_notifs','chatter','task_checklist','tasks','task_sections',
                                'project_contacts','project_members','project_job_pack','project_info',
                                'billed_revenue_monthly','billed_revenue_by_category'];
  v_name  text;
  v_tasks uuid[];
  v_block text[] := '{}';
  v_hit   boolean;
  v_label text;
  r record;
begin
  if not coalesce(has_capability('delete_projects'), false) then
    raise exception 'You do not have permission to delete projects.';
  end if;

  select name into v_name from projects where id = p_id for update;
  if not found or not exists (select 1 from visible_project_ids() v where v = p_id) then
    raise exception 'Project not found.';
  end if;

  perform 1 from tasks where project_id = p_id for update;
  select coalesce(array_agg(id), '{}') into v_tasks from tasks where project_id = p_id;

  if exists (select 1 from tasks where project_id = p_id and (status = 'billed' or invoice_id is not null))
     or exists (select 1 from billed_revenue_monthly where project_id = p_id and coalesce(amount,0) <> 0) then
    v_block := v_block || 'billing'::text;
  end if;
  if exists (select 1 from attachments where record_id::text = p_id::text or record_id::text = any(v_tasks::text[])) then
    v_block := v_block || 'attached files'::text;
  end if;

  -- Every link to the job or its tasks: formal foreign keys, plus the usual column names.
  for r in
    with links as (
      select c.conrelid as rel, c.conkey[1] as att, c.confrelid = 'public.tasks'::regclass as via_task
      from pg_constraint c
      where c.contype = 'f' and c.confrelid in ('public.projects'::regclass, 'public.tasks'::regclass)
      union
      select a.attrelid, a.attnum, a.attname = 'task_id'
      from pg_attribute a
      where a.attname in ('project_id','proj_id','task_id') and a.attnum > 0 and not a.attisdropped
    )
    select distinct k.relname::text as tbl, a.attname::text as col, format_type(a.atttypid, null) as typ, l.via_task
    from links l
    join pg_class k on k.oid = l.rel and k.relkind in ('r','p') and k.relnamespace = 'public'::regnamespace
    join pg_attribute a on a.attrelid = l.rel and a.attnum = l.att
    where format_type(a.atttypid, null) in ('uuid','text','character varying')
      and k.relname <> all(v_ok)
      and k.relname <> 'activity_log' and k.relname not like '%audit%'
    order by 1
  loop
    execute format('select exists (select 1 from public.%I where %I = any($1::text[]::%s[]))', r.tbl, r.col, r.typ)
      into v_hit
      using case when r.via_task then v_tasks::text[] else array[p_id::text] end;
    if v_hit then
      v_label := case r.tbl
        when 'timesheet_entries'     then 'timesheet hours'
        when 'personal_time_entries' then 'tracked time'
        when 'active_timers'         then 'a running timer'
        when 'task_log_entries'      then 'test log entries'
        when 'expenses'              then 'expenses'
        when 'purchase_orders'       then 'purchase orders'
        when 'purchase_order_lines'  then 'purchase orders'
        when 'test_articles'         then 'received items'
        when 'receipts'              then 'received items'
        when 'packing_lists'         then 'packing lists'
        when 'invoices'              then 'billing'
        when 'invoice_lines'         then 'billing'
        when 'invoice_history'       then 'billing'
        when 'ar_opening_items'      then 'billing'
        when 'schedule_blocks'       then 'scheduled work'
        when 'sent_emails'           then 'sent emails'
        when 'survey_invitations'    then 'customer surveys'
        when 'task_releases'         then 'release-on-promise records'
        else replace(r.tbl, '_', ' ') end;
      if v_label <> all(v_block) then v_block := v_block || v_label; end if;
    end if;
  end loop;

  if cardinality(v_block) > 0 then
    return jsonb_build_object('deleted', false, 'name', v_name, 'blockers', to_jsonb(v_block));
  end if;

  -- Nothing real attached. Any error from here on undoes the whole delete.
  delete from chatter_notifs   where proj_id = p_id;
  delete from chatter          where proj_id = p_id;
  delete from task_checklist   where task_id = any(v_tasks);
  delete from tasks            where project_id = p_id;
  delete from task_sections    where project_id = p_id;
  delete from project_contacts where project_id = p_id;
  delete from project_job_pack where project_id = p_id::text;
  delete from project_info     where project_id = p_id;
  delete from billed_revenue_monthly     where project_id = p_id;
  delete from billed_revenue_by_category where project_id = p_id;
  delete from project_members  where project_id = p_id;
  delete from projects         where id = p_id;

  return jsonb_build_object('deleted', true, 'name', v_name);
end;
$$;

revoke all on function public.delete_mistake_project(uuid) from public, anon;
grant execute on function public.delete_mistake_project(uuid) to authenticated;

-- Check (expect 1)
select count(*) as fn from pg_proc where proname = 'delete_mistake_project';
