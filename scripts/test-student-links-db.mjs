// In-memory PostgreSQL with local Supabase fixtures. No network or hosted database.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
const db = new PGlite();
await db.exec(`
create role authenticated; create role anon; create role service_role bypassrls;
create schema auth; create schema storage; create schema realtime;
create table auth.users(id uuid primary key, encrypted_password text, raw_app_meta_data jsonb);
create table auth.sessions(id uuid primary key,user_id uuid);
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',auth.uid())$$;
create function realtime.topic() returns text language sql as $$select current_setting('test.topic',true)$$;
create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,created_at timestamptz default now(),updated_at timestamptz default now());
create table storage.buckets(id text primary key,name text,public boolean);
create table realtime.messages(extension text,topic text,event text,payload jsonb);
alter table storage.objects enable row level security;
alter table realtime.messages enable row level security;
grant usage on schema auth,realtime,storage to authenticated;
grant select,insert on realtime.messages to authenticated;
`);
for (const file of readdirSync("supabase/migrations").filter(f=>f.endsWith(".sql")).sort()) {
  try { await db.exec(readFileSync("supabase/migrations/"+file,"utf8")
    .replace("create extension if not exists pgcrypto;", "")); }
  catch (e) { console.error(file,e.message,e.position); process.exit(1); }
}
const id = i => "00000000-0000-4000-8000-" + String(i).padStart(12,"0");
const login = async i => db.exec("reset role; set role authenticated; set test.uid='"+id(i)+"'");
const rows = async sql => (await db.query(sql)).rows;
const count = async (table,n) => assert.equal((await rows("select * from "+table)).length,n,table);
const link = async (action,proof=null) => (await db.query("select public.student_class_link($1,$2) as id",[action,proof])).rows[0].id;
try {
  for(const i of [1,2,3,4,5]) {
    await db.exec(`insert into auth.users(id) values ('${id(i)}'); insert into auth.sessions values ('${id(i)}','${id(i)}');
      insert into public.profiles(id,role) values ('${id(i)}','${i===1?'teacher':'student'}')`);
    if (i===1) continue;
    const c=i===5 ? 2 : i;
    if (i!==5) await db.exec(`insert into classes(id,teacher_id,class_code,name) values ('${id(c)}','${id(1)}','CODE${c}','class')`);
    await db.exec(`insert into students(id,auth_user_id,class_id,student_login_id,display_name,auth_email,created_by)
      values ('${id(10+i)}','${id(i)}','${id(c)}','${i===5?"other":"same"}','同名','${i}@example.org','${id(1)}');
      insert into board_files(id,class_id,owner_kind,student_id,name,snapshot_path)
      values ('${id(20+i)}','${id(c)}','student','${id(10+i)}','legacy','students/${id(10+i)}/board.json');
      insert into storage.objects(bucket_id,name) values ('class-whiteboard','students/${id(10+i)}/board.json');`);
  }
  await login(3);
  await count("students",1);
  const expired = await link("issue",id(2));
  await db.exec("reset role; update app_private.student_link_tickets set expires=now()-interval '1 minute'");
  await login(2); await assert.rejects(link("join",expired));
  await db.exec(`reset role; delete from auth.sessions where user_id='${id(3)}'`);
  await login(3); await assert.rejects(link("issue",id(2)));
  await db.exec(`reset role; insert into auth.sessions values ('${id(3)}','${id(3)}')`);
  await login(3);
  const proof = await link("issue",id(2));
  await login(4); await assert.rejects(link("join",proof));
  await login(2);
  await count("classes",1);
  await assert.rejects(link("join",id(13)));
  await link("join",proof);
  await assert.rejects(link("join",proof));
  await count("students",2); await count("classes",2); await count("board_files",2); await count("storage.objects",2);
  // Overwrite a pre-link file as a linked login, then reopen it from the original account.
  const save = async i => {
    const [board] = await rows(`select * from board_files where id='${id(20+i)}'`);
    const next = { ...board, name:"単元のまとめ", folder_path:"力学/運動", snapshot_path:"students/"+id(10+i)+"/revision.json" };
    return db.query("select * from commit_board_file_revision($1::jsonb,$2,array[]::text[])",[JSON.stringify(next),board.snapshot_path]);
  };
  await save(3);
  await assert.rejects(db.exec(`insert into storage.objects(bucket_id,name) values ('class-whiteboard','students/${id(14)}/not-mine.json')`));
  await db.exec(`insert into storage.objects(bucket_id,name) values ('class-whiteboard','students/${id(13)}/revision.json')`);
  await db.exec(`set test.topic='class:CODE3:student:${id(13)}'; insert into realtime.messages(extension) values ('broadcast')`);
  await db.exec(`set test.topic='class:CODE2:student:${id(15)}'`);
  await assert.rejects(db.exec("insert into realtime.messages(extension) values ('broadcast')"));
  await login(5); const sameClass = await link("issue",id(2));
  await login(2); await assert.rejects(link("join",sameClass));
  await login(3); await count("board_files",2);
  const [saved] = await rows(`select name,student_id,folder_path from board_files where id='${id(23)}'`);
  assert.deepEqual(saved, { name:"単元のまとめ", student_id:id(13), folder_path:"力学/運動" });
  await link("leave"); await count("classes",1);
  const again = await link("issue",id(2));
  await login(2); await link("join",again);
  await login(4); await count("board_files",1); await count("storage.objects",1);
  const fourth = await link("issue",id(3));
  await login(3); await link("join",fourth);
  await login(2); await count("classes",3);
  await db.exec(`reset role; update students set active=false where id='${id(14)}'`);
  await login(2); await count("classes",2);
  await login(4); await count("classes",0); await count("storage.objects",0);
  await db.exec(`reset role; update students set active=true where id='${id(14)}'`);
  await login(1); await assert.rejects(link("issue")); await count("board_files",4);
  await db.exec(`reset role; update auth.users set encrypted_password='reset' where id='${id(3)}'`);
  await login(2); await count("classes",1); await count("board_files",1);
  await login(3); await count("classes",1); await count("board_files",1);
  console.log("All migrations and linked student membership, RLS, reset, storage and Realtime checks passed.");
} catch(e) { console.error(e.message,e.detail,e.where,e.stack?.slice(0,400)); process.exitCode=1; }
finally { await db.close(); }
