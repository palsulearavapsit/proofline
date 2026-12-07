import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { one, rows, withTenant } from "@/lib/db";
import { CODING_BANK, type MockReport } from "@/lib/engine/mock";
import { SQL_MACHINE_PROBLEMS, type MachineTestRef } from "@/lib/engine/sql";
import { submitAptitude, submitCoding, submitInterview } from "@/app/actions/student";
import { ROLE_BY_ID, skillName } from "@/lib/taxonomy";
import { Card, PageHeader, Pill } from "@/components/ui";
import { SqlMachineEditor } from "@/components/SqlMachineEditor";

interface Attempt {
  id: number; role: string; stage: string; report: MockReport | null;
  aptitude: { ids: number[]; graded?: { id: number; topic: string; chosen: string; correct: boolean }[] };
  coding: { problems: (number | MachineTestRef)[]; results?: { title: string; topic?: string; passed: number; total: number; error?: string }[] };
  interview: { ids: number[]; answers?: { id: number; prompt: string; topic: string; score: number; hit: string[]; missed: string[] }[] };
}

const STAGES = ["aptitude", "coding", "interview", "done"];

export default async function AttemptPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const u = await requireRole("student");
  const d = await withTenant(u.tenant_id, async (tx) => {
    const a = await one<Attempt>(tx, "select * from mock_attempts where id=$1 and student_id=$2", [Number(id), u.student_id]);
    if (!a) return null;
    const apt = a.stage === "aptitude" ? await rows<{ id: number; topic: string; prompt: string; options: string[] }>(tx, "select id, topic, prompt, options from questions where id = any($1)", [a.aptitude.ids]) : [];
    const iq = a.stage === "interview" ? await rows<{ id: number; topic: string; prompt: string }>(tx, "select id, topic, prompt from interview_questions where id = any($1)", [a.interview.ids]) : [];
    // Seeded attempts keep only a score summary (no question ids), so ids may be absent.
    return { a, apt: (a.aptitude.ids ?? []).map((qid) => apt.find((q) => q.id === qid)).filter(Boolean) as typeof apt, iq };
  });
  if (!d) notFound();
  const { a } = d;
  const role = ROLE_BY_ID[a.role];

  return (
    <>
      <PageHeader eyebrow={`Mock drive #${a.id} · ${role.name}`} title={a.stage === "done" ? "Your personal report" : `Round ${STAGES.indexOf(a.stage) + 1} of 3`}>
        <ol className="mt-1 flex flex-wrap gap-2" aria-label="Progress">
          {["Aptitude", "Machine test", "Interview", "Report"].map((s, i) => (
            <li key={s}><Pill tone={i < STAGES.indexOf(a.stage) ? "good" : i === STAGES.indexOf(a.stage) ? "accent" : "neutral"}>{s}</Pill></li>
          ))}
        </ol>
      </PageHeader>

      {a.stage === "aptitude" && (
        <form action={submitAptitude} className="space-y-3">
          <input type="hidden" name="attempt" value={a.id} />
          {d.apt.map((q, i) => (
            <fieldset key={q.id} className="card p-4">
              <legend className="sr-only">Question {i + 1}</legend>
              <p className="text-sm"><span className="mr-2 font-mono text-xs text-ink-2">Q{i + 1} · {q.topic}</span>{q.prompt}</p>
              <div className="mt-2 grid gap-1.5 sm:grid-cols-4">
                {q.options.map((o) => (
                  <label key={o} className="flex cursor-pointer items-center gap-2 rounded-md border border-line px-3 py-1.5 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
                    <input type="radio" name={`q${q.id}`} value={o} className="accent-[color:var(--color-accent)]" /> {o}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <button className="btn btn-primary">Submit aptitude round</button>
        </form>
      )}

      {a.stage === "coding" && (
        <form action={submitCoding} className="space-y-4">
          <input type="hidden" name="attempt" value={a.id} />
          <p className="text-sm text-ink-2">Complete the JavaScript and SQL tasks. Each is worth 10 marks. JavaScript runs in an isolated WebAssembly sandbox; SQL runs against isolated in-memory datasets.</p>
          {a.coding.problems.map((rawRef, i) => {
            const ref = typeof rawRef === "number" ? { language: "javascript" as const, problemIndex: rawRef } : rawRef;
            if (ref.language === "sql") {
              const p = SQL_MACHINE_PROBLEMS[ref.problemIndex];
              if (!p) return null;
              return (
                <Card key={`sql-${p.id}`} eyebrow={`Problem ${i + 1} · SQL · 10 marks`} title={p.title}>
                  <p className="text-sm">{p.prompt}</p>
                  <details className="mt-2 text-xs text-ink-2">
                    <summary className="cursor-pointer">Sample database tables and rows</summary>
                    <pre className="mt-2 overflow-auto rounded bg-wash p-2 font-mono">{`${p.schemaSql}\n${p.sampleDataSql}`}</pre>
                  </details>
                  <SqlMachineEditor problem={p} index={i} />
                </Card>
              );
            }
            const p = CODING_BANK[ref.problemIndex];
            if (!p) return null;
            return (
              <Card key={`js-${ref.problemIndex}`} eyebrow={`Problem ${i + 1} · JavaScript · ${p.topic} · ${p.difficulty} · 10 marks`} title={p.title}>
                <p className="text-sm">{p.prompt}</p>
                <p className="mt-1 font-mono text-xs text-ink-2">Example: solve({p.tests[0].input.map((x) => JSON.stringify(x)).join(", ")}) → {JSON.stringify(p.tests[0].expected)}</p>
                <label className="sr-only" htmlFor={`code${i}`}>Code for {p.title}</label>
                <textarea id={`code${i}`} name={`code${i}`} defaultValue={p.starter} rows={10} spellCheck={false} className="input mt-2 font-mono text-[13px]" />
              </Card>
            );
          })}
          <button className="btn btn-primary">Submit machine test</button>
        </form>
      )}

      {a.stage === "interview" && (
        <form action={submitInterview} className="space-y-4">
          <input type="hidden" name="attempt" value={a.id} />
          {a.coding.results && <p className="text-sm text-ink-2">Machine test: {a.coding.results.map((r) => `${r.title} ${r.passed}/${r.total} tests${r.error ? ` (${r.error})` : ""}`).join(" · ")}</p>}
          <p className="text-sm text-ink-2">Answer as you would out loud. You&rsquo;re scored on which key concepts you cover, and the report lists the ones you missed.</p>
          {d.iq.map((q, i) => (
            <Card key={q.id} eyebrow={`Question ${i + 1} · ${skillName(q.topic)}`}>
              <label htmlFor={`a${q.id}`} className="font-medium">{q.prompt}</label>
              <textarea id={`a${q.id}`} name={`a${q.id}`} rows={4} className="input mt-2" />
            </Card>
          ))}
          <button className="btn btn-primary">Finish and get my report</button>
        </form>
      )}

      {a.stage === "done" && a.report && (
        <div className="grid gap-x-12 gap-y-10 lg:grid-cols-[1fr_1.3fr]">
          <Card eyebrow="Score per round" title={`${a.report.totalPct}% overall`}>
            <ul className="space-y-3">
              {a.report.rounds.map((r) => (
                <li key={r.name}>
                  <div className="flex justify-between text-sm"><span>{r.name}</span><span className="font-mono">{r.score}/{r.max}</span></div>
                  <span className="mt-1 block h-2 overflow-hidden rounded-full bg-line"><span className="block h-full bg-ink" style={{ width: `${(r.score / r.max) * 100}%` }} /></span>
                </li>
              ))}
            </ul>
            <p className="mt-4 rounded-md bg-wash px-3 py-2 font-display text-lg font-bold">{a.report.summary}</p>
            <Link href="/student/path" className="btn btn-primary mt-3">See my learning path</Link>
          </Card>
          <Card eyebrow="Where marks were lost" title="Weak areas">
            <ul className="space-y-3">
              {a.report.weak.map((w) => <li key={w.skill} className="text-sm"><span className="font-medium text-expired">{w.label}</span><p className="text-ink-2">{w.why}</p></li>)}
              {!a.report.weak.length && <li className="text-sm text-verified">No weak areas this time.</li>}
            </ul>
            {a.interview.answers && (
              <details className="mt-4 text-sm">
                <summary className="cursor-pointer text-accent">Interview answers and what you covered</summary>
                <ul className="mt-2 space-y-2">
                  {a.interview.answers.map((x) => <li key={x.id}><p className="font-medium">{x.prompt} <span className="font-mono text-xs">{x.score}/4</span></p><p className="text-xs text-ink-2">Covered: {x.hit.join(", ") || "none"} · Missed: {x.missed.join(", ") || "none"}</p></li>)}
                </ul>
              </details>
            )}
          </Card>
        </div>
      )}
    </>
  );
}
