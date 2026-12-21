-- A path still identifies the parent, just as in the original save dialog.
-- Stable IDs let an empty folder, a renamed folder and a trash entry survive
-- refreshes. A trash tree is keyed by its root ID, never by a reusable path.
-- Take a transaction-local copy of the original columns under the same lock
-- as ALTER TABLE. Abort the migration if anything but path normalization changes.
set local lock_timeout = '5s';
lock table public.board_files in access exclusive mode;
create temporary table library_original_files on commit drop as
  select id, to_jsonb(b) || jsonb_build_object('folder_path',
    regexp_replace(btrim(btrim(folder_path),'/'),'/+','/','g')) as expected
  from public.board_files b;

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
declare title text := case when p_is_folder then p_name else regexp_replace(p_name,'\.json$','','i') end;
begin
  if title is null or length(btrim(title)) not between 1 and 255 or btrim(title) in ('.','..')
    or p_name ~ '[/\\[:cntrl:]]' or p_folder ~ '(^/|/$|//|(^|/)\.{1,2}(/|$)|[[:cntrl:]])'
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
      and regexp_replace(name,'\.json$','','i')=title) then
    raise exception '同じ名前のファイルがあります。' using errcode='23505';
  end if;
end;
$$;
revoke all on function app_private.library_check_target(uuid,uuid,text,text,uuid,boolean) from public,anon,authenticated;

-- Preserve the existing asset-reference transaction and its cleanup rules.
-- Check a revision against the folder/name observed before the upload too.
alter function public.commit_board_file_revision(jsonb,text,text[]) set schema app_private;
revoke all on function app_private.commit_board_file_revision(jsonb,text,text[]) from public,anon,authenticated;
create function app_private.library_commit_revision(p_row jsonb,p_expected_snapshot_path text,p_asset_paths text[])
returns public.board_files language plpgsql security definer set search_path='' as $$
declare
  v_class uuid := (p_row->>'class_id')::uuid;
  v_student uuid := nullif(p_row->>'student_id','')::uuid;
  v_teacher uuid := nullif(p_row->>'teacher_id','')::uuid;
  v_id uuid := (p_row->>'id')::uuid;
  v_folder text := btrim(coalesce(p_row->>'folder_path',''));
  v_name text := btrim(p_row->>'name');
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
revoke all on function app_private.library_commit_revision(jsonb,text,text[]) from public,anon;
grant execute on function app_private.library_commit_revision(jsonb,text,text[]) to authenticated;
create function public.commit_board_file_revision(p_row jsonb,p_expected_snapshot_path text,p_asset_paths text[])
returns public.board_files language sql security invoker set search_path='' as $$
  select app_private.library_commit_revision(p_row,p_expected_snapshot_path,p_asset_paths)
$$;
revoke all on function public.commit_board_file_revision(jsonb,text,text[]) from public,anon;
grant execute on function public.commit_board_file_revision(jsonb,text,text[]) to authenticated;

-- Never allow a race between distributing an original and trashing it.
create function app_private.library_distribution_source() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform 1 from public.board_files where id=new.source_board_id and trashed_at is null
    and teacher_id=new.teacher_id for update;
  if not found then raise exception '配布元のファイルを確認してください。'; end if;
  return new;
end;
$$;
revoke all on function app_private.library_distribution_source() from public,anon,authenticated;
create trigger library_distribution_source before insert or update of source_board_id on public.board_distributions
for each row execute function app_private.library_distribution_source();

