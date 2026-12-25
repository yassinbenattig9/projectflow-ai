/**
 * Test harness for database rules: the Supabase migrations and seeds are loaded into PGlite (Postgres in WASM)
 * and every check runs as a signed-in persona with RLS, column grants and triggers in force.
 * Only Supabase's platform pieces are stubbed (auth schema, API roles, pg_cron, realtime publication, storage).
 * Usage in a feature test: `beforeAll(bootDb, 120_000)`, then `as(KARIM, async (tx) => ...)`.
 */
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { fuzzystrmatch } from "@electric-sql/pglite/contrib/fuzzystrmatch";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";

export const root = join(import.meta.dirname, "../../../../supabase");
export const ORG = "00000000-0000-4000-a000-000000000001";
export const id = (n: number) => `10000000-0000-4000-a000-00000000000${n}`;
export const ALICE = id(1), KARIM = id(2), SARAH = id(3), OMAR = id(4), LEILA = id(5), SAMI = id(6), NADIA = id(7);
export const PROJECT = "40000000-0000-4000-a000-000000000001";

const PLATFORM = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema extensions; create schema cron;
  create extension pgcrypto schema extensions;
  grant usage on schema public, auth, extensions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create table auth.users (instance_id uuid, id uuid primary key, aud text, role text, email text, encrypted_password text,
    email_confirmed_at timestamptz, confirmation_sent_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb, created_at timestamptz, updated_at timestamptz,
    confirmation_token text, email_change text, email_change_token_new text, recovery_token text);
  create table auth.identities (id uuid, provider_id text, user_id uuid, identity_data jsonb, provider text,
    last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz);
  create function auth.claims() returns json language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::json $$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.claims()->>'sub', '')::uuid $$;
  create function auth.role() returns text language sql stable as $$ select auth.claims()->>'role' $$;
  grant execute on all functions in schema auth to anon, authenticated, service_role;
  create function cron.schedule(text, text, text) returns bigint language sql as $$ select 1::bigint $$;
  create publication supabase_realtime;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, created_at timestamptz default now(), metadata jsonb);
  create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects, storage.buckets to anon, authenticated, service_role;
  alter table storage.objects enable row level security;
`;

export let db: PGlite;

/** Run `fn` inside a rolled-back transaction as a signed-in user, the way PostgREST does. */
export async function as<T>(uid: string, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  let out!: T;
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]);
    await tx.exec("set local role authenticated");
    out = await fn(tx);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  return out;
}
/** Run as an API role with no user (anon visitor, or the server's service role). */
export async function asRole<T>(role: "anon" | "service_role", _uid: null, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  let out!: T;
  await db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role })]);
    await tx.exec(`set local role ${role}`);
    out = await fn(tx);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  return out;
}

/** Like `as`, but the callback can switch persona mid-transaction (e.g. agent resolves, requester closes). */
export async function asMany<T>(fn: (tx: Transaction, become: (uid: string) => Promise<void>) => Promise<T>): Promise<T> {
  let out!: T;
  await db.transaction(async (tx) => {
    const become = async (uid: string) => {
      await tx.exec("reset role");
      await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role: "authenticated" })]);
      await tx.exec("set local role authenticated");
    };
    out = await fn(tx, become);
    await tx.rollback();
  }).catch((e) => { if (!String(e).includes("rollback")) throw e; });
  return out;
}
export const one = async <T = Record<string, unknown>>(tx: Transaction, sql: string, params: unknown[] = []) =>
  (await tx.query<T>(sql, params)).rows[0]!;
export const fails = (p: Promise<unknown>, msg: RegExp) => expect(p).rejects.toThrow(msg);

/** Boot Postgres with every migration (in order), then seed.sql and seeds/*.sql. Call once per test file. */
export async function bootDb() {
  db = await PGlite.create({ extensions: { fuzzystrmatch, pg_trgm, pgcrypto } });
  await db.exec(PLATFORM);
  for (const f of readdirSync(join(root, "migrations")).sort()) {
    await db.exec(readFileSync(join(root, "migrations", f), "utf8").replace("create extension if not exists pg_cron;", ""));
  }
  await db.exec(readFileSync(join(root, "seed.sql"), "utf8"));
  const seeds = join(root, "seeds");
  if (existsSync(seeds)) for (const f of readdirSync(seeds).sort()) await db.exec(readFileSync(join(seeds, f), "utf8"));
}

