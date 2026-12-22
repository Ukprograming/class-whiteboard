-- A login is a Supabase user. students.id remains the owner of one class's
-- files, responses, assignments and storage, including all pre-migration data.
-- Keep the pre-upgrade membership rows only for this transaction. Take the
-- write lock before reading so a concurrent registration cannot be skipped.
set local lock_timeout = '5s';
lock table public.students in share row exclusive mode;
create temporary table original_student_memberships on commit drop as
  select * from public.students;

create table public.student_accounts (
  auth_user_id uuid primary key references public.profiles(id) on delete cascade,
  login_id text not null unique,
  auth_email text not null unique,
  roster_id text not null,
  reset_pending_until timestamptz,
  unique(auth_user_id, login_id)
);
alter table public.student_accounts enable row level security;
revoke all on public.student_accounts from public, anon, authenticated;
grant select,update(reset_pending_until) on public.student_accounts to service_role;

-- Reserve "." for generated IDs. No existing roster ID can contain it.
-- Every ambiguous old ID gets a suffix, even if passwords happen to match.
insert into public.student_accounts(auth_user_id,login_id,auth_email,roster_id)
select auth_user_id, case when count(*) over w = 1 then student_login_id
  else student_login_id || '.' || row_number() over (partition by student_login_id order by created_at,id)::text end,
  auth_email,student_login_id
from public.students window w as (partition by student_login_id);

alter table public.students
  drop constraint students_auth_user_id_key,
  add constraint students_account_class_key unique(auth_user_id,class_id),
  alter column auth_email drop not null,
  add column account_login_id text;
alter table public.students disable trigger students_touch_updated_at;
update public.students s set account_login_id = a.login_id
  from public.student_accounts a where a.auth_user_id=s.auth_user_id;
alter table public.students enable trigger students_touch_updated_at;
alter table public.students
  alter column account_login_id set not null,
  add constraint students_account_fk foreign key (auth_user_id,account_login_id)
    references public.student_accounts(auth_user_id,login_id) on delete cascade;
alter table public.classes add column code_join_enabled boolean not null default false;

do $verify$
begin
  if exists (
    select 1 from pg_temp.original_student_memberships prior
    full join public.students s on s.id=prior.id
    left join public.student_accounts a on a.auth_user_id=s.auth_user_id
    where to_jsonb(prior) is distinct from (to_jsonb(s)-'account_login_id')
       or a.auth_email is distinct from prior.auth_email
       or a.roster_id is distinct from prior.student_login_id
       or a.login_id is distinct from s.account_login_id
  ) then raise exception 'Original student records or account mapping changed'; end if;
end;
$verify$;

-- Only the original registration has an auth_email. Additional memberships
-- inherit a stable login ID and never create a second password or Auth user.
create function app_private.set_student_account() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  candidate text := new.student_login_id;
  suffix bigint := 0;
begin
  if new.auth_email is not null then
    perform pg_advisory_xact_lock(hashtextextended('student-login:' || candidate, 0));
    if exists (select 1 from public.student_accounts where roster_id=candidate) then
      select count(*) into suffix from public.student_accounts where roster_id=candidate;
      loop
        suffix := suffix + 1;
        candidate := new.student_login_id || '.' || suffix::text;
        exit when not exists (select 1 from public.student_accounts where login_id=candidate);
      end loop;
    end if;
    insert into public.student_accounts(auth_user_id,login_id,auth_email,roster_id)
      values(new.auth_user_id,candidate,new.auth_email,new.student_login_id);
  end if;
  select login_id into strict new.account_login_id from public.student_accounts
    where auth_user_id=new.auth_user_id;
  return new;
end;
$$;
revoke all on function app_private.set_student_account() from public,anon,authenticated;
create trigger set_student_account before insert on public.students
  for each row execute function app_private.set_student_account();
create index student_accounts_roster_idx on public.student_accounts(roster_id);

-- Only the Edge login handler may resolve a login to an Auth address.
-- The old class-scoped form is also used to verify a separate registration.
create function public.resolve_student_login(p_login text,p_code text default null)
returns table(auth_user_id uuid,auth_email text)
language sql stable security invoker set search_path='' as $$
  select a.auth_user_id,a.auth_email from public.student_accounts a
  where (p_code is null and a.login_id=p_login and exists (
    select 1 from public.students s where s.auth_user_id=a.auth_user_id and s.active
  )) or (p_code is not null and exists (
    select 1 from public.students s join public.classes c on c.id=s.class_id
    where s.auth_user_id=a.auth_user_id and s.active and c.class_code=p_code
      and (s.student_login_id=p_login or (strpos(p_login,'.')>0 and a.login_id=p_login))
  ));