-- Both manual purge and expiry use the same durable, reference-checked cleanup
-- queue. No Storage API call belongs in this transaction. A NULL root only
-- includes rows older than the retention period.
create function app_private.library_purge(p_class uuid,p_student uuid,p_root uuid)
returns void language plpgsql set search_path='' as $$
declare v_teacher uuid; v_files uuid[];
begin
  perform app_private.library_lock(p_class,p_student);
  select teacher_id into v_teacher from public.classes where id=p_class;
  select array_agg(id) into v_files from public.board_files
    where class_id=p_class and student_id is not distinct from p_student and trashed_at is not null
      and (p_student is not null or teacher_id=v_teacher)
      and (trash_root_id=p_root or (p_root is null and trashed_at <= now()-interval '30 days'));
  if v_files is not null then
    perform 1 from public.board_files where id=any(v_files) for update;
    if exists(select 1 from public.board_distributions where source_board_id=any(v_files))
      or exists(select 1 from public.board_files where id=any(v_files) and distribution_id is not null) then
      raise exception '配布中のファイルは削除できません。';
    end if;
    insert into public.storage_cleanup_jobs(bucket_id,object_path,path_kind,owner_id,reason)
    select distinct 'class-whiteboard',path,kind,v_teacher,'purged-library-board'
    from (
      select snapshot_path as path,'object' as kind from public.board_files where id=any(v_files)
      union all select thumbnail_path,'object' from public.board_files where id=any(v_files)
      union all select object_path,'object' from public.board_asset_references where board_file_id=any(v_files)
      -- Legacy uploads may pre-date the asset reference table.
      union all select (case when student_id is null then 'teachers/'||teacher_id::text
        else 'students/'||student_id::text end)||'/'||id::text||'/assets','prefix'
        from public.board_files where id=any(v_files) and snapshot_path not like '%/revisions/%'
    ) paths where path is not null and path not like 'shared/%'
    on conflict (bucket_id,object_path) do update set
      not_before=greatest(public.storage_cleanup_jobs.not_before,now()+interval '24 hours'),
      owner_id=excluded.owner_id,updated_at=now()
      where public.storage_cleanup_jobs.state='queued';
    delete from public.board_files where id=any(v_files);
  end if;
  delete from public.board_folders where class_id=p_class and student_id is not distinct from p_student
    and (p_student is not null or teacher_id=v_teacher) and trashed_at is not null
    and (trash_root_id=p_root or (p_root is null and trashed_at <= now()-interval '30 days'));
end;
$$;
revoke all on function app_private.library_purge(uuid,uuid,uuid) from public,anon,authenticated;

