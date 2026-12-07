"use client";

import { useEffect, useState, useTransition } from "react";
import { startRepoDefense, submitRepoDefense, type DefenseChallenge } from "@/app/actions/student";

export function RepoDefenseChallenge({ skill, evidenceId }: { skill: string; evidenceId: number }) {
  const [challenge, setChallenge] = useState<DefenseChallenge | null>(null);
  const [code, setCode] = useState("");
  const [remaining, setRemaining] = useState(120);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState<{ status: "passed" | "failed" | "expired"; passed: number; total: number; error?: string } | null>(null);
  const [busy, startTransition] = useTransition();

  useEffect(() => {
    if (!challenge || result) return;
    const tick = () => setRemaining(Math.max(0, Math.ceil((Date.parse(challenge.expiresAt) - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [challenge, result]);

  function begin() {
    setMessage("");
    startTransition(async () => {
      try {
        const next = await startRepoDefense(skill, evidenceId);
        setChallenge(next);
        setCode(next.starter);
        setRemaining(120);
        setResult(null);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not start the challenge.");
      }
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge || remaining <= 0) return;
    startTransition(async () => {
      try {
        const outcome = await submitRepoDefense(challenge.id, code);
        setResult(outcome);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not submit the challenge.");
      }
    });
  }

  return (
    <>
      <button type="button" className="btn mt-2" onClick={begin} disabled={busy}>
        {busy ? "Starting…" : "Verify via Live Repo Defense"}
      </button>
      {message && <p role="status" className="mt-2 text-xs text-expired">{message}</p>}
      {challenge && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="presentation">
          <section role="dialog" aria-modal="true" aria-labelledby={`defense-title-${challenge.id}`} className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="eyebrow">Live repo defense · QuickJS sandbox</p>
                <h2 id={`defense-title-${challenge.id}`} className="mt-1 font-display text-xl font-bold">{challenge.title}</h2>
              </div>
              <button type="button" className="btn" aria-label="Close challenge" onClick={() => setChallenge(null)}>Close</button>
            </div>
            <p className="mt-3 text-sm text-ink-2">{challenge.prompt}</p>
            <div className="mt-4 rounded-lg bg-wash p-3">
              <p className="text-xs font-semibold text-ink-2">Repository context · {challenge.sourcePath}</p>
              <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-words text-xs">{challenge.sourceSnippet}</pre>
            </div>
            <form onSubmit={submit} className="mt-4">
              <div className="mb-2 flex items-center justify-between">
                <label htmlFor={`defense-code-${challenge.id}`} className="field-label">Your solve(nums) implementation</label>
                <span aria-live="polite" className={`font-mono text-sm font-bold ${remaining <= 15 ? "text-expired" : "text-ink"}`}>
                  {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")}
                </span>
              </div>
              <textarea
                id={`defense-code-${challenge.id}`}
                className="input min-h-40 font-mono text-sm"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                maxLength={20_000}
                spellCheck={false}
                disabled={Boolean(result) || remaining <= 0 || busy}
              />
              <p className="mt-2 text-xs text-ink-2">Your code runs with no network or filesystem access and is graded on hidden edge-case assertions.</p>
              {result ? (
                <div role="status" className={`mt-4 rounded-md px-3 py-2 text-sm ${result.status === "passed" ? "bg-[#e3f2ea] text-verified" : "bg-[#fbe6e4] text-expired"}`}>
                  {result.status === "passed" ? `Passed all ${result.total} assertions. This skill is now verified for 12 months.` :
                    result.status === "expired" ? "The challenge expired before completion." : `Passed ${result.passed} of ${result.total} assertions.`}
                  {result.status === "passed" && <span className="mt-1 block font-mono text-xs">Proof run ID: {challenge.id}</span>}
                  {result.error && <span className="mt-1 block">{result.error}</span>}
                </div>
              ) : (
                <button className="btn btn-primary mt-3" type="submit" disabled={busy || remaining <= 0}>
                  {busy ? "Running tests…" : remaining <= 0 ? "Time expired" : "Run tests & submit"}
                </button>
              )}
            </form>
          </section>
        </div>
      )}
    </>
  );
}
