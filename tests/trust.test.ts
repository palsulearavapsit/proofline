import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { generateKeyPairSync } from "node:crypto";
import { SCHEMA, rlsSql, TENANT_TABLES } from "@/lib/schema";
import { seed, seedDemoPersonas } from "@/lib/seed";
import { audit, verifyChain, type ChainRow } from "@/lib/audit";
import { signCredential, verifyCredential } from "@/lib/credentials";
import { runTests } from "@/lib/sandbox";
import { createDefenseChallenge, defenseTransition } from "@/lib/engine/defense";
import { gradeSqlSolution } from "@/lib/engine/sql-grader";
import { SQL_MACHINE_PROBLEMS } from "@/lib/engine/sql";

let db: PGlite;

async function asTenant<T>(tid: string, fn: (tx: { query: PGlite["query"] }) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("set local role app_user");
    await tx.query("select set_config('app.tenant_id', $1, true)", [tid]);
    return fn(tx as unknown as { query: PGlite["query"] });
  });
}
async function asSystem<T>(fn: (tx: { query: PGlite["query"] }) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query("set local role app_user");
    await tx.query("select set_config('app.system', 'true', true)");
    return fn(tx as unknown as { query: PGlite["query"] });
  });
}
async function fails(tid: string, sql: string, params: unknown[] = []): Promise<boolean> {
  try { await asTenant(tid, (tx) => tx.query(sql, params)); return false; } catch { return true; }
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SCHEMA);
  await db.exec(rlsSql());
  await seed(db);
});

describe("on-demand production demo persona seed", () => {
  test("transaction-local role switching and scope settings survive the guarded DO block", async () => {
    await db.transaction(async (tx) => {
      await tx.query(`do $$ begin
        set local role app_user;
      exception when insufficient_privilege or undefined_object then
        null;
      end $$`);
      await tx.query("select set_config('app.tenant_id', 'nit', true), set_config('app.system', 'false', true)");
      const { rows } = await tx.query<{ role: string; tenant_id: string; system: string }>(
        "select current_user as role, current_setting('app.tenant_id', true) as tenant_id, current_setting('app.system', true) as system",
      );
      expect(rows[0]).toEqual({ role: "app_user", tenant_id: "nit", system: "false" });
    });
  });

  test("schema and RLS migrations can run repeatedly", async () => {
    await db.exec(SCHEMA);
    await db.exec(rlsSql());
    await db.exec(SCHEMA);
    await db.exec(rlsSql());
  });

  test("restores missing demo accounts idempotently", async () => {
    await db.query("delete from users where id = $1", ["nit-hod"]);
    await asSystem((tx) => seedDemoPersonas(tx));
    await asSystem((tx) => seedDemoPersonas(tx));

    const users = await db.query<{ id: string; name: string; role: string; tenant_id: string | null }>(
      "select id, name, role, tenant_id from users where id = any($1::text[]) order by id",
      [["nit-student", "nit-minor", "nit-officer", "nit-hod", "nit-recruiter", "u-uni"]],
    );
    expect(users.rows).toHaveLength(6);
    expect(users.rows.find(({ id }) => id === "nit-hod")).toMatchObject({
      name: "Dr. Anil Deshmukh",
      role: "dept_head",
      tenant_id: "nit",
    });
    const students = await db.query<{ n: number }>(
      "select count(*) n from students where id in ('nit-s001', 'nit-s900') and tenant_id='nit'",
    );
    expect(Number(students.rows[0]?.n)).toBe(2);

    const baseline = await db.query<{ aptitude: number; evidence: number; replies: number; proposals: number; attempts: number; drives: number }>(
      `select
        (select count(*) from questions where tenant_id='nit' and kind='aptitude' and id between 970100 and 970249) aptitude,
        (select count(*) from evidence where tenant_id='nit' and id between 970001 and 970003) evidence,
        (select count(*) from mail_outbox where tenant_id='nit' and id=974001 and status='replied') replies,
        (select count(*) from agent_actions where tenant_id='nit' and id in (976000,976001) and status='proposed') proposals,
        (select count(*) from mock_attempts where tenant_id='nit' and id=972000) attempts,
        (select count(*) from drives where tenant_id='nit' and id=973000) drives`,
    );
    expect(baseline.rows[0]).toMatchObject({
      aptitude: expect.any(Number),
      evidence: 3,
      replies: 1,
      proposals: 2,
      attempts: 1,
      drives: 1,
    });
    expect(baseline.rows[0].aptitude).toBeGreaterThanOrEqual(30);
  });
});

describe("automated cross-tenant leak tests (Postgres RLS)", () => {
  test.each(TENANT_TABLES.map((t) => [t]))("%s: an unfiltered SELECT returns only the caller's rows", async (table) => {
    const leaked = await asTenant("nit", async (tx) => (await tx.query<{ n: number }>(`select count(*) n from ${table} where tenant_id <> 'nit'`)).rows[0].n);
    expect(Number(leaked)).toBe(0);
  });

  test("both tenants actually have data (so the zero above is meaningful)", async () => {
    const n = (await db.query<{ n: number }>("select count(distinct tenant_id) n from students")).rows[0].n;
    expect(Number(n)).toBe(2);
  });

  test("cannot write rows into another tenant", async () => {
    expect(await fails("nit", "insert into companies (id, tenant_id, name, email) values ('x','rce','X','x@x')")).toBe(true);
    expect(await fails("nit", "update students set cgpa = 10 where tenant_id = 'rce'")).toBe(false); // runs, but touches 0 rows
    const cgpa = (await db.query<{ m: string }>("select max(cgpa) m from students where tenant_id='rce'")).rows[0].m;
    expect(Number(cgpa)).toBeLessThan(10);
  });

  test("no tenant scope set = no rows", async () => {
    const n = await db.transaction(async (tx) => { await tx.query("set local role app_user"); return (await tx.query<{ n: number }>("select count(*) n from students")).rows[0].n; });
    expect(Number(n)).toBe(0);
  });

  test("app role cannot read tenant signing keys", async () => {
    expect(await fails("nit", "select sign_private_key from tenants")).toBe(true);
    expect(await fails("nit", "select sign_public_key from tenants")).toBe(false);
  });
});

