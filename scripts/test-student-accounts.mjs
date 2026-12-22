import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { createTestDB } from "./test-supabase-db-fixture.mjs";

const id = n => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const db = await createTestDB(async (db, migration) => {
  if (!migration.endsWith("_student_accounts.sql")) return;
  // Include identical IDs, existing saved work, and a verified link BEFORE upgrade.
  for (const n of [1, 2, 3, 4, 5, 6, 7]) {
    await db.query("insert into auth.users(id,encrypted_password) values($1,'unchanged')", [id(n)]);
    await db.query("insert into auth.sessions values($1,$1)", [id(n)]);
    await db.query("insert into profiles(id,role) values($1,$2)", [id(n), n < 3 ? "teacher" : "student"]);
    if (n < 3) continue;
    await db.query("insert into classes(id,teacher_id,class_code,name) values ($1,$2,$3,'物理')",
      [id(n), id(n < 6 ? 1 : 2), "CODE" + n]);
    if (n >= 6) continue;
    await db.query(`insert into students(id,auth_user_id,class_id,student_login_id,display_name,auth_email,created_by)
      values($1,$2,$2,$3,'同じ名前',$4,$5)`, [id(n+10), id(n), n === 5 ? "solo" : "same", n + "@example.org", id(1)]);
    const path = "students/" + id(n+10) + "/saved.json";
    await db.query(`insert into board_files(id,owner_kind,class_id,student_id,name,folder_path,snapshot_path)
      values ($1,'student',$2,$3,'実験','力学',$4)`, [id(n+20), id(n), id(n+10), path]);
    await db.query("insert into storage.objects(bucket_id,name) values('class-whiteboard',$1)", [path]);
  }
  for (const n of [3,5]) await db.query("insert into app_private.student_link_members(student_id,class_id,group_id) values($1,$2,$3)",
    [id(n+10),id(n),id(99)]);
});
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args) => (await rows(sql, args))[0];
const login = n => db.exec("reset role; set role authenticated; set test.uid='" + id(n) + "'");
const service = () => db.exec("reset role; set role service_role");
const join = async code => (await one("select join_student_class($1) as result", [code])).result;
const resolve = (name, code = null) => one("select * from resolve_student_login($1,$2)", [name,code]);
const resetPassword = async (teacher,studentId) => (await one(
  "select begin_student_password_reset($1,$2) as uid",[id(teacher),studentId])).uid;
const classes = async () => (await rows("select class_code from classes order by class_code")).map(c => c.class_code);