-- A single operation applies to a root and all *its* descendants. Segment
-- boundaries are literal, so % and _ in folder names are not SQL wildcards.
create function app_private.library_action(p_class uuid,p_teacher uuid,p_student uuid,a jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  op text := a->>'op';
  is_dir boolean := a->>'kind'='folder';
  item uuid := (a->>'id')::uuid;
  target jsonb;
  parent text;
  label text;
  old_path text;
  new_path text;
  restoring boolean := op='restore';
  trashing boolean := op='trash';
begin
  if op='mkdir' then
    parent := btrim(coalesce(a->>'folder_path',''));
    label := btrim(a->>'name');
    if coalesce((a->>'if_not_exists')::boolean,false) then
      select to_jsonb(d) into target from public.board_folders d
        where class_id=p_class and teacher_id is not distinct from p_teacher
          and student_id is not distinct from p_student and trashed_at is null
          and folder_path=parent and name=label;
      if found then return target; end if;
    end if;
    perform app_private.library_check_target(p_class,p_student,parent,label,null,true);
    perform app_private.library_ensure_folders(p_class,p_teacher,p_student,parent);
    insert into public.board_folders as d(class_id,owner_kind,teacher_id,student_id,folder_path,name,color)
      values(p_class,case when p_student is null then 'teacher' else 'student' end,
        p_teacher,p_student,parent,label,nullif(a->>'color',''))
      returning to_jsonb(d) into target;
    return target;
  end if;

  if is_dir then
    select to_jsonb(d) into target from public.board_folders d where id=item and class_id=p_class
      and teacher_id is not distinct from p_teacher and student_id is not distinct from p_student for update;
  elsif a->>'kind'='file' then
    select to_jsonb(b) into target from public.board_files b where id=item and class_id=p_class
      and teacher_id is not distinct from p_teacher and student_id is not distinct from p_student for update;
  end if;
  if target is null then raise exception '対象の項目が見つかりません。' using errcode='P0002'; end if;
  if (target->>'trashed_at' is not null) <> (op in ('restore','purge'))
      or (target->>'trash_root_id')::uuid <> item then
    raise exception 'ゴミ箱の状態が変わりました。一覧を更新してください。';
  end if;
  if (a ? 'expected_name' and a->>'expected_name' is distinct from target->>'name')
    or (a ? 'expected_folder_path' and a->>'expected_folder_path' is distinct from target->>'folder_path') then
    raise exception '名前または場所が変わりました。一覧を更新してください。' using errcode='40001';
  end if;

  if op='purge' then
    perform app_private.library_purge(p_class,p_student,item);
    return target;
  elsif op='open' and not is_dir then
    update public.board_files set last_opened_at=now() where id=item;
  elsif op='meta' then
    if is_dir then
      update public.board_folders set
        color=case when a ? 'color' then nullif(a->>'color','') else color end,
        is_favorite=coalesce((a->>'is_favorite')::boolean,is_favorite),
        is_pinned=coalesce((a->>'is_pinned')::boolean,is_pinned)
        where id=item;
    else
      update public.board_files set is_favorite=coalesce((a->>'is_favorite')::boolean,is_favorite),
        is_pinned=coalesce((a->>'is_pinned')::boolean,is_pinned)
        where id=item;
    end if;
  elsif op in ('move','restore','trash') then
    parent := target->>'folder_path';
    label := target->>'name';
    old_path := concat_ws('/',nullif(parent,''),label);
    if not trashing then
      parent := coalesce(btrim(a->>'folder_path'),parent);
      label := coalesce(btrim(a->>'name'),label);
      if is_dir and (parent=old_path or starts_with(parent,old_path||'/')) then
        raise exception 'フォルダーは自身の中には移動できません。' using errcode='22023';
      end if;
      perform app_private.library_check_target(p_class,p_student,parent,label,item,is_dir);
      perform app_private.library_ensure_folders(p_class,p_teacher,p_student,parent);
    end if;
    new_path := concat_ws('/',nullif(parent,''),label);
    if is_dir then
      if octet_length(new_path)>octet_length(old_path) and exists (
        select 1 from public.board_folders where class_id=p_class
          and teacher_id is not distinct from p_teacher and student_id is not distinct from p_student
          and (folder_path=old_path or starts_with(folder_path,old_path||'/'))
          and (case when restoring then trash_root_id=item else trashed_at is null end)
          and octet_length(new_path||substr(folder_path,length(old_path)+1)||'/'||name)>1800
      ) then raise exception '移動先のフォルダーの階層が深すぎます。' using errcode='22023'; end if;
      update public.board_folders set
        folder_path=case when id=item then parent else new_path||substr(folder_path,length(old_path)+1) end,
        name=case when id=item then label else name end,
        trashed_at=case when trashing then now() end,
        trash_root_id=case when trashing then item end
      where class_id=p_class and teacher_id is not distinct from p_teacher and student_id is not distinct from p_student
        and (id=item or folder_path=old_path or starts_with(folder_path,old_path||'/'))
        and (case when restoring then trash_root_id=item else trashed_at is null end);
    end if;
    update public.board_files set
      folder_path=case when is_dir then new_path||substr(folder_path,length(old_path)+1) else parent end,
      name=case when is_dir then name else label end,
      trashed_at=case when trashing then now() end,
      trash_root_id=case when trashing then item end
    where class_id=p_class and teacher_id is not distinct from p_teacher and student_id is not distinct from p_student
      and (case when is_dir then folder_path=old_path or starts_with(folder_path,old_path||'/') else id=item end)
      and (case when restoring then trash_root_id=item else trashed_at is null end);
    if trashing and exists(select 1 from public.board_files b
      where b.trash_root_id=item and (b.distribution_id is not null
        or exists(select 1 from public.board_distributions d where d.source_board_id=b.id))) then
      raise exception '配布されたファイルや配布元のファイルはゴミ箱に移動できません。';
    end if;
  else
    raise exception '不明な操作です。' using errcode='22023';
  end if;
  if is_dir then
    select to_jsonb(d) into target from public.board_folders d where id=item;
  else
    select to_jsonb(b) into target from public.board_files b where id=item;
  end if;
  return target;
end;
$$;
revoke all on function app_private.library_action(uuid,uuid,uuid,jsonb) from public,anon,authenticated;

-- The caller chooses one library. Every action is resolved against it again
-- under lock, with all-or-nothing semantics for a multiple selection.
create function app_private.library_mutate(p_class_id uuid,p_student_id uuid,p_actions jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_teacher uuid; action jsonb; result jsonb[] := '{}';
begin
  if jsonb_typeof(p_actions) is distinct from 'array' or jsonb_array_length(p_actions)>1000 then
    raise exception '一度の操作は1000件までです。' using errcode='22023';
  end if;
  if p_student_id is null then
    select teacher_id into v_teacher from public.classes where id=p_class_id and teacher_id=auth.uid() and not archived;
    if not found then raise exception '担当クラスが見つかりません。' using errcode='42501'; end if;
  elsif not exists(select 1 from public.students s join public.classes c on c.id=s.class_id
    where s.id=p_student_id and s.class_id=p_class_id and s.active and not c.archived
      and s.id in (select app_private.my_student_ids())) then
    raise exception '本人のクラスを選択してください。' using errcode='42501';
  end if;
  perform app_private.library_lock(p_class_id,p_student_id);
  if jsonb_array_length(p_actions)=0 then
    perform app_private.library_purge(p_class_id,p_student_id,null);
    return '[]'::jsonb;
  end if;
  for action in select value from jsonb_array_elements(p_actions) with ordinality order by ordinality loop
    result := array_append(result,app_private.library_action(p_class_id,v_teacher,p_student_id,action));
  end loop;
  return to_jsonb(result);
end;
$$;
revoke all on function app_private.library_mutate(uuid,uuid,jsonb) from public,anon;
grant execute on function app_private.library_mutate(uuid,uuid,jsonb) to authenticated;
create function public.library_mutate(p_class_id uuid,p_student_id uuid,p_actions jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select app_private.library_mutate(p_class_id,p_student_id,p_actions)
$$;
revoke all on function public.library_mutate(uuid,uuid,jsonb) from public,anon;
grant execute on function public.library_mutate(uuid,uuid,jsonb) to authenticated;

-- Reuse the maintenance worker even on installations without pg_cron. This
-- routine is never callable through an authenticated user's browser session.
create function app_private.expire_library_trash()
returns void language plpgsql security definer set search_path='' as $$
declare scope record;
begin
  for scope in
    select class_id,student_id from public.board_files where trashed_at <= now()-interval '30 days' and class_id is not null
    union
    select class_id,student_id from public.board_folders where trashed_at <= now()-interval '30 days'
    order by 1,2 limit 500
  loop
    perform app_private.library_purge(scope.class_id,scope.student_id,null);
  end loop;
end;
$$;
revoke all on function app_private.expire_library_trash() from public,anon,authenticated;
grant execute on function app_private.expire_library_trash() to service_role;
alter function public.enqueue_stale_storage_uploads(interval,integer) set schema app_private;
create function public.enqueue_stale_storage_uploads(
  p_older_than interval default interval '48 hours',p_limit integer default 500
) returns integer language plpgsql security invoker set search_path='' as $$
begin
  perform app_private.expire_library_trash();
  return app_private.enqueue_stale_storage_uploads(p_older_than,p_limit);
end;
$$;
revoke all on function public.enqueue_stale_storage_uploads(interval,integer) from public,anon,authenticated;
grant execute on function public.enqueue_stale_storage_uploads(interval,integer) to service_role;
do $$
begin
  if exists(select 1 from pg_extension where extname='pg_cron') then
    perform cron.schedule('class-whiteboard-trash-expiry','27 16 * * *','select app_private.expire_library_trash()');
  end if;
end;
$$;

do $$
begin
  if exists (
    select 1 from pg_temp.library_original_files original
    full join public.board_files b using(id)
    where original.expected is distinct from
      (to_jsonb(b) - array['is_favorite','is_pinned','last_opened_at','trashed_at','trash_root_id'])
      or b.trashed_at is not null
  ) or exists (
    select 1 from public.board_files b
    where b.class_id is not null and b.folder_path <> '' and not exists (
      select 1 from public.board_folders d
      where d.class_id=b.class_id and d.teacher_id is not distinct from b.teacher_id
      and d.student_id is not distinct from b.student_id and d.trashed_at is null
      and concat_ws('/',nullif(d.folder_path,''),d.name)=b.folder_path
    )
  ) then raise exception 'Library migration would change existing files or lose folder associations'; end if;
end;
$$;
