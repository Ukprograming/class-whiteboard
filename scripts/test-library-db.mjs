// Real migrations and RPCs in a private in-memory PostgreSQL instance.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createTestDB } from "./test-supabase-db-fixture.mjs";

const id = i => "f0000000-0000-4000-8000-" + String(i).padStart(12, "0");
const db = await createTestDB(async (pg, file) => {
  if (file !== "20261221114454_library_management.sql") return;
  await pg.exec(`
    insert into auth.users(id) values ('${id(1)}'),('${id(2)}'),('${id(3)}'),('${id(4)}'),('${id(5)}');
    insert into auth.sessions select id,id from auth.users;
    insert into public.profiles(id,role) values ('${id(1)}','teacher'),('${id(2)}','teacher'),
      ('${id(3)}','student'),('${id(4)}','student'),('${id(5)}','student');
    insert into classes(id,teacher_id,class_code,name) values
      ('${id(11)}','${id(1)}','TEST01','物理A'),('${id(12)}','${id(1)}','TEST02','物理B'),
      ('${id(13)}','${id(2)}','TEST03','物理C');
    insert into students(id,class_id,auth_user_id,student_login_id,display_name,auth_email,created_by) values
      ('${id(23)}','${id(11)}','${id(3)}','1','一郎','a@example.org','${id(1)}'),
      ('${id(24)}','${id(11)}','${id(4)}','2','二郎','b@example.org','${id(1)}'),
      ('${id(25)}','${id(13)}','${id(5)}','1','一郎','c@example.org','${id(2)}');
    insert into board_files(id,class_id,teacher_id,owner_kind,folder_path,name,snapshot_path,updated_at)
      values ('${id(31)}','${id(11)}','${id(1)}','teacher','/力学//%_//','落下.json','teachers/${id(1)}/old.json','2026-01-01'),
             ('${id(32)}','${id(11)}','${id(1)}','teacher','力学/他','別','teachers/${id(1)}/other.json','2026-01-01'),
             ('${id(33)}','${id(12)}','${id(1)}','teacher','力学/%_','落下.json','teachers/${id(1)}/other-class.json','2026-01-01');
  `);
});
const login = i => db.exec("reset role; set role authenticated; set test.uid='" + id(i) + "'");
const root = () => db.exec("reset role; set test.uid=''");
const service = () => db.exec("reset role; set role service_role; set test.uid=''");
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const first = async (...args) => (await rows(...args))[0];
const act = async (actions, klass = 11, student = null) => (await first(
  "select public.library_mutate($1,$2,$3::jsonb) as result", [id(klass), student && id(student), JSON.stringify(actions)]
)).result;
const directory = (op, item, extra) => ({ op, id: item, kind:"folder", ...extra });
const file = (op, item, extra) => ({ op, id: item, kind:"file", ...extra });
const mkdir = (name, folder_path = "") => ({ op:"mkdir", name, folder_path });
const getBoard = item => first("select * from board_files where id=$1", [item]);
const getDir = item => first("select * from board_folders where id=$1", [item]);
const commit = (row, expected = null, assets = []) => first(
  "select * from public.commit_board_file_revision($1::jsonb,$2,$3::text[])", [JSON.stringify(row),expected,assets]);
const denied = action => assert.rejects(action, {code:"42501"});
const duplicate = action => assert.rejects(action, {code:"23505"});

