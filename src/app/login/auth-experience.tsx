"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { login, requestAccount } from "@/app/actions/auth";
import { Flash } from "@/components/ui";
import { Wordmark } from "@/components/shell";

export interface DemoPersona {
  id: string;
  name: string;
  label: string;
  description: string;
  institution: string;
}

function SubmitButton({ children, pendingLabel }: { children: ReactNode; pendingLabel: string }) {
  const { pending } = useFormStatus();
  return (
    <button className="btn btn-primary min-h-12 w-full rounded-lg px-4 text-sm" disabled={pending}>
      {pending ? <><span className="mr-2 inline-block h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />{pendingLabel}</> : children}
    </button>
  );
}

export function AuthExperience({
  personas,
  showDemo,
  authConfigured,
  message,
}: {
  personas: DemoPersona[];
  showDemo: boolean;
  authConfigured: boolean;
  message?: string | string[];
}) {
  const [mode, setMode] = useState<"signin" | "request">("signin");

  return (
    <main className="min-h-screen bg-[#f7f9f6] lg:grid lg:grid-cols-[minmax(390px,0.88fr)_1.12fr]">
      <aside className="relative isolate overflow-hidden bg-[#14221b] px-6 py-7 text-white sm:px-10 lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col lg:px-12 lg:py-9 xl:px-16">
        <div className="absolute inset-0 -z-10 opacity-60" aria-hidden>
          <div className="absolute -left-36 top-24 h-96 w-96 rounded-full bg-[#1f6743]/40 blur-3xl" />
          <div className="absolute -bottom-28 right-[-80px] h-[430px] w-[430px] rounded-full border border-white/10" />
          <div className="absolute -bottom-12 right-[-16px] h-[300px] w-[300px] rounded-full border border-white/10" />
          <div className="absolute bottom-0 right-0 h-56 w-56 bg-[linear-gradient(135deg,transparent_49.7%,rgba(255,255,255,0.08)_50%,transparent_50.3%)] bg-[length:24px_24px]" />
        </div>

        <div className="flex items-center justify-between">
          <Link href="/" aria-label="Proofline home" className="[&_span:last-child]:text-white"><Wordmark size="lg" /></Link>
          <Link href="/verify" className="text-xs font-medium text-white/65 transition-colors hover:text-white">Verify credential ↗</Link>
        </div>

        <div className="mx-auto mt-12 max-w-xl lg:my-auto lg:py-12">
          <div className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[#b2d8be]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#82c69a]" />Proof, not promises
          </div>
          <h1 className="mt-6 max-w-lg font-display text-4xl font-bold leading-[1.04] tracking-[-0.045em] sm:text-5xl">
            Trust the work.<br /><span className="text-[#a8d7b8]">Verify the outcome.</span>
          </h1>
          <p className="mt-5 max-w-lg text-sm leading-7 text-white/65 sm:text-[15px]">
            A connected campus placement platform built around evidence, institutional boundaries and accountable decisions.
          </p>

          <div className="mt-9 space-y-3">
            {[
              ["01", "Evidence-gated verification", "Skills move from claimed to verified only when supported by evidence."],
              ["02", "Postgres Row-Level Security", "Tenant-scoped records keep each institution's data isolated."],
              ["03", "Ed25519 signed credentials", "Credential signatures can be independently verified."],
              ["04", "Human-in-the-loop AI", "Recommendations assist the process; people own the decisions."],
            ].map(([number, title, description]) => (
              <div key={number} className="flex gap-4 rounded-xl border border-white/10 bg-white/[0.045] p-3.5">
                <span className="pt-0.5 font-code text-[10px] text-[#8fc8a5]">{number}</span>
                <div><h2 className="text-[13px] font-semibold">{title}</h2><p className="mt-1 text-[11px] leading-5 text-white/55">{description}</p></div>
              </div>
            ))}
          </div>

          <div className="mt-8 hidden rounded-xl border border-white/10 bg-black/10 p-4 sm:block">
            <div className="flex items-center justify-between text-[9px] font-bold uppercase tracking-[0.12em] text-white/45">
              <span>Append-only audit trail</span><span className="text-[#a8d7b8]">Chain verified</span>
            </div>
            <div className="mt-3 flex items-center gap-2 font-code text-[9px] text-white/65">
              <span className="rounded bg-white/10 px-2 py-1">SHA-256</span><span>6b2e…91af</span><span className="text-white/30">→</span><span>f023…a71c</span><span className="ml-auto text-[#8fc8a5]">✓</span>
            </div>
          </div>
        </div>

        <div className="hidden items-center justify-between border-t border-white/10 pt-5 text-[10px] text-white/45 lg:flex">
          <span>Proofline · Verified skill graphs</span><span>Built for accountable hiring</span>
        </div>
      </aside>

      <section className="flex min-h-screen flex-col px-5 py-7 sm:px-10 lg:px-12 xl:px-20">
        <div className="mx-auto flex w-full max-w-[500px] flex-1 flex-col justify-center py-8">
          <div className="mb-7 lg:hidden"><Link href="/" aria-label="Proofline home"><Wordmark size="lg" /></Link></div>
          <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#0b7a4b]">Welcome to Proofline</p>
          <h2 className="mt-2 font-display text-3xl font-bold tracking-[-0.035em]">Your next step starts here.</h2>
          <p className="mt-2 text-sm leading-6 text-ink-2">Sign in to your workspace or request an institution-linked account.</p>

          <div className="mt-7 rounded-2xl border border-[#e4e9e3] bg-white p-5 shadow-[0_16px_50px_-36px_rgba(21,33,28,0.28)] sm:p-7">
            <div role="tablist" aria-label="Account options" className="grid grid-cols-2 rounded-lg bg-[#f1f4f0] p-1">
              <button type="button" role="tab" aria-selected={mode === "signin"} aria-controls="signin-panel" onClick={() => setMode("signin")} className={`min-h-10 rounded-md px-3 text-sm font-semibold transition-colors ${mode === "signin" ? "bg-white text-ink shadow-sm" : "text-ink-2 hover:text-ink"}`}>Sign In</button>
              <button type="button" role="tab" aria-selected={mode === "request"} aria-controls="request-panel" onClick={() => setMode("request")} className={`min-h-10 rounded-md px-3 text-sm font-semibold transition-colors ${mode === "request" ? "bg-white text-ink shadow-sm" : "text-ink-2 hover:text-ink"}`}>Request / Create Account</button>
            </div>

            <div className="mt-5" aria-live="polite"><Flash msg={message} /></div>

            {mode === "signin" ? (
              <div id="signin-panel" role="tabpanel">
                <div className="mb-5">
                  <h3 className="text-sm font-bold">Sign in to your workspace</h3>
                  <p className="mt-1 text-xs leading-5 text-ink-2">Use the email and password associated with your institution-provisioned account.</p>
                </div>
                <form action={login} className="space-y-4">
                  <input type="hidden" name="returnTo" value="/login" />
                  <label htmlFor="signin-email" className="block">
                    <span className="field-label">Email address</span>
                    <input id="signin-email" required autoComplete="username" type="email" name="email" placeholder="you@institution.edu" className="input min-h-11 rounded-lg" />
                  </label>
                  <label htmlFor="signin-password" className="block">
                    <span className="field-label">Password</span>
                    <input id="signin-password" required autoComplete="current-password" type="password" name="password" placeholder="Enter your password" className="input min-h-11 rounded-lg" />
                  </label>
                  {!authConfigured && <p className="rounded-lg bg-[#f7f3e8] px-3 py-2.5 text-xs leading-5 text-[#73521a]">Supabase Auth is not configured in this environment. Use the demo sandbox below or ask an administrator to configure Auth.</p>}
                  <div className="pt-1"><SubmitButton pendingLabel="Signing in…">Sign in securely <span aria-hidden>→</span></SubmitButton></div>
                </form>
                <p className="mt-4 flex items-start gap-2 text-[11px] leading-5 text-ink-2"><span className="mt-px text-[#0b7a4b]">●</span>Workspace access is checked against your verified Supabase identity and institution membership.</p>
              </div>
            ) : (
              <div id="request-panel" role="tabpanel">
                <div className="mb-5">
                  <h3 className="text-sm font-bold">Request or create an account</h3>
                  <p className="mt-1 text-xs leading-5 text-ink-2">When Supabase public sign-up is enabled, your request is sent to Auth with your institution and role. Your institution must still provision workspace access.</p>
                </div>
                <form action={requestAccount} className="space-y-3.5">
                  <input type="hidden" name="returnTo" value="/login" />
                  <label htmlFor="request-name" className="block">
                    <span className="field-label">Full name</span>
                    <input id="request-name" required autoComplete="name" name="name" placeholder="Your name" className="input min-h-10 rounded-lg" />
                  </label>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label htmlFor="request-role" className="block">
                      <span className="field-label">I am a</span>
                      <select id="request-role" name="role" required defaultValue="student" className="input min-h-10 rounded-lg">
                        <option value="student">Student</option>
                        <option value="officer">Placement Officer</option>
                        <option value="recruiter">Recruiter</option>
                      </select>
                    </label>
                    <label htmlFor="request-institution" className="block">
                      <span className="field-label">College / Institution</span>
                      <input id="request-institution" required autoComplete="organization" name="institution" placeholder="Institution name" className="input min-h-10 rounded-lg" />
                    </label>
                  </div>
                  <label htmlFor="request-email" className="block">
                    <span className="field-label">Email address</span>
                    <input id="request-email" required autoComplete="email" type="email" name="email" placeholder="you@institution.edu" className="input min-h-10 rounded-lg" />
                  </label>
                  <label htmlFor="request-password" className="block">
                    <span className="field-label">Create password</span>
                    <input id="request-password" required minLength={8} autoComplete="new-password" type="password" name="password" placeholder="At least 8 characters" className="input min-h-10 rounded-lg" />
                  </label>
                  {!authConfigured && <p className="rounded-lg bg-[#f7f3e8] px-3 py-2.5 text-xs leading-5 text-[#73521a]">Direct account creation is unavailable until Supabase Auth is configured. Your institution can provision an account for you.</p>}
                  <div className="pt-1"><SubmitButton pendingLabel="Submitting request…">Continue with account request <span aria-hidden>→</span></SubmitButton></div>
                  <p className="text-[10px] leading-4 text-ink-2">Public sign-up can be restricted by your institution. No Proofline workspace access is granted until an administrator maps your verified Auth identity to an institution.</p>
                </form>
              </div>
            )}
          </div>

          {showDemo && personas.length > 0 && (
            <details className="group mt-5 rounded-xl border border-[#e1e7e0] bg-white/70">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-4 py-3.5 [&::-webkit-details-marker]:hidden">
                <span><span className="block text-xs font-bold text-ink">Hackathon Demo Sandbox</span><span className="mt-0.5 block text-[10px] text-ink-2">One-click personas · local/demo mode only</span></span>
                <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#eef3ee] text-sm font-semibold text-ink-2 transition-transform group-open:rotate-45" aria-hidden>+</span>
              </summary>
              <div className="border-t border-line px-4 pb-4 pt-3">
                <p className="mb-3 text-[10px] leading-4 text-ink-2">Jump directly into a role workspace. Demo sessions remain tenant-scoped.</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {personas.map((persona) => (
                    <form key={persona.id} action={login}>
                      <input type="hidden" name="userId" value={persona.id} />
                      <input type="hidden" name="returnTo" value="/login" />
                      <button className="group/card flex min-h-[68px] w-full items-center justify-between gap-3 rounded-lg border border-line bg-white px-3 py-2.5 text-left transition-colors hover:border-[#9db6a4] hover:bg-[#f8faf7] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#17643d]">
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-bold text-ink">{persona.label}</span>
                          <span className="mt-0.5 block truncate text-[10px] text-ink-2">{persona.name} · {persona.institution}</span>
                          <span className="mt-1 block truncate text-[9px] text-ink-2">{persona.description}</span>
                        </span>
                        <span aria-hidden className="shrink-0 text-sm text-[#0b7a4b] transition-transform group-hover/card:translate-x-0.5">→</span>
                      </button>
                    </form>
                  ))}
                </div>
              </div>
            </details>
          )}

          <div className="mt-6 flex items-center justify-between text-[11px] text-ink-2">
            <Link href="/" className="font-medium transition-colors hover:text-ink">← Back to Proofline</Link>
            <span>Need access? Contact your institution.</span>
          </div>
        </div>
        <footer className="mx-auto flex w-full max-w-[500px] justify-between border-t border-[#e4e9e3] py-4 text-[10px] text-ink-2">
          <span>© Proofline</span><Link href="/verify" className="hover:text-ink">Credential verification</Link>
        </footer>
      </section>
    </main>
  );
}
