-- A path still identifies the parent, just as in the original save dialog.
-- Stable IDs let an empty folder, a renamed folder and a trash entry survive
-- refreshes. A trash tree is keyed by its root ID, never by a reusable path.
alter table public.board_files
  add column is_favorite boolean not null default false,
  add column is_pinned boolean not null default false,
  add column last_opened_at timestamptz,
  add column trashed_at timestamptz,
  add column trash_root_id uuid,
  add constraint board_file_trash_pair check ((trashed_at is null) = (trash_root_id is null));

create table public.board_folders (
  id uuid primary key default gen_random_uuid(),
  class_id uuid not null references public.classes(id) on delete cascade,
  owner_kind text not null,
  teacher_id uuid references public.profiles(id) on delete cascade,
  student_id uuid references public.students(id) on delete cascade,
  folder_path text not null default '',
  name text not null check (name <> '' and strpos(name,'/') = 0),
  color text check (color ~ '^[#A-Za-z0-9_-]{1,32}$'),
  is_favorite boolean not null default false,
  is_pinned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  trashed_at timestamptz,
  trash_root_id uuid,
  check ((trashed_at is null) = (trash_root_id is null)),
  check ((owner_kind = 'student' and teacher_id is null and student_id is not null)
      or (owner_kind = 'teacher' and teacher_id is not null and student_id is null))
);
create unique index board_folders_live_path on public.board_folders
  (class_id, owner_kind, coalesce(student_id,teacher_id), folder_path, name) where trashed_at is null;
create index board_folders_teacher on public.board_folders(teacher_id,class_id);
create index board_folders_student on public.board_folders(student_id,class_id);
create index board_folders_trash on public.board_folders(trashed_at,trash_root_id) where trashed_at is not null;
create index board_files_trash on public.board_files(trashed_at,trash_root_id) where trashed_at is not null;

alter table public.board_folders enable row level security;
revoke all on public.board_folders from public, anon, authenticated;
grant select on public.board_folders to authenticated, service_role;
create policy library_folder_read on public.board_folders for select to authenticated
using (
  (owner_kind = 'teacher' and teacher_id = (select auth.uid()))
  or (owner_kind = 'student' and exists (
    select 1 from public.students s join public.classes c on c.id=s.class_id
    where s.id=board_folders.student_id and s.class_id=board_folders.class_id and
      (s.id in (select app_private.my_student_ids()) or c.teacher_id = (select auth.uid()))
  ))
);
-- Only the revision and library RPCs can mutate client-visible metadata.
-- In particular a direct DELETE must not cascade into assignment history.
revoke insert,update,delete on public.board_files from public, anon, authenticated;

-- Opening a file, starring it or moving a folder must never submit homework.
drop trigger board_files_mark_assignment_submitted on public.board_files;
create trigger board_files_mark_assignment_submitted before update on public.board_files
for each row when (old.snapshot_path is distinct from new.snapshot_path)
execute function public.mark_assignment_submitted_on_student_save();
drop trigger board_files_touch_updated_at on public.board_files;

-- Match normalizeFolderPath() on existing paths without changing their dates.
update public.board_files set folder_path = regexp_replace(btrim(btrim(folder_path),'/'),'/+','/','g')
where folder_path <> regexp_replace(btrim(btrim(folder_path),'/'),'/+','/','g');
create trigger board_files_touch_updated_at before update on public.board_files
for each row when (old.snapshot_path is distinct from new.snapshot_path or
                   old.folder_path <> new.folder_path or old.name <> new.name)
execute function public.touch_updated_at();
create trigger board_folders_touch_updated_at before update on public.board_folders
for each row when (old.folder_path <> new.folder_path or old.name <> new.name)
execute function public.touch_updated_at();

create function app_private.library_ensure_folders(p_class uuid, p_teacher uuid, p_student uuid, p_path text)
returns void language plpgsql set search_path='' as $$
declare part text; parent text := '';
begin
  if p_class is null or p_path = '' then return; end if;
  foreach part in array string_to_array(p_path,'/') loop
    insert into public.board_folders(class_id,owner_kind,teacher_id,student_id,folder_path,name)
    values(p_class,case when p_student is null then 'teacher' else 'student' end,
      p_teacher,p_student,parent,part) on conflict do nothing;
    parent := concat_ws('/',nullif(parent,''),part);
  end loop;
end;
$$;
revoke all on function app_private.library_ensure_folders(uuid,uuid,uuid,text) from public,anon,authenticated;
do $$
declare f record;
begin
  for f in select distinct class_id,teacher_id,student_id,folder_path
    from public.board_files where folder_path <> '' and class_id is not null
  loop
    perform app_private.library_ensure_folders(f.class_id,f.teacher_id,f.student_id,f.folder_path);
  end loop;
end;
$$;

-- One lock per classroom and owner serializes saves, drops and empty-folder
-- creation. This also covers incoming files from the distribution service.
create function app_private.library_lock(p_class uuid,p_student uuid) returns void
language sql set search_path='' as $$
  select pg_advisory_xact_lock(hashtextextended('library:'||p_class::text||':'||coalesce(p_student::text,'teacher'),0))
$$;
revoke all on function app_private.library_lock(uuid,uuid) from public,anon,authenticated;
create function app_private.library_insert_board() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.class_id is null then return new; end if;
  perform app_private.library_lock(new.class_id,new.student_id);
  new.folder_path := regexp_replace(btrim(btrim(new.folder_path),'/'),'/+','/','g');
  perform app_private.library_ensure_folders(new.class_id,new.teacher_id,new.student_id,new.folder_path);
  return new;
