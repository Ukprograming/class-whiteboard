-- Each classroom keeps its own students.id, login, folder tree and storage paths.
-- Only two independently authenticated sessions can join two registrations.
create table app_private.student_link_members (
  student_id uuid primary key references public.students(id) on delete cascade,
  group_id uuid not null,
  class_id uuid not null references public.classes(id) on delete cascade,
  unique(group_id, class_id)
);
create table app_private.student_link_tickets (
  student_id uuid primary key references public.students(id) on delete cascade,
  recipient uuid not null,
  ticket uuid unique not null default gen_random_uuid(),
  expires timestamptz not null default now() + interval '2 minutes'
);
alter table app_private.student_link_members enable row level security;
alter table app_private.student_link_tickets enable row level security;
revoke all on app_private.student_link_members, app_private.student_link_tickets from public, anon, authenticated;

create function app_private.my_student_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.id from public.students s where s.auth_user_id = auth.uid() and s.active
  union
  select peer.id from public.students me
    join app_private.student_link_members a on a.student_id = me.id and a.class_id = me.class_id
    join app_private.student_link_members b on b.group_id = a.group_id
    join public.students peer on peer.id = b.student_id and peer.class_id = b.class_id
    where me.auth_user_id = auth.uid() and me.active and peer.active;
$$;

create or replace function app_private.current_student_id() returns uuid
language sql stable security definer set search_path = '' as $$
  select id from public.students where auth_user_id = auth.uid() and active;
$$;

create or replace function app_private.is_student_in_class(target_class_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.students s where s.class_id = target_class_id
    and s.id in (select app_private.my_student_ids()));
$$;

-- A password reset must never hand another class to the new password holder.
create function app_private.detach_student_login() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sid uuid;
begin
  if tg_table_schema = 'auth' then
    select id into sid from public.students where auth_user_id = old.id;
  else
    sid := old.id;
  end if;
  delete from app_private.student_link_tickets where student_id = sid;
  delete from app_private.student_link_members where student_id = sid;
  return new;
end;
$$;
create trigger detach_student_password after update of encrypted_password on auth.users
for each row when (old.encrypted_password is distinct from new.encrypted_password)
execute function app_private.detach_student_login();
create trigger detach_student_membership after update of active, class_id, auth_user_id on public.students
for each row when (not new.active or old.class_id <> new.class_id or old.auth_user_id <> new.auth_user_id)
execute function app_private.detach_student_login();

-- Only the original account, never a linked peer, can issue its proof.
create function app_private.student_link(action text, proof uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  me uuid := app_private.current_student_id();
  target uuid;
  gid uuid;
  token uuid;
begin
  if me is null or not exists (select 1 from auth.sessions where user_id = auth.uid()
      and id = (auth.jwt()->>'session_id')::uuid) then
    raise exception 'Active student login required' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('class-whiteboard:student-link', 0));
  if action = 'issue' then
    delete from app_private.student_link_tickets where student_id = me or expires <= now();
    -- Bind the single-use ticket to the originating login, not just its bearer.
    insert into app_private.student_link_tickets(student_id,recipient)
      values (me,proof) returning ticket into token;
    return token;
  elsif action = 'leave' then
    delete from app_private.student_link_tickets where student_id = me;
    delete from app_private.student_link_members where student_id = me;
    return me;
  elsif action = 'join' then
    delete from app_private.student_link_tickets where ticket = proof and recipient=auth.uid() and expires > now()
      returning student_id into target;
    if target is null or target = me then raise exception 'Invalid student link'; end if;
    perform 1 from public.students where id in (target,me) and active for update;
    if (select count(*) from public.students where id in (target,me) and active) <> 2
      or me <> app_private.current_student_id() then raise exception 'Inactive student'; end if;
    -- Never silently merge two groups of previously linked logins.
    if exists (select 1 from app_private.student_link_members t
      join app_private.student_link_members p on t.group_id=p.group_id and p.student_id <> t.student_id
      where t.student_id=target) then raise exception 'Already linked'; end if;
    select group_id into gid from app_private.student_link_members where student_id=me;
    gid := coalesce(gid,gen_random_uuid());
    delete from app_private.student_link_members where student_id=target;
    insert into app_private.student_link_members(student_id,class_id,group_id)
      select id,class_id,gid from public.students where id in (me,target)
      on conflict (student_id) do nothing;
    delete from app_private.student_link_tickets where student_id=me;
    return target;
  end if;
  raise exception 'Invalid operation';