try {
  // Confirm the original cleanup ownership, queue grace and reference guards.
  for (const script of ["verify-storage-lifecycle", "verify-cleanup-ownership"]) {
    await db.exec(readFileSync("scripts/" + script + ".sql", "utf8"));
  }
  await login(1);
  const before = await getBoard(id(31));
  assert.equal(before.folder_path, "力学/%_");
  assert.equal(before.updated_at.getUTCFullYear(), 2026);
  assert.equal(before.updated_at.getUTCMonth(), 0);
  assert.equal((await rows("select id from board_folders")).length, 5);
  const subdir = await first("select id from board_folders where class_id=$1 and name='%_'", [id(11)]);
  await denied(db.exec("delete from board_files"));
  await denied(db.exec("update board_folders set name='x'"));
  await denied(db.exec("select app_private.library_purge(null,null,null)"));
  await denied(db.exec("select * from app_private.commit_board_file_revision(null,null,null)"));
  await denied(act([mkdir("x")],13));
  await denied(act([mkdir("x")],11,23));
  await assert.rejects(act([file("move",id(33),{name:"別クラス"})]), {code:"P0002"});
  await duplicate(act([mkdir("力学")]));
  await assert.rejects(act([mkdir("不正","../上")]), {code:"22023"});
  await assert.rejects(act([mkdir("不正/フォルダ")]), {code:"22023"});
  const [created,nested] = await act([mkdir("空"),{...mkdir("資料","空/子"),color:"#00ff22"}]);
  assert.equal(nested.color,"#00ff22");
  assert.equal((await act([{...mkdir("空"),if_not_exists:true}]))[0].id,created.id);
  await assert.rejects(act([directory("move",created.id,{folder_path:"空/子"})]), {code:"22023"});
  const [moved, favorite, opened] = await act([
    directory("move",subdir.id,{folder_path:"空",name:"物理"}),
    directory("meta",created.id,{color:"red",is_favorite:true,is_pinned:true}),
    file("open",id(31))
  ]);
  assert.equal(moved.name,"物理");
  assert.equal(favorite.color,"red");
  assert.ok(favorite.is_favorite && favorite.is_pinned && opened.last_opened_at);
  assert.equal((await getBoard(id(31))).folder_path,"空/物理");
  assert.equal((await getBoard(id(32))).folder_path,"力学/他");
  assert.equal((await getBoard(id(33))).folder_path,"力学/%_");
  const modified = (await getBoard(id(31))).updated_at;
  const [star] = await act([file("meta",id(31),{is_pinned:true,is_favorite:true}),file("open",id(31))]);
  assert.ok(star.is_favorite && star.is_pinned);
  assert.deepEqual((await getBoard(id(31))).updated_at,modified);
  await assert.rejects(commit({...before,expected_folder_path:before.folder_path},before.snapshot_path), {code:"40001"});
  await duplicate(commit({...before,id:id(34),name:"落下",folder_path:"空/物理"}));
  await duplicate(act([file("move",id(32),{folder_path:"空/物理",name:"落下"})]));
  await duplicate(act([mkdir("まとめて"),mkdir("まとめて")]));
  assert.equal(await first("select * from board_folders where name='まとめて'"), undefined);

  // An independently trashed child stays independent when its old parent
  // is trashed, replaced with another folder of that name, and restored.
  await act([directory("trash",nested.id),directory("trash",created.id)]);
  assert.equal((await getBoard(id(31))).trash_root_id,created.id);
  assert.equal((await getDir(nested.id)).trash_root_id,nested.id);
  await assert.rejects(act([file("purge",id(31))]));
  await assert.rejects(commit(before,before.snapshot_path), {code:"40001"});
  const [replacement] = await act([mkdir("空")]);
  await duplicate(act([directory("restore",created.id)]));
  await act([directory("restore",created.id,{name:"復元"})]);
  assert.equal((await getBoard(id(31))).folder_path,"復元/物理");
  assert.equal((await getDir(nested.id)).trash_root_id,nested.id);
  assert.equal((await getDir(replacement.id)).trashed_at,null);
  await act([directory("restore",nested.id)]);
  assert.equal((await getDir(nested.id)).folder_path,"空/子");
  await act([file("trash",id(31)),file("restore",id(31))]);
  assert.equal((await getBoard(id(31))).trashed_at,null);
  await assert.rejects(act([file("purge",id(31))]));

  // A distribution still creates a board per student and a real student
  // content save, alone, marks it submitted.
  await service();
  const sharePath = "shared/"+id(40)+"/snapshot.json";
  await rows("select * from copy_board_to_class_atomic($1,$2,$3,$4,$5,'課題','配布/課題','assignment')",
    [id(1),id(32),id(11),id(40),sharePath]);
  await login(1);
  await assert.rejects(act([file("trash",id(32))]), /配布/);
  await login(3);
  assert.equal(await getBoard(id(31)),undefined);
  assert.equal(await getDir(created.id),undefined);
  assert.equal((await rows("select id from board_folders")).length,2);
  const assigned = await first("select * from board_files where distribution_id is not null");
  const assignedFolder = await first("select id from board_folders where name='配布'");
  await denied(act([mkdir("別人")],11,24));
  await denied(act([mkdir("別人")],11));
  await denied(act([mkdir("連携前")],13,25));
  await assert.rejects(act([file("trash",assigned.id)],11,23), /配布/);
  await assert.rejects(act([directory("trash",assignedFolder.id)],11,23), /配布/);
  await act([file("open",assigned.id),file("meta",assigned.id,{is_favorite:true}),
    directory("move",assignedFolder.id,{name:"教材"})],11,23);
  const personal = await getBoard(assigned.id);
  assert.equal(personal.folder_path,"教材/課題");
  assert.equal(personal.assignment_submitted_at,null);
  await login(1);
  const teacherSave = await commit({...personal,name:"先生の改名",folder_path:"変更",
    snapshot_path:"students/"+id(23)+"/teacher.json"},sharePath);
  assert.equal(teacherSave.folder_path,"教材/課題");
  assert.equal(teacherSave.name,"課題");
  assert.equal(teacherSave.assignment_submitted_at,null);
  await login(3);
  const submitted = await commit({...teacherSave,snapshot_path:"students/"+id(23)+"/student.json"},teacherSave.snapshot_path);
  assert.ok(submitted.assignment_submitted_at);
  const asset = "students/"+id(23)+"/"+id(41)+"/assets/figure.png";
  const copied = await commit({...submitted,id:id(41),name:"自主学習",folder_path:"保管/整理",
    snapshot_path:"students/"+id(23)+"/"+id(41)+"/revisions/one.json"},null,[asset]);
  assert.equal(copied.distribution_id,null);
  assert.equal(copied.source_board_id,null);
  assert.equal(copied.assignment_submitted_at,null);
  const store = await first("select id from board_folders where name='保管'");
  await act([directory("trash",store.id),directory("purge",store.id)],11,23);
  assert.equal(await getBoard(id(41)),undefined);
  await assert.rejects(commit(copied,copied.snapshot_path), {code:"40001"});
  await root();
  const jobs = await rows("select * from storage_cleanup_jobs where reason='purged-library-board'");
  assert.deepEqual(jobs.map(j=>j.object_path).sort(),[asset,copied.snapshot_path].sort());
  assert.ok(jobs.every(j => j.owner_id===id(1) && j.state==="queued" && j.not_before > j.created_at));

  // A linked login can organize only its linked folders. Unlink invalidates
  // both reads and writes without deleting the second student's work.
  await login(5);
  const ticket = await first("select student_class_link('issue',$1) as id",[id(3)]);
  await login(3);
  await rows("select student_class_link('join',$1)",[ticket.id]);
  const [linked] = await act([mkdir("他クラス")],13,25);
  assert.equal((await getDir(linked.id)).name,"他クラス");
  await rows("select student_class_link('leave')");
  assert.equal(await getDir(linked.id),undefined);
  await denied(act([directory("trash",linked.id)],13,25));
  await login(5);
  assert.equal((await getDir(linked.id)).name,"他クラス");

  // Exercise both expiry entry points with the same owner, including an
  // unexpired replacement tree at a previously trashed path.
  await login(1);
  await act([directory("trash",created.id),directory("trash",replacement.id)]);
  await root();
  for (const table of ["board_files","board_folders"]) {
    await rows("update "+table+" set trashed_at=now()-interval '31 days' where trash_root_id=$1",[created.id]);
  }
  await service();
  await rows("select public.enqueue_stale_storage_uploads()");
  await login(1);
  assert.equal(await getDir(created.id),undefined);
  assert.equal(await getBoard(id(31)),undefined);
  assert.ok(await getDir(replacement.id));
  await root();
  await rows("update board_folders set trashed_at=now()-interval '31 days' where trash_root_id=$1",[replacement.id]);
  await login(1);
  await act([]);
  assert.equal(await getDir(replacement.id),undefined);
  assert.ok(await getBoard(id(33)));
  console.log("Library migrations, ownership, folder trees, assignments, purge and cleanup verified in PostgreSQL.");
} catch (e) {
  console.error(e.message,e.detail,e.where,e.stack?.slice(0,750));
  process.exitCode = 1;
} finally {
  await db.close();
}