describe("tamper-evident audit trail", () => {
  test("seeded chain verifies", async () => {
    const rows = (await db.query<ChainRow>("select * from audit_log where tenant_id='nit' order by seq")).rows;
    expect(verifyChain(rows).ok).toBe(true);
  });

  test("database rejects edits and deletes, even for the owner", async () => {
    expect(await fails("nit", "update audit_log set actor='x'")).toBe(true);
    await expect(db.query("delete from audit_log")).rejects.toThrow(/append-only/);
  });

  test("an altered row is detected by re-hashing", async () => {
    await asTenant("nit", (tx) => audit(tx, "nit", "tester", "test.event", "x", 1, { a: 1 }));
    const rows = (await db.query<ChainRow>("select * from audit_log where tenant_id='nit' order by seq")).rows;
    const tampered = rows.map((r, i) => (i === 1 ? { ...r, data: { forged: true } } : r));
    expect(verifyChain(rows).ok).toBe(true);
    expect(verifyChain(tampered)).toMatchObject({ ok: false, brokenAt: Number(rows[1].seq) });
  });
});

describe("verifiable credentials", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pub = publicKey.export({ type: "spki", format: "pem" }).toString();
  const priv = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const vc = signCredential({
    "@context": [], type: ["VerifiableCredential"], issuer: { id: "urn:x", type: "Profile", name: "C" }, validFrom: "2026-01-01", validUntil: null,
    credentialSubject: { type: "AchievementSubject", name: "Rahul", evidenceCount: 3, achievement: { type: "Achievement", name: "SQL", criteria: { narrative: "n" }, alignment: [] } },
  }, priv, "urn:x#key-1");

  test("verifies with the issuer key, fails when altered", () => {
    expect(verifyCredential(vc, pub)).toBe(true);
    expect(verifyCredential({ ...vc, credentialSubject: { ...vc.credentialSubject, name: "Mallory" } }, pub)).toBe(false);
  });
});

describe("code sandbox", () => {
  const tests = [{ input: [1, 2], expected: 3 }, { input: [5, 5], expected: 10 }];
  test("grades correct and partial solutions", async () => {
    expect(await runTests("function solve(a,b){return a+b}", tests)).toMatchObject({ passed: 2, total: 2 });
    expect(await runTests("function solve(a,b){return a===1?3:0}", tests)).toMatchObject({ passed: 1 });
  });

  describe("isolated SQL machine-test grader", () => {
    const solution = `SELECT c.name AS company,
      COUNT(DISTINCT a.id) AS applications,
      COALESCE(SUM(CASE WHEN o.status = 'accepted' THEN o.amount ELSE 0 END), 0) AS accepted_amount
      FROM companies c
      LEFT JOIN drives d ON d.company_id = c.id
      LEFT JOIN applications a ON a.drive_id = d.id
      LEFT JOIN offers o ON o.application_id = a.id
      GROUP BY c.id, c.name
      ORDER BY c.name`;

    test("grades joins and aggregations against three hidden datasets", async () => {
      const result = await gradeSqlSolution(SQL_MACHINE_PROBLEMS[0].id, solution);
      expect(result).toEqual({ passed: 3, total: 3 });
      const starter = await gradeSqlSolution(SQL_MACHINE_PROBLEMS[0].id, SQL_MACHINE_PROBLEMS[0].starter);
      expect(starter.passed).toBeLessThan(starter.total);
    });

    test("blocks mutation in the grading database and leaves application data unchanged", async () => {
      const before = await db.query<{ n: number }>("select count(*) n from students");
      const result = await gradeSqlSolution(
        SQL_MACHINE_PROBLEMS[0].id,
        "WITH removed AS (DELETE FROM companies RETURNING id) SELECT count(*) AS n FROM removed",
      );
      const after = await db.query<{ n: number }>("select count(*) n from students");
      expect(result.passed).toBe(0);
      expect(result.error).toMatch(/hidden evaluation dataset/);
      expect(after.rows[0].n).toBe(before.rows[0].n);
    });
  });
  test("kills infinite loops and has no Node access", async () => {
    expect((await runTests("function solve(){ while(true){} }", tests)).error).toMatch(/Timed out/);
    expect(await runTests("function solve(){ return typeof process + typeof require }", [{ input: [], expected: "undefinedundefined" }])).toMatchObject({ passed: 1 });
  });

  test("live repo defense runs its assertions in QuickJS and only all-pass results verify", async () => {
    const challenge = createDefenseChallenge({ sourceSnippet: "function fromRepo() { return true; }", sourcePath: "src/example.js" }, "JavaScript");
    const good = await runTests("function solve(nums){return nums.filter(n=>n%2===0).reduce((a,n)=>a+n,0)}", challenge.tests);
    const failed = await runTests("function solve(nums){return nums[0] || 0}", challenge.tests);
    expect(challenge.sourcePath).toBe("src/example.js");
    expect(defenseTransition(good.passed, good.total).status).toBe("passed");
    expect(defenseTransition(failed.passed, failed.total).status).toBe("failed");
    expect(createDefenseChallenge({}, "Python").sourcePath).toMatch(/deterministic fixture/);
  });
});