end;
$$;
create function public.student_class_link(action text, proof uuid default null) returns uuid
language sql security invoker set search_path = '' as $$
  select app_private.student_link(action,proof);
$$;
revoke all on function app_private.detach_student_login(), app_private.my_student_ids(),
  app_private.student_link(text,uuid), public.student_class_link(text,uuid) from public,anon;
grant execute on function app_private.my_student_ids(),app_private.student_link(text,uuid),
  public.student_class_link(text,uuid) to authenticated;

alter policy students_self_select on public.students
  using (id in (select app_private.my_student_ids()));
create policy linked_student_boards on public.board_files for all to authenticated
  using (owner_kind='student' and student_id in (select app_private.my_student_ids()))
  with check (owner_kind='student' and student_id in (select app_private.my_student_ids()));
create policy linked_student_storage on storage.objects for all to authenticated
  using (bucket_id='class-whiteboard' and split_part(name,'/',1)='students'
    and split_part(name,'/',2) in (select app_private.my_student_ids()::text))
  with check (bucket_id='class-whiteboard' and split_part(name,'/',1)='students'
    and split_part(name,'/',2) in (select app_private.my_student_ids()::text));

-- Private realtime topics remain limited to the exact class and student UUID.
create policy linked_student_read on realtime.messages for select to authenticated
using (exists (
  select 1 from public.students s join public.classes c on c.id=s.class_id
  where s.id in (select app_private.my_student_ids()) and (
    (extension='presence' and (select realtime.topic())='class:'||c.class_code||':presence')
    or (extension='broadcast' and (select realtime.topic()) in
     ('class:'||c.class_code||':announcements','class:'||c.class_code||':student:'||s.id::text))
  )
));
create policy linked_student_write on realtime.messages for insert to authenticated
with check (exists (
  select 1 from public.students s join public.classes c on c.id=s.class_id
  where s.id in (select app_private.my_student_ids()) and (
    (extension='presence' and (select realtime.topic())='class:'||c.class_code||':presence')
    or (extension='broadcast' and (select realtime.topic())='class:'||c.class_code||':student:'||s.id::text)
  )
));

-- Check the response student against the *same* class as the selected run.
alter policy form_responses_student_select_own on public.form_responses
  using (student_id in (select app_private.my_student_ids()));
alter policy form_responses_student_insert_open on public.form_responses
  with check (student_id in (select app_private.my_student_ids()) and exists (
    select 1 from public.form_runs r join public.students s on s.class_id=r.class_id
    join public.form_run_questions q on q.run_id=r.id
    where s.id=form_responses.student_id and r.id=form_responses.run_id
      and q.id=form_responses.run_question_id and r.status='open'));
alter policy form_responses_student_update_open on public.form_responses
  using (student_id in (select app_private.my_student_ids()) and exists (
    select 1 from public.form_runs r where r.id=form_responses.run_id and r.status='open'))
  with check (student_id in (select app_private.my_student_ids()) and exists (
    select 1 from public.form_runs r join public.students s on s.class_id=r.class_id
    join public.form_run_questions q on q.run_id=r.id
    where s.id=form_responses.student_id and r.id=form_responses.run_id
      and q.id=form_responses.run_question_id and r.status='open'));

drop policy if exists storage_board_student_board_reference_read on storage.objects;
create policy storage_board_student_board_reference_read on storage.objects
for select to authenticated
using (
  bucket_id = 'class-whiteboard'
  and exists (
    select 1
    from public.board_files bf
    where bf.owner_kind = 'student'
      and bf.student_id in (select app_private.my_student_ids())
      and bf.snapshot_path is not null
      and (
        storage.objects.name = bf.snapshot_path
        or storage.objects.name like (
          case
            when right(bf.snapshot_path, 5) = '.json'
              then left(bf.snapshot_path, length(bf.snapshot_path) - 5)
            else bf.snapshot_path
          end || '/assets/%'
        )
      )
  )
);