$$;
revoke all on function public.resolve_student_login(text,text) from public,anon,authenticated;
grant execute on function public.resolve_student_login(text,text) to service_role;

-- Preserve the anchor of existing verified links. After removal of the
-- original class an account can still sign in with its remaining memberships.
create or replace function app_private.current_student_id() returns uuid
language sql stable security definer set search_path='' as $$
  select s.id from public.students s where s.auth_user_id=auth.uid() and s.active
    order by s.auth_email is null,s.created_at,s.id limit 1;
$$;
create or replace function app_private.my_student_ids() returns setof uuid
language sql stable security definer set search_path='' as $$
  select s.id from public.students s where s.active and s.auth_user_id in (
      select auth.uid()
      union
      select peer.auth_user_id from app_private.student_link_members a
      join app_private.student_link_members b on b.group_id=a.group_id
      join public.students peer on peer.id=b.student_id and peer.class_id=b.class_id and peer.active
      where a.student_id=app_private.current_student_id()
  );
$$;

-- The existing ticket procedure locks the same advisory key as code joins.
-- No two credentials in a linked group may own rows in the same class.
create function app_private.check_linked_classes() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select 1 from public.students me
    join public.students mine on mine.auth_user_id=me.auth_user_id
    join public.students other on other.class_id=mine.class_id
    join public.students peer on peer.auth_user_id=other.auth_user_id
    join app_private.student_link_members b on b.student_id=peer.id
    where me.id=new.student_id and b.group_id=new.group_id and b.student_id<>new.student_id
  ) then raise exception 'Overlapping class memberships'; end if;
  return new;
end;
$$;
revoke all on function app_private.check_linked_classes() from public,anon,authenticated;
create trigger check_linked_classes before insert on app_private.student_link_members
  for each row execute function app_private.check_linked_classes();

create or replace function app_private.detach_student_login() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_schema='auth' then
    update public.student_accounts set reset_pending_until=null
      where auth_user_id=old.id and reset_pending_until is not null;
    delete from app_private.student_link_tickets where student_id in
      (select id from public.students where auth_user_id=old.id);
    delete from app_private.student_link_members where student_id in
      (select id from public.students where auth_user_id=old.id);
  else
    delete from app_private.student_link_tickets where student_id=old.id;
    delete from app_private.student_link_members where student_id=old.id;
  end if;
  return new;
end;
$$;

create function app_private.join_student_class(p_code text,p_separate boolean) returns text
language plpgsql security definer set search_path='' as $$
declare
  uid uuid := auth.uid();
  target public.classes%rowtype;
  me public.students%rowtype;
  roster text;
begin
  if uid is null or not exists(select 1 from auth.sessions where user_id=uid
    and id=(auth.jwt()->>'session_id')::uuid) then
    raise exception 'Active login required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('class-whiteboard:student-link',0));
  select * into target from public.classes where class_code=upper(trim(p_code))
    and not archived for share;
  if not found then return 'unavailable'; end if;
  perform 1 from public.profiles where id=uid and role='student' for update;
  if not found then raise exception 'Student required' using errcode='42501'; end if;
  select * into me from public.students where id=app_private.current_student_id();
  if not found then raise exception 'Active student required' using errcode='42501'; end if;
  if exists(select 1 from public.students s where s.class_id=target.id
    and s.id in (select app_private.my_student_ids())) then return 'already_joined'; end if;
  if not target.code_join_enabled then return 'unavailable'; end if;
  if exists(select 1 from public.students s where s.class_id=target.id
    and s.auth_user_id in (select auth_user_id from public.students
      where id in (select app_private.my_student_ids()))) then return 'unavailable'; end if;
  select roster_id into roster from public.student_accounts where auth_user_id=uid
    and (reset_pending_until is null or reset_pending_until<=now());
  if not found then return 'reset_pending'; end if;
  -- A roster match never grants access to an existing student's files.
  -- When two different students have the same old number, create a separate
  -- classroom key only after the student explicitly chooses a fresh entry.
  if exists(select 1 from public.students where class_id=target.id and student_login_id=roster) then
    if p_separate is not true then return 'conflict'; end if;
    roster := left(roster,15) || '_' || left(gen_random_uuid()::text,8);
  end if;
  insert into public.students(auth_user_id,class_id,student_login_id,display_name,created_by)
    values(uid,target.id,roster,me.display_name,target.teacher_id)
    on conflict do nothing;
  if not found then return 'conflict'; end if;
  return 'joined';
