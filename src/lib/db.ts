import "server-only";
import { PGlite } from "@electric-sql/pglite";
import { Pool, type PoolClient } from "pg";
import { SCHEMA, rlsSql } from "./schema";
import { seed, seedDemoPersonas } from "./seed";
import { DEMO_PERSONA_IDS } from "./demo-personas";

export interface Tx {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

type Database = PGlite | Pool;

const g = globalThis as unknown as { __piqDbInitPromise?: Promise<Database> };

async function ensureAppRole(tx: Tx): Promise<void> {
  await tx.query(`do $$ begin
    create role app_user nologin;
  exception when duplicate_object or insufficient_privilege then
    null;
  end $$`);
  await tx.query(`do $$ begin
    if exists (select 1 from pg_roles where rolname = 'app_user') then
      grant app_user to current_user;
    end if;
  exception when insufficient_privilege or undefined_object or invalid_grant_operation then
    null;
  end $$`);
}

async function migrate(tx: Tx): Promise<boolean> {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", ["proofline:database:init"]);
  await ensureAppRole(tx);
  const { rows } = await tx.query<{ t: string | null }>("select to_regclass('public.tenants')::text as t");
  await tx.query(SCHEMA);
  await tx.query(rlsSql());
  await tx.query("alter table users add column if not exists auth_user_id text");
  await tx.query("create unique index if not exists users_auth_user_id_unique on users(auth_user_id) where auth_user_id is not null");
  await ensureDefenseSchema(tx);
  return !rows[0]?.t;
}

async function transact<T>(client: PoolClient, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let releaseError: Error | undefined;
  try {
    await client.query("begin");
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    try {
      await client.query("rollback");
    } catch (rollbackError) {
      releaseError = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
      throw new AggregateError([error, rollbackError], "Database operation and rollback both failed.");
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function initializePGlite(db: PGlite): Promise<void> {
  const fresh = await db.transaction(async (tx) => migrate(tx as unknown as Tx));
  if (fresh && process.env.NODE_ENV !== "production") await db.transaction((tx) => seed(tx as unknown as Tx));
}

async function ensureDefenseSchema(tx: Tx): Promise<void> {
  await tx.query(`create table if not exists repo_defense_runs (
    id text primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
    skill text not null, evidence_id int not null references evidence(id) on delete cascade, challenge jsonb not null,
    status text not null check (status in ('pending','passed','failed','expired')),
    started_at timestamptz not null default now(), expires_at timestamptz not null, completed_at timestamptz,
    passed int, total int, code_hash text
  )`);
  await tx.query("alter table repo_defense_runs enable row level security");
  await tx.query("alter table repo_defense_runs force row level security");
  await tx.query("drop policy if exists tenant_isolation on repo_defense_runs");
  await tx.query(`create policy tenant_isolation on repo_defense_runs
    using (current_setting('app.system', true) = 'true' or tenant_id = current_setting('app.tenant_id', true))
    with check (current_setting('app.system', true) = 'true' or tenant_id = current_setting('app.tenant_id', true))`);
  await tx.query(`do $$ begin
    if exists (select 1 from pg_roles where rolname = 'app_user') then
      grant select, insert, update, delete on repo_defense_runs to app_user;
    end if;
  exception when insufficient_privilege or undefined_object then
    null;
  end $$`);
  await tx.query("alter table drives add column if not exists student_capacity int");
  await tx.query("alter table drives add column if not exists round_structure jsonb not null default '[]'::jsonb");
  await tx.query("create index if not exists evidence_tenant_student_idx on evidence(tenant_id, student_id)");
  await tx.query("create index if not exists student_skills_tenant_student_idx on student_skills(tenant_id, student_id)");
  await tx.query("create index if not exists student_skills_tenant_state_idx on student_skills(tenant_id, state)");
  await tx.query("create index if not exists applications_tenant_student_idx on applications(tenant_id, student_id)");
  await tx.query("create index if not exists applications_tenant_drive_idx on applications(tenant_id, drive_id)");
  await tx.query("create index if not exists mock_attempts_tenant_student_idx on mock_attempts(tenant_id, student_id)");
  await tx.query("create index if not exists learning_paths_tenant_student_idx on learning_paths(tenant_id, student_id)");
  await tx.query("create index if not exists profile_cache_tenant_student_idx on profile_cache(tenant_id, student_id)");
}

async function initializePostgres(pool: Pool): Promise<void> {
  const client = await pool.connect();
  const fresh = await transact(client, migrate);
  if (fresh && process.env.NODE_ENV !== "production") {
    const seedClient = await pool.connect();
    await transact(seedClient, seed);
  }
}

async function init(): Promise<Database> {
  if (process.env.DATABASE_URL) {
    const connectionUrl = new URL(process.env.DATABASE_URL);
    const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ...(localHosts.has(connectionUrl.hostname) ? {} : { ssl: { rejectUnauthorized: false } }),
    });
    try {
      await initializePostgres(pool);
      return pool;
    } catch (error) {
      await pool.end();
      throw error;
    }
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("DATABASE_URL is required in production. Configure the Supabase Postgres connection string.");
  }

  const db = new PGlite(process.env.PGLITE_DATA_DIR || undefined);
  await initializePGlite(db);
  return db;
}

export function getDb(): Promise<Database> {
  if (!g.__piqDbInitPromise) {
    const cachedPromise = init().catch((error) => {
      g.__piqDbInitPromise = undefined;
      throw error;
    });
    g.__piqDbInitPromise = cachedPromise;
  }
  return g.__piqDbInitPromise;
}

async function inTransaction<T>(db: Database, fn: (tx: Tx) => Promise<T>, tenantId?: string): Promise<T> {
  const configureTenant = async (tx: Tx) => {
    await tx.query(`do $$ begin
      set local role app_user;
    exception when insufficient_privilege or undefined_object then
      null;
    end $$`);
    await tx.query(
      "select set_config('app.tenant_id', $1, true), set_config('app.system', $2, true)",
      [tenantId ?? "", tenantId ? "false" : "true"],
    );
    if (tenantId) {
      const { rows } = await tx.query<{ role: string; bypass_rls: boolean }>(
        `select current_user as role,
          coalesce((select rolbypassrls from pg_roles where rolname = current_user), false) as bypass_rls`,
      );
      if (rows[0]?.bypass_rls && rows[0].role !== "app_user") {
        throw new Error("The database connection bypasses row-level security and could not assume app_user; grant app_user membership to the connection role.");
      }
    }
    return fn(tx);
  };

  if (db instanceof PGlite) {
    return db.transaction((tx) => configureTenant(tx as unknown as Tx));
  }

  const client: PoolClient = await db.connect();
  return transact(client, configureTenant);
}

/** Run fn inside a transaction as the restricted app role, scoped to one college by Postgres RLS. */
export async function withTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!tenantId) throw new Error("tenant scope required");
  const db = await getDb();
  return inTransaction(db, fn, tenantId);
}