create or replace function public.mark_assignment_submitted_on_student_save()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if old.assignment_submitted_at is not null then
    new.assignment_submitted_at := old.assignment_submitted_at;
    return new;
  end if;

  if new.distribution_id is not null
    and new.student_id in (select app_private.my_student_ids())
    and exists (
      select 1
      from public.board_distributions d
      where d.id = new.distribution_id
        and d.distribution_kind = 'assignment'
    )
  then
    new.assignment_submitted_at := now();
  end if;

  return new;
end;
$$;

create or replace function public.commit_board_file_revision(
  p_row jsonb,
  p_expected_snapshot_path text,
  p_asset_paths text[]
)
returns public.board_files
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_result public.board_files;
  v_existing public.board_files;
  v_old_path text;
  v_old_asset text;
  v_asset text;
  v_uid uuid := (select auth.uid());
  v_cleanup_owner uuid;
begin
  if p_row->>'id' is null then raise exception 'Board ID is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('board-file:' || (p_row->>'id'), 0));

  if v_uid is null or (
    (p_row->>'owner_kind' = 'teacher' and nullif(p_row->>'teacher_id', '')::uuid = v_uid)
    or (p_row->>'owner_kind' = 'student' and (
      nullif(p_row->>'student_id', '')::uuid in (select app_private.my_student_ids())
      or exists (
        select 1
        from public.students s
        join public.classes c on c.id = s.class_id
        where s.id = nullif(p_row->>'student_id', '')::uuid
          and c.teacher_id = v_uid
      )
    ))
  ) is not true then
    raise exception 'Board owner is not accessible to caller' using errcode = '42501';
  end if;

  select * into v_existing
  from public.board_files
  where id = (p_row->>'id')::uuid
  for update;

  if found then
    if (
      (v_existing.owner_kind = 'teacher' and v_existing.teacher_id = v_uid)
      or (v_existing.owner_kind = 'student' and (
        v_existing.student_id in (select app_private.my_student_ids())
        or exists (
          select 1
          from public.students s
          join public.classes c on c.id = s.class_id
          where s.id = v_existing.student_id and c.teacher_id = v_uid
        )
      ))
    ) is not true then
      raise exception 'Existing board is not accessible to caller' using errcode = '42501';
    end if;
    v_old_path := v_existing.snapshot_path;
    if v_old_path is distinct from p_expected_snapshot_path then
      raise exception 'Board was changed by another save' using errcode = '40001';
    end if;
  end if;

  insert into public.board_files(
    id, owner_kind, teacher_id, student_id, class_id, folder_path, name,
    snapshot_path, thumbnail_path, source_board_id, shared_board_id, distribution_id,
    assignment_submitted_at, size_bytes, updated_at
  )
  values (
    (p_row->>'id')::uuid, p_row->>'owner_kind', nullif(p_row->>'teacher_id', '')::uuid,
    nullif(p_row->>'student_id', '')::uuid, nullif(p_row->>'class_id', '')::uuid,
    coalesce(p_row->>'folder_path', ''), p_row->>'name', p_row->>'snapshot_path',
    nullif(p_row->>'thumbnail_path', ''), nullif(p_row->>'source_board_id', '')::uuid,
    nullif(p_row->>'shared_board_id', '')::uuid, nullif(p_row->>'distribution_id', '')::uuid,
    nullif(p_row->>'assignment_submitted_at', '')::timestamptz,
    coalesce((p_row->>'size_bytes')::bigint, 0), now()
  )
  on conflict (id) do update set
    folder_path = excluded.folder_path,
    name = excluded.name,
    snapshot_path = excluded.snapshot_path,
    thumbnail_path = excluded.thumbnail_path,
    distribution_id = excluded.distribution_id,
    assignment_submitted_at = excluded.assignment_submitted_at,
    size_bytes = excluded.size_bytes,
    updated_at = now()
  returning * into v_result;

  if v_result.owner_kind = 'teacher' then
    v_cleanup_owner := v_result.teacher_id;
  else
    select c.teacher_id into v_cleanup_owner
    from public.classes c
    where c.id = v_result.class_id;
  end if;
  if v_cleanup_owner is null then
    raise exception 'Board cleanup owner could not be resolved';
  end if;

  foreach v_asset in array coalesce(p_asset_paths, array[]::text[]) loop
    if v_asset not like (
      case
        when v_result.owner_kind = 'teacher' then 'teachers/' || v_result.teacher_id::text || '/'
        else 'students/' || v_result.student_id::text || '/'
      end || '%'
    ) then
      raise exception 'Asset path is outside board owner prefix';
    end if;
    perform app_private.assert_storage_path_available(v_asset);
  end loop;

  for v_old_asset in
    select object_path
    from public.board_asset_references
    where board_file_id = v_result.id
      and not (object_path = any(coalesce(p_asset_paths, array[]::text[])))
  loop
    insert into public.storage_cleanup_jobs(
      bucket_id, object_path, path_kind, owner_id, reason
    ) values (
      'class-whiteboard', v_old_asset, 'object', v_cleanup_owner, 'unreferenced-board-asset'
    )
    on conflict (bucket_id, object_path) do update set
      owner_id = excluded.owner_id,
      not_before = greatest(public.storage_cleanup_jobs.not_before, now() + interval '24 hours'),
      updated_at = now()
    where public.storage_cleanup_jobs.state = 'queued';
  end loop;

  delete from public.board_asset_references where board_file_id = v_result.id;
  insert into public.board_asset_references(board_file_id, object_path)
    select v_result.id, x
    from unnest(coalesce(p_asset_paths, array[]::text[])) x
    on conflict do nothing;

  if v_old_path is not null
     and v_old_path <> v_result.snapshot_path
     and v_old_path not like 'shared/%' then
    insert into public.storage_cleanup_jobs(
      bucket_id, object_path, path_kind, owner_id, reason
    ) values (
      'class-whiteboard', v_old_path, 'object', v_cleanup_owner, 'superseded-board-revision'
    )
    on conflict (bucket_id, object_path) do update set
      owner_id = excluded.owner_id,
      not_before = greatest(public.storage_cleanup_jobs.not_before, now() + interval '24 hours'),
      updated_at = now()
    where public.storage_cleanup_jobs.state = 'queued';
  end if;

  return v_result;
