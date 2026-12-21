import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { createTestDB } from "./test-supabase-db-fixture.mjs";
import { copyLibraryItems } from "../public/js/library-transfer.mjs";
import { assertMediaSize, RESUMABLE_UPLOAD_THRESHOLD } from "../public/js/media-limits.mjs";

// Run the browser board API against the actual migrations, including RLS and
// revision RPCs. Only HTTP, authentication and Storage bytes are fixtures.
const db = await createTestDB();
const sql = async (query, args) => (await db.query(query, args)).rows;
const id = i => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const stored = new Map();
const downloads = new Map();
let user;
async function login(i) {
  user = { id: id(i), app_metadata: { role: i === 1 ? "teacher" : "student" } };
  await db.exec("reset role; set role authenticated; set test.uid='" + id(i) + "'");
}
class Query {
  constructor(table) { this.table = table; this.filters = []; this.ordering = []; this.args = []; }
  select(fields) { this.fields = fields; return this; }
  eq(field, value) { this.filters.push(field + "=$" + this.args.push(value)); return this; }
  is(field, value) { assert.equal(value, null); this.filters.push(field + " is null"); return this; }
  order(field, options) { this.ordering.push(field + (options?.ascending === false ? " desc" : "")); return this; }
  limit(count) { this.tail = " limit " + count; return this; }
  range(start, end) { this.tail = " offset " + start + " limit " + (end + 1 - start); return this; }
  async run() {
    const query = "select " + this.fields + " from public." + this.table +
      " where " + this.filters.join(" and ") + (this.ordering.length ? " order by " + this.ordering.join(",") : "") + (this.tail || "");
    return { data: JSON.parse(JSON.stringify(await sql(query, this.args))) };
  }
  async maybeSingle() { const { data } = await this.run(); assert(data.length <= 1); return { data: data[0] }; }
  then(resolve, reject) { return this.run().then(resolve, reject); }
}
const storage = {
  async upload(path, blob) {
    assert(!stored.has(path), "Storage revisions and media must be immutable");
    await sql("insert into storage.objects(bucket_id,name) values('class-whiteboard',$1)", [path]);
    stored.set(path, blob);
    return {};
  },
  async download(path) {
    downloads.set(path, (downloads.get(path) || 0) + 1);
    const rows = await sql("select name from storage.objects where name=$1", [path]);
    return rows.length && stored.has(path) ? { data: stored.get(path) } : { error: new Error("missing asset") };
  },
  async list(dir, { search }) {
    const path = dir + "/" + search;
    const rows = await sql("select name from storage.objects where name=$1", [path]);
    return { data: rows.map(() => ({ name: search })) };
  },
};
const client = {
  auth: { getUser: async () => ({ data: { user } }) },
  from: table => new Query(table),
  storage: { from: () => storage },
  rpc(name, params) {
    async function invoke() {
      try {
        if (name === "library_mutate") {
          const [row] = await sql("select library_mutate($1,$2,$3::jsonb) as data",
            [params.p_class_id, params.p_student_id, JSON.stringify(params.p_actions)]);
          return row;
        }
        if (name === "enqueue_owned_board_cleanup") {
          await sql("select enqueue_owned_board_cleanup($1::text[])", [params.p_paths]);
          return {};
        }
        assert.equal(name, "commit_board_file_revision");
        const [data] = await sql("select * from commit_board_file_revision($1::jsonb,$2,$3::text[])",
          [JSON.stringify(params.p_row), params.p_expected_snapshot_path, params.p_asset_paths]);
        return { data };
      } catch (error) { return { error }; }
    }
    return name === "commit_board_file_revision" ? { single: invoke } : invoke();
  },
};
const context = vm.createContext({
  supabase: client, supabaseEnabled: true, STORAGE_BUCKET: "class-whiteboard", crypto, Blob, fetch, URL,
  recordDiagnostic() {}, callFunction: async () => {}, normalizeClassCode: v => v.toUpperCase(),
  getSessionOrThrow: async () => ({ user }), assertSupabase() {}, assertMediaSize,
  RESUMABLE_UPLOAD_THRESHOLD, copyLibraryItems,
});
const source = readFileSync("public/js/supabase-api.js", "utf8");
vm.runInContext(source.slice(source.indexOf("async function getClassByCode("), source.indexOf("const STUDENT_HINTS_KEY"))
  .replace("export const boardApi =", "globalThis.boardApi ="), context);
