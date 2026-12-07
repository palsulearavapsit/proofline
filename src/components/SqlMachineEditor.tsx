"use client";

import { useEffect, useRef, useState } from "react";
import type { PGlite as PGliteDb } from "@electric-sql/pglite";
import { isReadOnlySelect, type SqlMachineProblem } from "@/lib/engine/sql";

export function SqlMachineEditor({ problem, index }: { problem: SqlMachineProblem; index: number }) {
  const dbRef = useRef<PGliteDb | null>(null);
  const [query, setQuery] = useState(problem.starter);
  const [output, setOutput] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => () => {
    if (dbRef.current) void dbRef.current.close();
  }, []);

  async function runSample() {
    if (!isReadOnlySelect(query)) {
      setOutput("Only one read-only SELECT or WITH query up to 5,000 characters is allowed.");
      return;
    }
    setBusy(true);
    try {
      if (!dbRef.current) {
        const { PGlite } = await import("@electric-sql/pglite");
        const db = new PGlite();
        await db.exec(problem.schemaSql);
        await db.exec(problem.sampleDataSql);
        await db.exec("SET statement_timeout = '1500ms'; BEGIN TRANSACTION READ ONLY");
        dbRef.current = db;
      }
      const result = await dbRef.current.query(query.trim().replace(/;\s*$/, ""));
      setOutput(JSON.stringify(result.rows, null, 2));
    } catch (error) {
      setOutput(error instanceof Error ? error.message : "Sample query failed. Reset the sample database and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function resetSample() {
    if (dbRef.current) await dbRef.current.close();
    dbRef.current = null;
    setOutput("Sample database reset.");
  }

  return (
    <div className="mt-3">
      <label className="sr-only" htmlFor={`code${index}`}>SQL query for {problem.title}</label>
      <textarea id={`code${index}`} name={`code${index}`} value={query} onChange={(event) => setQuery(event.target.value)} rows={13} spellCheck={false} className="input font-mono text-[13px]" />
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" className="btn" onClick={runSample} disabled={busy}>{busy ? "Running…" : "Run Sample Query"}</button>
        <button type="button" className="btn" onClick={resetSample} disabled={busy}>Reset sample database</button>
      </div>
      {output && <pre aria-live="polite" className="mt-2 max-h-56 overflow-auto rounded-md bg-ink p-3 text-xs text-white">{output}</pre>}
    </div>
  );
}