// Run the Edge handler against its real lookup RPC. Auth tokens and passwords
// are local fixtures, not requests to a Supabase project.
async function loginEndpoint() {
  let handle, attempts = 0;
  const source = path => readFileSync("supabase/functions/" + path + ".ts", "utf8");
  const context = vm.createContext({
    Request, Response, crypto,
    Deno: { serve(handler) { handle = handler; } },
    getAdminClient: () => ({ rpc(name, args) {
      assert.equal(name, "resolve_student_login");
      return { maybeSingle: async () => ({ data: await resolve(args.p_login,args.p_code) }) };
    } }),
    getPasswordVerificationClient: () => ({ auth: {
      async signInWithPassword({ email, password }) {
        attempts++;
        const n = Number(email.split("@")[0]);
        if (password === "rate") return { error: { status: 429 }, data: {} };
        if (!n || password !== "test-password") return { error: { status: 400 }, data: {} };
        return { data: { session: { access_token: "session-" + n, refresh_token: "refresh" },
          user: { id: id(n), app_metadata: { role: "student" } } } };
      },
    } }),
  });
  vm.runInContext(stripTypeScriptTypes([
    source("_shared/cors"),source("_shared/supabase").split("export function normalizeCode").slice(1)
      .map(t => "function normalizeCode" + t).join(""),
    source("student-login/index").replace(/import [^;]+;/g, ""),
  ].join("\n").replace(/^export /gm, "")), context);
  const post = (studentLoginId, classCode, password = "test-password") => handle(new Request("https://example.invalid", {
    method:"POST", body:JSON.stringify({studentLoginId, classCode, password}),
  }));
  const ok = await post(" SoLo ");
  assert.equal(ok.headers.get("cache-control"),"no-store");
  assert.deepEqual(await ok.json(),{ok:true,access_token:"session-5",refresh_token:"refresh"});
  assert.equal((await (await post("same.1")).json()).access_token, "session-3");
  assert.equal((await (await post("SAME", " code4 ")).json()).access_token, "session-4");
  const denied = await post("same");
  assert.equal(denied.status,401);
  assert.deepEqual(await denied.json(), await (await post("solo",null,"bad")).json());
  assert.equal((await post("solo", null, "rate")).status, 429);
  assert.equal(attempts,6);
}
try {
  await service();
  assert.equal((await resolve("solo")).auth_user_id,id(5));
  assert.equal(await resolve("same"),undefined);
  assert.equal((await resolve("same.1")).auth_user_id,id(3));
  assert.equal((await resolve("same","CODE4")).auth_user_id,id(4));
  await loginEndpoint();
  await db.exec("reset role; set role anon");
  await assert.rejects(resolve("solo"));
  await assert.rejects(join("CODE6"));
  await login(3);
  await assert.rejects(resolve("solo"));
  await assert.rejects(rows("select * from student_accounts"));
  await assert.rejects(resetPassword(1,id(13)));
  assert.deepEqual(await classes(), ["CODE3","CODE5"]);
  assert.deepEqual(await rows("select id,student_id,folder_path,snapshot_path from board_files order by id"),
    [3,5].map(n=>({id:id(n+20),student_id:id(n+10),folder_path:"力学",snapshot_path:"students/"+id(n+10)+"/saved.json"})));
  assert.equal((await rows("select * from storage.objects")).length,2);
  assert.equal(await join("CODE6"),"unavailable");
  await login(2);
  await assert.rejects(join("CODE6"));
  await db.exec("update classes set code_join_enabled=true");
  await login(1);
  await db.exec("update classes set code_join_enabled=true where class_code='CODE4'");
  await login(3);
  assert.equal(await join("CODE4"),"conflict");
  assert.equal(await join("CODE5"),"already_joined");
  assert.equal(await join(" code6 "),"joined");
  assert.equal(await join("CODE6"),"already_joined");
  assert.deepEqual(await classes(),["CODE3","CODE5","CODE6"]);
  const added = await one("select * from students where class_id=$1",[id(6)]);
  assert.equal(added.account_login_id,"same.1");
  assert.equal(added.student_login_id,"same");
  assert.equal(added.auth_user_id,id(3));
  await service();
  assert.equal(await resetPassword(1,id(13)),null);
  assert.equal(await resetPassword(2,added.id),null);
  assert.equal(await resetPassword(2,id(14)),null);
  assert.equal(await resetPassword(1,id(14)),id(4));
  await login(4);
  assert.equal(await join("CODE6"),"reset_pending");
  await db.exec("reset role; update auth.users set encrypted_password='reset' where id='"+id(4)+"'");
  await login(3);
  const savedPath = "students/" + added.id + "/after.json";
  await rows("insert into storage.objects(bucket_id,name) values('class-whiteboard',$1)",[savedPath]);
  await rows("select * from commit_board_file_revision($1::jsonb,null,array[]::text[])",
    [JSON.stringify({id:id(26),owner_kind:"student",student_id:added.id,class_id:id(6),name:"参加後",snapshot_path:savedPath})]);
  await login(4);
  assert.deepEqual(await classes(),["CODE4"]);
  assert.equal((await rows("select * from board_files")).length,1);
  assert.equal(await join("CODE6"),"conflict");
  assert.equal((await one("select join_student_class('CODE6',true) as result")).result,"joined");
  const other = await one("select * from students where class_id=$1",[id(6)]);
  assert.notEqual(other.id,added.id);
  assert.notEqual(other.student_login_id,added.student_login_id);
  assert.equal(other.account_login_id,"same.2");
  assert.equal((await rows("select * from board_files")).length,1);
  assert.equal((await rows("select * from storage.objects")).length,1);
  await service();
  assert.equal((await one("select remove_student_membership($1,$2) as uid",[id(2),other.id])).uid,null);
  await login(5);
  assert.deepEqual(await classes(),["CODE3","CODE5","CODE6"]);
  await login(2);
  await db.exec("update classes set code_join_enabled=false where class_code='CODE6'; update classes set archived=true where class_code='CODE7'");
  await login(3);
  assert.equal(await join("CODE7"),"unavailable");
  assert.deepEqual(await classes(),["CODE3","CODE5","CODE6"]);
  // Removing the original roster row must preserve the new class and its files.
  await service();
  const remove = (teacher,n) => one("select remove_student_membership($1,$2) as uid",[id(teacher),id(n)]);
  await assert.rejects(remove(2,13));
  assert.equal((await remove(1,13)).uid,null);
  assert.equal((await resolve("same.1")).auth_user_id,id(3));
  assert.equal(await resolve("same","CODE3"),undefined);
  await login(3);
  assert.deepEqual(await classes(),["CODE6"]);
  assert.equal((await one("select snapshot_path from board_files")).snapshot_path,savedPath);
  assert.equal((await one("select name from storage.objects")).name,savedPath);
  // A new student with the same roster ID gets a distinct global ID.
  await service();
  const newRow = await one(`insert into students(auth_user_id,class_id,student_login_id,display_name,auth_email,created_by)
    values ($1,$2,'same','新規','6@example.org',$3) returning account_login_id`,[id(6),id(3),id(1)]);
  assert.equal(newRow.account_login_id,"same.3");
  assert.equal((await resolve("same.2")).auth_user_id,id(4));
  await db.exec("update classes set archived=false where class_code='CODE7'");
  await login(4);
  assert.equal(await join("CODE7"),"joined");
  await service();
  const job = await one("select begin_management_deletion($1,'class',$2) as id",[id(1),id(4)]);
  assert.deepEqual((await one("select remaining_users from management_deletion_jobs where id=$1",[job.id])).remaining_users,[]);
  assert.equal((await resolve("same.2")).auth_user_id,id(4));
  await login(4);
  assert.deepEqual(await classes(),["CODE7"]);
  await service();
  assert.equal((await remove(1,15)).uid,id(5));
  assert.equal(await resolve("solo"), undefined);
  await db.exec("reset role");
  assert.equal((await one("select encrypted_password from auth.users where id=$1",[id(3)])).encrypted_password,"unchanged");
  console.log("Student account migration, Edge login, legacy files, links, code joins, RLS and independent deletions passed.");
} catch (error) {
  console.error(error.message, error.detail, error.where, error.query?.slice(0,200), error.stack?.slice(0,550));
  process.exitCode = 1;
} finally { await db.close(); }