end;
$$;
create function public.join_student_class(p_code text,p_separate boolean default false) returns text
language sql security invoker set search_path='' as $$
  select app_private.join_student_class(p_code,p_separate);
$$;
revoke all on function app_private.join_student_class(text,boolean),public.join_student_class(text,boolean) from public,anon;
grant execute on function app_private.join_student_class(text,boolean),public.join_student_class(text,boolean) to authenticated;

-- Serialize the ownership check with code joins. The password trigger clears
-- this short reservation on success. If Auth is unavailable it expires.
create function public.begin_student_password_reset(p_teacher_id uuid,p_student_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
  uid uuid;
begin
  select s.auth_user_id into uid from public.students s join public.classes c on c.id=s.class_id
    where s.id=p_student_id and c.teacher_id=p_teacher_id and s.active for share of c;
  if not found then return null; end if;
  perform 1 from public.profiles where id=uid and role='student' for update;
  if not found or not exists(select 1 from public.students where id=p_student_id and auth_user_id=uid and active)
    or exists(select 1 from public.students s join public.classes c on c.id=s.class_id
      where s.auth_user_id=uid and c.teacher_id<>p_teacher_id) then return null; end if;
  update public.student_accounts set reset_pending_until=now()+interval '2 minutes'
    where auth_user_id=uid and (reset_pending_until is null or reset_pending_until<=now());
  if not found then return null; end if;
  return uid;
end;
$$;
revoke all on function public.begin_student_password_reset(uuid,uuid) from public,anon,authenticated;
grant execute on function public.begin_student_password_reset(uuid,uuid) to service_role;

-- The caller separately verifies the teacher password before removal. Only
-- the last membership queues deletion of the Auth user in the Edge Function.
create function public.remove_student_membership(p_teacher_id uuid,p_student_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
  uid uuid;
begin
  select s.auth_user_id into strict uid from public.students s
    join public.classes c on c.id=s.class_id
    where s.id=p_student_id and c.teacher_id=p_teacher_id for share of c;
  perform 1 from public.profiles where id=uid and role='student' for update;
  if not found then raise exception 'Student required'; end if;
  perform public.enqueue_student_storage_cleanup(p_teacher_id,p_student_id);
  if exists(select 1 from public.students where auth_user_id=uid and id<>p_student_id) then
    delete from public.students where id=p_student_id and auth_user_id=uid;
    return null;
  end if;
  -- A failing Auth deletion can be retried. No new join may race it.
  update public.students set active=false where id=p_student_id and auth_user_id=uid;
  return uid;
end;
$$;
revoke all on function public.remove_student_membership(uuid,uuid) from public,anon,authenticated;
grant execute on function public.remove_student_membership(uuid,uuid) to service_role;

create or replace function public.begin_management_deletion(p_teacher_id uuid, p_kind text, p_target_id uuid)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  v_job uuid;
  v_classes uuid[];
  v_students uuid[];
  v_users uuid[];
  v_boards uuid[];
  v_storage jsonb;
begin
  -- Serializes concurrent requests, including account deletion versus class deletion.
  perform pg_advisory_xact_lock(hashtextextended('management-delete:' || p_teacher_id::text, 0));
  select id into v_job from public.management_deletion_jobs
    where teacher_id = p_teacher_id and target_kind = p_kind and target_id = p_target_id;
  if found then return v_job; end if;
  perform 1 from public.profiles where id = p_teacher_id and role = 'teacher' for update;
  if not found then raise exception 'Teacher account is required' using errcode = '42501'; end if;
  if p_kind not in ('class','teacher') or p_kind is null
    or (p_kind = 'teacher' and p_target_id is distinct from p_teacher_id) then
    raise exception 'Invalid deletion target' using errcode = '42501';
  end if;
  perform 1 from public.classes where teacher_id = p_teacher_id
    and (p_kind = 'teacher' or id = p_target_id) for update;
  select coalesce(array_agg(id), '{}') into v_classes from public.classes
    where teacher_id = p_teacher_id and (p_kind = 'teacher' or id = p_target_id);
  if p_kind = 'class' and cardinality(v_classes) <> 1 then
    raise exception 'Class is not owned by caller' using errcode = '42501';
  end if;
  -- Serialize against enrollment and single-student removal, then keep Auth
  -- and the profile for every student who still has another membership.
  perform 1 from public.profiles where id in (
    select auth_user_id from public.students where class_id=any(v_classes)
  ) order by id for update;
  select coalesce(array_agg(id), '{}') into v_students
    from public.students where class_id=any(v_classes);
  select array(select distinct s.auth_user_id from public.students s
    where s.id=any(v_students) and not exists (
      select 1 from public.students other where other.auth_user_id=s.auth_user_id
        and not (other.class_id=any(v_classes))
    )) into v_users;
  select coalesce(array_agg(b.id), '{}') into v_boards from public.board_files b
    where (b.student_id = any(v_students) or (b.teacher_id = p_teacher_id
      and (p_kind = 'teacher' or b.class_id = any(v_classes))))
    and not exists (select 1 from public.board_distributions d
      where d.source_board_id = b.id and not (d.class_id = any(v_classes)))
    and not exists (select 1 from public.shared_boards s
      where s.source_board_id = b.id and not (s.class_id = any(v_classes)));

  select coalesce(jsonb_agg(jsonb_build_object('object_path', path, 'path_kind', kind)), '[]')
  into v_storage from (
    select 'students/' || unnest(v_students)::text as path, 'prefix' as kind
    union select 'shared/' || id::text, 'prefix' from public.board_distributions where class_id = any(v_classes)
    union select 'shared/' || id::text, 'prefix' from public.shared_boards where class_id = any(v_classes)
    union select 'teachers/' || p_teacher_id::text, 'prefix' where p_kind = 'teacher'
    union select 'teachers/' || p_teacher_id::text || '/' || id::text, 'prefix'
      from public.board_files where id = any(v_boards) and owner_kind = 'teacher'
    union select snapshot_path, 'object' from public.board_files where id = any(v_boards)
    union select thumbnail_path, 'object' from public.board_files where id = any(v_boards)
    union select object_path, 'object' from public.board_asset_references where board_file_id = any(v_boards)
    union select q.image_path, 'object' from public.form_run_questions q
      join public.form_runs r on r.id = q.run_id where r.class_id = any(v_classes)
    union select object_path, path_kind from public.storage_cleanup_jobs
      where p_kind = 'teacher' and owner_id = p_teacher_id
        and app_private.storage_cleanup_responsible_owner(object_path, owner_id) = p_teacher_id
    union select t->>'object_path', t->>'path_kind' from public.management_deletion_jobs j,
      lateral jsonb_array_elements(j.remaining_storage) t
      where p_kind = 'teacher' and j.teacher_id = p_teacher_id
  ) targets where path is not null;

  -- Delete children explicitly before SET NULL FKs can trip board integrity triggers.
  delete from public.board_files where student_id = any(v_students);
  delete from public.board_distributions where class_id = any(v_classes);
  delete from public.shared_boards where class_id = any(v_classes);
  delete from public.board_files where id = any(v_boards);
  update public.board_files set class_id = null where class_id = any(v_classes);
  delete from public.students where id = any(v_students);
  delete from public.profiles where id = any(v_users);
  delete from public.classes where id = any(v_classes);
  if p_kind = 'teacher' then
    -- Existing class-deletion jobs may still hold Auth IDs after their rows disappeared.
    select array(select distinct x from (
      select unnest(v_users) x union all
      select unnest(remaining_users) from public.management_deletion_jobs where teacher_id = p_teacher_id
    ) ids where x <> p_teacher_id) into v_users;
    delete from public.profiles where id = p_teacher_id;
    v_users := array_append(v_users, p_teacher_id);
  end if;
  insert into public.management_deletion_jobs(teacher_id, target_kind, target_id, remaining_storage, remaining_users)
    values(p_teacher_id, p_kind, p_target_id, v_storage, v_users) returning id into v_job;
  return v_job;
end;
$$;