end;
$$;

revoke all on function public.commit_board_file_revision(jsonb, text, text[])
  from public, anon;
grant execute on function public.commit_board_file_revision(jsonb, text, text[])
  to authenticated;

create or replace function public.enqueue_owned_board_cleanup(p_paths text[])
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  p text;
  n integer := 0;
  uid uuid := (select auth.uid());
  cleanup_owner uuid;
begin
  if uid is null or coalesce(array_length(p_paths, 1), 0) > 100 then
    raise exception 'Invalid cleanup request';
  end if;

  foreach p in array p_paths loop
    cleanup_owner := null;
    if p like ('teachers/' || uid::text || '/%') then
      cleanup_owner := uid;
    else
      select c.teacher_id into cleanup_owner
      from public.students s
      join public.classes c on c.id = s.class_id
      where p like ('students/' || s.id::text || '/%')
        and (s.id in (select app_private.my_student_ids()) or c.teacher_id = uid);
    end if;

    if cleanup_owner is null then
      raise exception 'Cleanup path is outside caller ownership';
    end if;

    insert into public.storage_cleanup_jobs(
      bucket_id, object_path, path_kind, owner_id, reason
    ) values (
      'class-whiteboard', p, 'object', cleanup_owner, 'abandoned-board-upload'
    )
    on conflict (bucket_id, object_path) do update set
      owner_id = excluded.owner_id,
      not_before = greatest(public.storage_cleanup_jobs.not_before, now() + interval '24 hours'),
      updated_at = now()
    where public.storage_cleanup_jobs.state = 'queued';
    n := n + 1;
  end loop;

  return n;
end;
$$;

revoke all on function public.enqueue_owned_board_cleanup(text[]) from public, anon;
grant execute on function public.enqueue_owned_board_cleanup(text[]) to authenticated;
