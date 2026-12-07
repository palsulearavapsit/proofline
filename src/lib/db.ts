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

const g = globalThis as unknown as { __piqDb?: Promise<Database> };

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
  const { rows } = await db.query<{ t: string | null }>("select to_regclass('public.tenants')::text as t");
  if (!rows[0]?.t) {
    await db.exec(SCHEMA);
    await db.exec(rlsSql());
    if (process.env.NODE_ENV !== "production") await seed(db);
  }
  await db.exec("alter table users add column if not exists auth_user_id text");
  await db.exec("create unique index if not exists users_auth_user_id_unique on users(auth_user_id) where auth_user_id is not null");
  await db.transaction(async (tx) => ensureDefenseSchema(tx as unknown as Tx));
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
    using (tenant_id = current_setting('app.tenant_id', true))
    with check (tenant_id = current_setting('app.tenant_id', true))`);
  await tx.query("grant select, insert, update, delete on repo_defense_runs to app_user");
  await tx.query("alter table drives add column if not exists student_capacity int");
  await tx.query("alter table drives add column if not exists round_structure jsonb not null default '[]'::jsonb");
}

async function initializePostgres(pool: Pool): Promise<void> {
  const client = await pool.connect();
  await transact(client, async (tx) => {
    await tx.query("select pg_advisory_xact_lock(hashtext($1))", ["proofline:database:init"]);
    const { rows } = await tx.query<{ t: string | null }>("select to_regclass('public.tenants')::text as t");
    if (!rows[0]?.t) {
      await tx.query(SCHEMA);
      await tx.query(rlsSql());
      if (process.env.NODE_ENV !== "production") await seed(tx);
    }
    await tx.query("alter table users add column if not exists auth_user_id text");
    await tx.query("create unique index if not exists users_auth_user_id_unique on users(auth_user_id) where auth_user_id is not null");
    await ensureDefenseSchema(tx);
  });
}

async function init(): Promise<Database> {
  if (process.env.DATABASE_URL) {
    const pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 1,
      connectionTimeoutMillis: 10_000,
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
  if (!g.__piqDb) g.__piqDb = init().catch((e) => { g.__piqDb = undefined; throw e; });
  return g.__piqDb;
}

async function inTransaction<T>(db: Database, fn: (tx: Tx) => Promise<T>, tenantId?: string): Promise<T> {
  const configureTenant = async (tx: Tx) => {
    if (tenantId) {
      await tx.query("set local role app_user");
      await tx.query("select set_config('app.tenant_id', $1, true)", [tenantId]);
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
        exists(select 1 from recruiter_access where tenant_id = 'nit' and user_id = 'nit-recruiter' and status = 'approved') as recruiter_access`,
      [DEMO_PERSONA_IDS, ["nit-s001", "nit-s900"]],
    );
    if (
      !state || Number(state.persona_count) !== DEMO_PERSONA_IDS.length || !state.university || !state.tenant ||
      !state.students || !state.company || !state.recruiter_access
    ) await seedDemoPersonas(tx);
  });
}

export async function rows<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await tx.query<T>(sql, params)).rows;
}

export async function one<T>(tx: Tx, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await tx.query<T>(sql, params)).rows[0];
}