const api = context.boardApi;
const teacherA = { classCode: "CLSA", role: "teacher" };
const teacherB = { classCode: "CLSB", role: "teacher" };
const studentA = { classCode: "CLSA", role: "student", studentId: id(12) };
const studentB = { classCode: "CLSB", role: "student", studentId: id(13) };
const diagram = () => ({ kind: "image", assetKey: "diagram", imageDataUrl: "data:image/png;base64,aW1hZ2U=" });
const board = () => ({ pages: [
  { boardData: { objects: [diagram()] } },
  { boardData: {
    background: { dataUrl: "data:image/jpeg;base64,Ymc=" },
    objects: [{ kind: "video", videoDataUrl: "data:video/mp4;base64,dmlkZW8=" },
      { kind: "audio", videoDataUrl: "data:audio/wav;base64,YXVkaW8=" }],
  } },
  { boardData: { objects: [diagram()] } },
] });
const save = (scope, folderPath, fileName, extra = {}) =>
  api.saveBoard({ ...scope, folderPath, fileName, boardData: { objects: [] }, ...extra });
const json = async path => JSON.parse(await stored.get(path).text());

try {
  for (const i of [1, 2, 3]) {
    await sql("insert into auth.users(id) values ($1)", [id(i)]);
    await sql("insert into auth.sessions(id,user_id) values ($1,$1)", [id(i)]);
    await sql("insert into profiles(id,role) values ($1,$2)", [id(i), i === 1 ? "teacher" : "student"]);
    if (i === 1) continue;
    await sql("insert into classes(id,teacher_id,class_code,name) values ($1,$2,$3,'物理')",
      [id(i), id(1), i === 2 ? "CLSA" : "CLSB"]);
    await sql("insert into students(id,auth_user_id,class_id,student_login_id,display_name,auth_email,created_by) " +
      "values ($1,$2,$2,'01','生徒',$3,$4)", [id(i + 10), id(i), i + "@example.org", id(1)]);
  }
  await login(1);
  const [folder] = await api.manageLibrary(teacherA, "mkdir", [], { path: "力学" });
  const [empty] = await api.manageLibrary(teacherA, "mkdir", [], { path: "力学/空" });
  assert.equal(empty.path, "力学/空");
  const [colored] = await api.manageLibrary(teacherA, "update", [folder], { favorite: true, pinned: true, color: "#18c" });
  assert(colored.favorite && colored.pinned && colored.color === "#18c");
  const original = await save(teacherA, "力学/実験", "自由落下.json", { boardData: board() });
  original.assetReferences.forEach(a => URL.revokeObjectURL(a.imageObjectUrl || a.objectUrl || a.videoObjectUrl));
  const initial = await api.readLibrary(teacherA);
  assert.equal(initial.folders.length, 3);
  assert.equal(initial.files.length, 1);
  assert.equal((await api.listFolders(teacherA)).folders.length, 3);
  const [file] = initial.files;
  assert.equal(file.folderPath, "力学/実験");
  const [opened] = await api.manageLibrary(teacherA, "open", [file]);
  assert(opened.lastOpenedAt);
  assert.equal(+new Date(opened.lastUpdated), +new Date(file.lastUpdated));
  await assert.rejects(save(teacherA, file.folderPath, "自由落下"), /同じ名前/);
  await assert.rejects(api.copyLibrary(teacherA, [folder], { ...teacherA, folderPath: empty.path }), /コピーできません/);

  // The overlapping selection must produce one file, its parent and the empty folder.
  const progress = [];
  const copied = await api.copyLibrary(teacherA, [folder, file, empty], teacherB,
    { onProgress: status => progress.push(status) });
  assert.equal(copied.copied, 4);
  assert.equal(progress.at(-1).done, progress.at(-1).total);
  const dest = await api.readLibrary(teacherB);
  assert(dest.folders.some(f => f.path === "力学/空"));
  assert(dest.folders.some(f => f.path === "力学" && f.color === "#18c"));
  const [clone] = dest.files;
  assert.notEqual(clone.fileId, file.fileId);
  const pages = (await json(clone.snapshotPath)).pages;
  assert.equal(pages[2].boardData.objects[0].assetPath, pages[0].boardData.objects[0].assetPath);
  assert.equal(downloads.get(original.assetReferences[0].assetPath), 1, "a repeated image only downloads once");
  const media = [pages[0].boardData.objects[0], pages[1].boardData.background, ...pages[1].boardData.objects];
  for (const [i, asset] of media.entries()) {
    assert(asset.assetPath.startsWith("teachers/" + id(1) + "/" + clone.fileId + "/assets/"));
    assert.equal(await stored.get(asset.assetPath).text(), ["image", "bg", "video", "audio"][i]);
  }
  const destination = { ...teacherB, folderPath: file.folderPath };
  assert.equal((await api.copyLibrary(teacherA, [file], destination, { conflict: "skip" })).skipped, 1);
  assert((await api.copyLibrary(teacherA, [file], destination, { onConflict: () => "cancel" })).cancelled);
  let elsewhere;
  await assert.rejects(api.copyLibrary(teacherA, [file], destination, {
    async onConflict({ existing }) {
      [elsewhere] = await api.manageLibrary(teacherB, "move", [existing], { folderPath: "" });
      return "overwrite";
    },
  }), /変更されました/);
  await api.manageLibrary(teacherB, "move", [elsewhere], { folderPath: file.folderPath });
  await api.copyLibrary(teacherA, [file], destination, {
    onConflict: async ({ name, path, existing }) => {
      assert.equal(name, "自由落下");
      assert.equal(path, file.folderPath);
      assert.equal(existing.fileId, clone.fileId);
      return "overwrite";
    },
  });
  const [overwritten] = await api.listLibrary(teacherB);
  assert.equal(overwritten.fileId, clone.fileId);
  assert.notEqual(overwritten.snapshotPath, clone.snapshotPath);
  // Explicit overwrite never targets the source itself.
  await api.copyLibrary(teacherB, [overwritten], destination, { conflict: "overwrite" });
  await api.copyLibrary(teacherB, [overwritten], destination);
  const names = (await api.listLibrary(teacherB)).map(item => item.fileName);
  assert(names.includes("自由落下 のコピー.json") && names.includes("自由落下 のコピー (2).json"));

  const [renamed] = await api.manageLibrary(teacherB, "rename", [overwritten], { name: "落下" });
  assert.equal(renamed.fileName, "落下.json");
  await assert.rejects(api.manageLibrary(teacherB, "trash", [overwritten]), /変更されました/);
  const [moved] = await api.manageLibrary(teacherB, "move", [renamed], { folderPath: "力学/空" });
  const afterMove = await save(teacherB, "力学/実験", "古い名前", { fileId: moved.fileId });
  assert.equal(afterMove.fileName, "落下.json");
  assert.equal(afterMove.folderPath, "力学/空");
  const bfolder = dest.folders.find(f => f.path === "力学");
  const [trash] = await api.manageLibrary(teacherB, "trash", [bfolder]);
  assert.equal(trash.trashRoot, bfolder.folderId);
  assert.equal((await api.listLibrary(teacherB)).length, 0);
  assert.equal((await api.listBoards(destination)).files.length, 0);
  assert.equal((await api.listFolders(teacherB)).folders.length, 0);
  assert((await api.readLibrary(teacherB)).files.every(f => f.trashRoot === bfolder.folderId));
  await assert.rejects(api.loadBoard({ ...teacherB, fileId: moved.fileId }), /ゴミ箱/);
  await assert.rejects(save(teacherB, "", "削除済み", { fileId: moved.fileId }), /ゴミ箱/);
  await api.manageLibrary(teacherB, "restore", [trash]);
  assert.equal((await api.listLibrary(teacherB)).length, 3);
  const [deleted] = await api.manageLibrary(teacherB, "trash", [moved]);
  await api.manageLibrary(teacherB, "delete", [deleted]);
  await assert.rejects(save(teacherB, "", "削除済み", { fileId: moved.fileId }), /ゴミ箱/);
  assert.equal((await api.listLibrary(teacherB)).length, 2);

  // Missing media cannot commit a broken file. Earlier completed copies are
  // reported so the UI can distinguish them from the failed item.
  const missing = (await json(file.snapshotPath)).pages[1].boardData.objects[0].assetPath;
  const mediaBlob = stored.get(missing);
  stored.delete(missing);
  await assert.rejects(api.copyLibrary(teacherA, [empty, file], teacherB),
    error => error.partial?.copied === 1 && /missing asset/.test(error.message));
  stored.set(missing, mediaBlob);
  assert.equal((await api.listLibrary(teacherB)).length, 2);
  const partial = (await api.readLibrary(teacherB)).folders.find(f => f.path === empty.name);
  await api.manageLibrary(teacherB, "trash", [partial]);
  await db.exec("reset role");
  await sql("update board_folders set trashed_at=now()-interval '31 days' where id=$1", [partial.folderId]);
  await login(1);
  assert(!(await api.readLibrary(teacherB)).folders.some(f => f.folderId === partial.folderId));

  // One Undo call returns a mixed selection to different parent folders.
  const notes = await save(teacherB, "", "旧資料.json");
  const answer = await save(teacherB, "未整理", "旧解答.json");
  const together = await api.manageLibrary(teacherB, "move", [notes, answer], { folderPath: "一時" });
  assert(together.every(item => item.folderPath === "一時"));
  const apart = await api.manageLibrary(teacherB, "move", together, { folderPaths: ["", "未整理"] });
  assert.equal(apart[0].folderPath, "");
  assert.equal(apart[1].folderPath, "未整理");
  const removed = await api.manageLibrary(teacherB, "trash", apart);
  await save(teacherB, "未整理", "旧解答");
  await assert.rejects(api.manageLibrary(teacherB, "restore", removed), /同じ名前/);
  assert.equal((await api.readLibrary(teacherB)).files.filter(f => f.trashedAt).length, 2,
    "a conflict must roll back the entire batch");
  const restored = await api.manageLibrary(teacherB, "restore", removed, { names: [undefined, "旧解答（復元）"] });
  assert.equal(restored[0].fileName, "旧資料.json");
  assert.equal(restored[1].fileName, "旧解答（復元）.json");
  assert(restored.every(f => !f.trashedAt));

  await db.exec("reset role");
  const shared = "shared/" + id(40) + "/snapshot.json";
  const sharedPath = "shared/" + id(40) + "/snapshot/assets/diagram.png";
  await storage.upload(sharedPath, new Blob(["図"], { type: "image/png" }));
  await storage.upload(shared, new Blob([JSON.stringify({ objects: [
    { kind: "text", text: "課題" }, { kind: "image", assetPath: sharedPath },
  ] })]));
  await sql("select * from copy_board_to_class_atomic($1,$2,$3,$4,$5,$6,$7,'assignment')",
    [id(1), file.fileId, id(2), id(40), shared, "授業", "課題"]);
  await login(1);
  await assert.rejects(api.copyLibrary(studentA, [file], studentB), /自分のファイル/);
  await assert.rejects(api.manageLibrary(teacherA, "trash", [folder]), /配布/);
  await login(3);
  const [{ ticket }] = await sql("select student_class_link('issue',$1) as ticket", [id(2)]);
  await login(2);
  await sql("select student_class_link('join',$1)", [ticket]);
  const [assignment] = await api.listLibrary(studentA);
  assert(assignment.distributionId);
  await api.manageLibrary(studentA, "open", [assignment]);
  await api.copyLibrary(studentA, [assignment], { ...studentB, folderPath: "整理" }, { preservePath: true });
  const [personal] = await api.listLibrary(studentB);
  assert(!personal.distributionId);
  assert.equal(personal.folderPath, "整理/" + assignment.folderPath);
  assert(personal.snapshotPath.startsWith("students/" + id(13) + "/"));
  const openedCopy = (await api.loadBoard({ ...studentB, fileId: personal.fileId })).boardData.objects;
  assert.equal(openedCopy[0].text, "課題");
  assert(openedCopy[1].assetPath.startsWith("students/" + id(13) + "/"));
  assert.equal(await stored.get(openedCopy[1].assetPath).text(), "図");
  URL.revokeObjectURL(openedCopy[1].imageObjectUrl);
  const [beforeSubmit] = await sql("select assignment_submitted_at from board_files where id=$1", [assignment.fileId]);
  assert.equal(beforeSubmit.assignment_submitted_at, null);
  console.log("Library API verified against local Postgres: CRUD, trash, conflicts, multi-page media and linked student assignment copies.");
} finally {
  await db.close();
}