end;
$$;
revoke all on function app_private.library_insert_board() from public,anon,authenticated;
create trigger board_files_ensure_folders before insert on public.board_files
for each row execute function app_private.library_insert_board();

-- Keep pre-existing duplicates and repeated assignment titles readable.
-- New private files, copy destinations and renames must be unambiguous.
create function app_private.library_check_target(p_class uuid,p_student uuid,p_folder text,p_name text,p_id uuid,p_is_folder boolean)
returns void language plpgsql set search_path='' as $$
begin
  if p_name is null or length(btrim(p_name)) not between 1 and 255 or p_name in ('.','..')
    or p_name ~ '[/[:cntrl:]]' or p_folder ~ '(^/|/$|//|(^|/)\.{1,2}(/|$)|[[:cntrl:]])'
    or octet_length(concat_ws('/',nullif(p_folder,''),case when p_is_folder then p_name end)) > 1800 then
    raise exception '名前またはフォルダーの場所が正しくありません。' using errcode='22023';
  end if;
  if p_is_folder then
    if exists(select 1 from public.board_folders where class_id=p_class and student_id is not distinct from p_student
        and folder_path=p_folder and name=p_name and id is distinct from p_id and trashed_at is null) then
      raise exception '同じ名前のフォルダーがあります。' using errcode='23505';
    end if;
  elsif exists(select 1 from public.board_files where class_id=p_class and student_id is not distinct from p_student
      and folder_path=p_folder and id is distinct from p_id and trashed_at is null
      and regexp_replace(name,'\.json$','','i')=regexp_replace(p_name,'\.json$','','i')) then
    raise exception '同じ名前のファイルがあります。' using errcode='23505';
  end if;
end;
$$;
revoke all on function app_private.library_check_target(uuid,uuid,text,text,uuid,boolean) from public,anon,authenticated;

-- Preserve the existing asset-reference transaction and its cleanup rules.
-- Check a revision against the folder/name observed before the upload too.
alter function public.commit_board_file_revision(jsonb,text,text[]) set schema app_private;
revoke all on function app_private.commit_board_file_revision(jsonb,text,text[]) from public,anon,authenticated;
create function public.commit_board_file_revision(p_row jsonb,p_expected_snapshot_path text,p_asset_paths text[])
returns public.board_files language plpgsql security definer set search_path='' as $$
declare
  v_class uuid := (p_row->>'class_id')::uuid;
  v_student uuid := nullif(p_row->>'student_id','')::uuid;
  v_teacher uuid := nullif(p_row->>'teacher_id','')::uuid;
  v_id uuid := (p_row->>'id')::uuid;
  v_folder text := coalesce(p_row->>'folder_path','');
  v_name text := p_row->>'name';
  v_previous public.board_files;
  v_review boolean;
begin
  select c.teacher_id=auth.uid() and v_student is not null into v_review
    from public.classes c left join public.students s on s.id=v_student and s.class_id=c.id
    where c.id=v_class and not c.archived and (
      (v_student is null and v_teacher=c.teacher_id and v_teacher=auth.uid())
      or (s.active and v_teacher is null and
        (c.teacher_id=auth.uid() or s.id in (select app_private.my_student_ids()))));
  if not found or auth.uid() is null then raise exception '保存先を確認できません。' using errcode='42501'; end if;
  perform app_private.library_lock(v_class,v_student);
  perform pg_advisory_xact_lock(hashtextextended('board-file:' || v_id::text, 0));
  select * into v_previous from public.board_files where id=v_id for update;
  if found then
    if v_previous.class_id is distinct from v_class or v_previous.student_id is distinct from v_student
      or v_previous.teacher_id is distinct from v_teacher or v_previous.trashed_at is not null
      or (p_row ? 'expected_name' and p_row->>'expected_name' is distinct from v_previous.name)
      or (p_row ? 'expected_folder_path' and p_row->>'expected_folder_path' is distinct from v_previous.folder_path)
    then raise exception 'ファイルの場所か名前が変更されました。' using errcode='40001'; end if;
    -- A teacher can annotate a student's file, without reorganizing the student's library.
    if v_review then
      v_folder := v_previous.folder_path;
      v_name := v_previous.name;
    end if;
  elsif p_expected_snapshot_path is not null or v_review
      or exists (select 1 from public.board_folders where id=v_id) then
    raise exception '保存先が見つかりません。' using errcode='40001';
  end if;
  if v_previous.name is distinct from v_name or v_previous.folder_path is distinct from v_folder then
    perform app_private.library_check_target(v_class,v_student,v_folder,v_name,v_id,false);
  end if;
  -- Copies never inherit distribution, submission or shared-board state.
  p_row := p_row || jsonb_build_object('name',v_name,'folder_path',v_folder,
    'source_board_id',v_previous.source_board_id,'distribution_id',v_previous.distribution_id,
    'assignment_submitted_at',v_previous.assignment_submitted_at,'shared_board_id',v_previous.shared_board_id);
  return app_private.commit_board_file_revision(p_row,p_expected_snapshot_path,p_asset_paths);
end;
$$;
revoke all on function public.commit_board_file_revision(jsonb,text,text[]) from public,anon;
grant execute on function public.commit_board_file_revision(jsonb,text,text[]) to authenticated;
