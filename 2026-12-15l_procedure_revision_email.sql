-- ============================================================================
-- 2026-12-15l  Procedure revision email: let the database sign its own emails
-- ----------------------------------------------------------------------------
-- The "Procedure revision - Job NNNNN (may need repricing)" email to
-- sales@nulabs.com is sent by the database when a procedure is added to a job
-- that already has a finished or billed one. Since Dec 14 send-client-email
-- only accepts signed-in callers, so this one would be refused.
--
-- Run this whole file once, THEN deploy the new send-client-email function.
-- Same rules and same wording as before. The job status rules are unchanged.
-- No secret is written in this file; it is safe to commit.
-- ============================================================================
begin;

-- 1. A random key, kept in the vault. Made once, never shown.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'db_email_key') then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'db_email_key',
      'Lets database triggers call the send-client-email function');
  end if;
end $$;

-- 2. send-client-email asks this whether a key is right. Only it may ask.
create or replace function public.check_db_email_key(p_key text)
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select coalesce(
    (select s.decrypted_secret = p_key
       from vault.decrypted_secrets s
      where s.name = 'db_email_key'),
    false);
$$;
revoke all on function public.check_db_email_key(text) from public, anon, authenticated;
grant execute on function public.check_db_email_key(text) to service_role;

-- 3. The email, now in its own trigger. If it fails, the task still saves.
create or replace function public.fn_procedure_revision_email()
returns trigger
language plpgsql
security definer
set search_path to ''
as $$
declare
  v_is_revision boolean;
  v_job         text;
  v_key         text;
begin
  if NEW.project_id is null
     or NEW.sales_category is null
     or NEW.sales_category not in ('42','44')
     or coalesce(NEW.status, 'new') = 'cancelled' then
    return NEW;
  end if;

  select exists (
    select 1 from public.tasks t
     where t.project_id = NEW.project_id
       and t.id <> NEW.id
       and t.sales_category in ('42','44')
       and t.status <> 'cancelled'
       and (   (t.revenue_type =  'nocharge' and t.status in ('complete','approved'))
            or (t.revenue_type <> 'nocharge' and t.status in ('billed','approved')))
  ) into v_is_revision;
  if not v_is_revision then return NEW; end if;

  select p.name into v_job from public.projects p where p.id = NEW.project_id;
  v_job := coalesce(v_job, NEW.project_id::text);

  select s.decrypted_secret into v_key
    from vault.decrypted_secrets s where s.name = 'db_email_key';

  perform net.http_post(
    url     := 'https://swuuxzmgmldvvomsgmjf.supabase.co/functions/v1/send-client-email',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-db-key', v_key),
    body    := jsonb_build_object(
      'to',        'sales@nulabs.com',
      'subject',   'Procedure revision — Job ' || v_job || ' (may need repricing)',
      'body',
        'A test procedure revision was just added to Job ' || v_job || '.' || E'\n\n' ||
        'New task: ' || coalesce(NEW.name, '(unnamed)') || E'\n' ||
        'This job already had a previously billed/completed procedure — this looks like a revision, not a first issuance.' || E'\n\n' ||
        'Please review whether repricing is needed.' || E'\n\n' ||
        'https://workspace.nulabs.com/#project/' || NEW.project_id || '/tasks',
      'fromName',  'NUWorkspace',
      'fromEmail', 'notifications@mail.nulabs.com'));
  return NEW;
exception when others then
  raise warning 'procedure revision email not sent: %', sqlerrm;
  return NEW;
end;
$$;
revoke all on function public.fn_procedure_revision_email() from public, anon, authenticated;

drop trigger if exists trg_procedure_revision_email on public.tasks;
create trigger trg_procedure_revision_email
  after insert on public.tasks
  for each row execute function public.fn_procedure_revision_email();

-- 4. The job status function, unchanged except the email part is gone.
create or replace function public.fn_compute_job_status_on_task_insert()
returns trigger
language plpgsql
as $function$
DECLARE
  v_project_id uuid;
  v_current_status text;
  v_has_open_proc boolean;
  v_has_any_proc boolean;
  v_has_approved_proc boolean;
  v_new_status text;
BEGIN
  v_project_id := NEW.project_id;
  IF v_project_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_current_status FROM project_info WHERE project_id = v_project_id;

  IF v_current_status IS NULL OR v_current_status NOT IN ('jobprep','pending','active','testcomplete') THEN
    RETURN NEW;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM tasks
    WHERE project_id = v_project_id
      AND sales_category IN ('42','44')
      AND status != 'cancelled'
      AND (
        (revenue_type = 'nocharge' AND status != 'complete')
        OR (revenue_type != 'nocharge' AND status != 'billed')
      )
  ) INTO v_has_open_proc;

  SELECT EXISTS (
    SELECT 1 FROM tasks
    WHERE project_id = v_project_id
      AND sales_category IN ('42','44')
      AND status != 'cancelled'
  ) INTO v_has_any_proc;

  SELECT EXISTS (
    SELECT 1 FROM tasks
    WHERE project_id = v_project_id
      AND sales_category IN ('42','44')
      AND status != 'cancelled'
      AND approved = true
  ) INTO v_has_approved_proc;

  IF v_has_open_proc THEN
    v_new_status := 'jobprep';
  ELSIF NOT v_has_any_proc THEN
    v_new_status := 'active';
  ELSIF v_has_approved_proc THEN
    v_new_status := 'active';
  ELSE
    v_new_status := 'pending';
  END IF;

  IF v_new_status IS DISTINCT FROM v_current_status THEN
    UPDATE project_info SET status = v_new_status WHERE project_id = v_project_id;
  END IF;

  RETURN NEW;
END;
$function$;

commit;

-- Check: expect key_made = 1, trigger_on = 1, old_email_gone = true, wrong_key = false
select
  (select count(*) from vault.secrets where name = 'db_email_key')                  as key_made,
  (select count(*) from pg_trigger where tgname = 'trg_procedure_revision_email')   as trigger_on,
  (select prosrc not ilike '%http_post%' from pg_proc
    where proname = 'fn_compute_job_status_on_task_insert')                         as old_email_gone,
  public.check_db_email_key('wrong')                                                as wrong_key;