/** System scope (sessions, tenant registry, global market data). Never used for tenant-owned rows. */
export async function withSystem<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const db = await getDb();
  return inTransaction(db, fn);
}

export async function ensureDemoSeeded(): Promise<void> {
  const db = await getDb();
  await inTransaction(db, async (tx) => {
    if (!(db instanceof PGlite)) {
      await tx.query("select pg_advisory_xact_lock(hashtext($1))", ["proofline:demo-personas"]);
    }
    const state = await one<{
      persona_count: string;
      university: boolean;
      tenant: boolean;
      students: boolean;
      company: boolean;
      recruiter_access: boolean;
      demo_baseline: boolean;
    }>(
      tx,
      `select
        (select count(*)::text from users
         where id = any($1::text[])
           and ((id = 'u-uni' and role = 'uni_admin' and tenant_id is null and university_id = 'wstu')
             or (id <> 'u-uni' and tenant_id = 'nit'))) as persona_count,
        exists(select 1 from universities where id = 'wstu') as university,
        exists(select 1 from tenants where id = 'nit' and university_id = 'wstu') as tenant,
        (select count(*) = 2 from students where id = any($2::text[]) and tenant_id = 'nit') as students,
        exists(select 1 from companies where id = 'nit-c01' and tenant_id = 'nit') as company,
        exists(select 1 from recruiter_access where tenant_id = 'nit' and user_id = 'nit-recruiter' and status = 'approved') as recruiter_access,
        exists(select 1 from evidence where id = 970001 and tenant_id = 'nit')
          and exists(select 1 from drives where id = 973000 and tenant_id = 'nit')
            and exists(select 1 from mock_attempts where id = 972000 and tenant_id = 'nit')
            and exists(select 1 from mail_outbox where id = 974001 and tenant_id = 'nit')
            and exists(select 1 from agent_actions where id = 976000 and tenant_id = 'nit')
            and (select count(*) from questions where tenant_id = 'nit' and kind = 'aptitude' and id between 970100 and 970249) >= 30
            and exists(select 1 from student_skills where tenant_id = 'nit' and student_id = 'nit-s001')
            and exists(select 1 from interview_questions where tenant_id = 'nit' and role = 'backend' and status = 'approved')
            and exists(select 1 from learning_paths where id = 972001 and tenant_id = 'nit')
            and exists(select 1 from drive_events where id = 973002 and tenant_id = 'nit')
            and exists(select 1 from applications where id = 973004 and tenant_id = 'nit')
            and exists(select 1 from mail_templates where id = 974000 and tenant_id = 'nit')
            and exists(select 1 from interventions where id = 974002 and tenant_id = 'nit') as demo_baseline`,
      [DEMO_PERSONA_IDS, ["nit-s001", "nit-s900"]],
    );
    if (
      !state || Number(state.persona_count) !== DEMO_PERSONA_IDS.length || !state.university || !state.tenant ||
      !state.students || !state.company || !state.recruiter_access || !state.demo_baseline
    ) await seedDemoPersonas(tx);
  });
}

export async function rows<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

export async function one<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await tx.query<T>(sql, params)).rows[0];
}
