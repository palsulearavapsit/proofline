import "server-only";
import { PGlite } from "@electric-sql/pglite";
import { SQL_MACHINE_PROBLEMS, isReadOnlySelect } from "./sql";

const EXPECTED: Record<string, string> = {
  "company-placement-summary": `SELECT
    c.name AS company,
    COUNT(DISTINCT a.id) AS applications,
    COALESCE(SUM(CASE WHEN o.status = 'accepted' THEN o.amount ELSE 0 END), 0) AS accepted_amount
  FROM companies c
  LEFT JOIN drives d ON d.company_id = c.id
  LEFT JOIN applications a ON a.drive_id = d.id
  LEFT JOIN offers o ON o.application_id = a.id
  GROUP BY c.id, c.name
  ORDER BY c.name`,
};

const HIDDEN_DATA: Record<string, string[]> = {
  "company-placement-summary": [
    `INSERT INTO companies VALUES (11,'Maple Works'),(12,'Northwind'),(13,'Quartz');
     INSERT INTO drives VALUES (11,11,'Platform'),(12,12,'Analyst');
     INSERT INTO applications VALUES (11,11,'Ira'),(12,11,'Jo'),(13,12,'Kim');
     INSERT INTO offers VALUES (11,11,100,'accepted'),(12,12,200,'accepted'),(13,13,300,'declined');`,
    `INSERT INTO companies VALUES (21,'Juniper'),(22,'Kite'),(23,'Lumen'),(24,'Moss');
     INSERT INTO drives VALUES (21,21,'Backend'),(22,21,'Frontend'),(23,23,'QA');
     INSERT INTO applications VALUES (21,21,'Nia'),(22,21,'Omar'),(23,22,'Pia'),(24,23,'Raj');
     INSERT INTO offers VALUES (21,21,450,'accepted'),(22,22,550,'accepted'),(23,23,650,'declined'),(24,24,750,'pending'),(25,22,350,'declined');`,
    `INSERT INTO companies VALUES (31,'Elm'),(32,'Fir'),(33,'Grove');
     INSERT INTO drives VALUES (31,31,'Graduate'),(32,32,'Operations');
     INSERT INTO applications VALUES (31,32,'Uma'),(32,32,'Vic');
     INSERT INTO offers VALUES (31,31,1200,'declined'),(32,32,1400,'accepted');`,
  ],
};

const g = globalThis as unknown as { __piqSqlGraderDb?: Promise<PGlite>; __piqSqlGraderQueue?: Promise<void> };

function sqlGraderDb(): Promise<PGlite> {
  if (!g.__piqSqlGraderDb) g.__piqSqlGraderDb = PGlite.create();
  return g.__piqSqlGraderDb;
}

function stableRows(rows: Record<string, unknown>[]): string {
  const normalized = rows.map((row) => JSON.stringify(
    Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))),
  )).sort();
  return JSON.stringify(normalized);
}

export interface SqlGrade {
  passed: number;
  total: number;
  error?: string;
}

export async function gradeSqlSolution(problemId: string, query: string): Promise<SqlGrade> {
  const problem = SQL_MACHINE_PROBLEMS.find((item) => item.id === problemId);
  const datasets = HIDDEN_DATA[problemId];
  if (!problem || !datasets || !EXPECTED[problemId]) return { passed: 0, total: 0, error: "Unknown SQL problem." };
  if (!isReadOnlySelect(query)) {
    return { passed: 0, total: datasets.length, error: "Only a single read-only SELECT or WITH query is allowed (maximum 5,000 characters)." };
  }

  const previous = g.__piqSqlGraderQueue ?? Promise.resolve();
  let release!: () => void;
  g.__piqSqlGraderQueue = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  let passed = 0;
  const db = await sqlGraderDb();
  try {
    for (const data of datasets) {
      await db.exec("drop schema public cascade; create schema public;");
      await db.exec(problem.schemaSql);
      await db.exec(data);
      await db.exec("SET statement_timeout = '1500ms'; BEGIN TRANSACTION READ ONLY");
      try {
        const expected = await db.query<Record<string, unknown>>(EXPECTED[problemId]);
        const actual = await db.query<Record<string, unknown>>(query.trim().replace(/;\s*$/, ""));
        if (stableRows(actual.rows) === stableRows(expected.rows)) passed++;
      } finally {
        await db.exec("ROLLBACK;").catch(() => {});
      }
    }
    return { passed, total: datasets.length };
  } catch {
    return { passed, total: datasets.length, error: "Query failed on a hidden evaluation dataset. Check its syntax, joins and result columns." };
  } finally {
    release();
  }
}
