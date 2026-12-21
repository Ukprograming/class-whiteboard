// In-memory PostgreSQL with local Supabase fixtures. No network or hosted database.
import { readFileSync, readdirSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
export async function createTestDB(beforeMigration) {
  const db = new PGlite();
  await db.exec(`
  create role authenticated; create role anon; create role service_role bypassrls;
  create schema auth; create schema storage; create schema realtime;
  create table auth.users(id uuid primary key, encrypted_password text, raw_app_meta_data jsonb,
    instance_id uuid,aud text,role text,email text,created_at timestamptz,updated_at timestamptz);
  create table auth.sessions(id uuid primary key,user_id uuid);
  create function auth.uid() returns uuid language sql as $$select coalesce(nullif(current_setting('request.jwt.claim.sub',true),''),
    nullif(current_setting('test.uid',true),''))::uuid$$;
  create function auth.jwt() returns jsonb language sql as $$select jsonb_build_object('session_id',auth.uid())$$;
  create function realtime.topic() returns text language sql as $$select current_setting('test.topic',true)$$;
  create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,created_at timestamptz default now(),updated_at timestamptz default now());
  create table storage.buckets(id text primary key,name text,public boolean);
  create table realtime.messages(extension text,topic text,event text,payload jsonb);
  alter table storage.objects enable row level security;
  alter table realtime.messages enable row level security;
  grant usage on schema auth,realtime,storage to authenticated, service_role;
  grant select on storage.objects to service_role;
  grant select,insert on realtime.messages to authenticated;
  `);
  for (const file of readdirSync("supabase/migrations").filter(f=>f.endsWith(".sql")).sort()) {
    await beforeMigration?.(db,file);
    try { await db.exec(readFileSync("supabase/migrations/"+file,"utf8")
      .replace("create extension if not exists pgcrypto;", "")); }
    catch (e) { await db.close(); throw new Error(`${file} (${e.position}): ${e.message}`, {cause:e}); }
  }
  return db;
}
