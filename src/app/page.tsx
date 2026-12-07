import Link from "next/link";
import { Wordmark } from "@/components/shell";

export const dynamic = "force-dynamic";

const roles = [
  {
    number: "01",
    title: "Students",
    description: "Turn real work into a skill passport recruiters can trust.",
    bullets: ["Connect evidence to every claim", "See gaps and a clear next step"],
  },
  {
    number: "02",
    title: "Placement Officers",
    description: "Run a complete, explainable placement workflow.",
    bullets: ["Find cohort-wide skill gaps", "Review every recommendation"],
  },
  {
    number: "03",
    title: "Recruiters",
    description: "Meet candidates whose skills have proof behind them.",
    bullets: ["Search verified skills", "Run structured campus drives"],
  },
  {
    number: "04",
    title: "University Admins",
    description: "See university-wide outcomes without crossing college boundaries.",
    bullets: ["Compare aggregate outcomes", "Keep each college isolated"],
  },
];

const passport = [
  { label: "Claimed", proof: "Docker · self-reported", tone: "text-[#64736b]", mark: "○" },
  { label: "Observed", proof: "QuickJS task · 8/10 checks", tone: "text-[#a86400]", mark: "◉" },
  { label: "Evidence-linked", proof: "repo · a84c91e · SQL sandbox", tone: "text-[#2457a6]", mark: "↗" },
  { label: "Verified", proof: "Mentor attested · 12 Oct", tone: "text-[#0b7a4b]", mark: "✓" },
  { label: "Expired", proof: "Linux lab · refresh required", tone: "text-[#b42318]", mark: "↻" },
];

export default function Home() {
  return (
    <main className="min-h-screen overflow-hidden bg-[#fbfcfa]">
      <header className="sticky top-0 z-20 border-b border-[#e5e9e4]/90 bg-[#fbfcfa]/90 backdrop-blur-xl">
        <nav aria-label="Main navigation" className="mx-auto flex h-[72px] max-w-7xl items-center justify-between px-5 sm:px-8">
          <Link href="/" aria-label="Proofline home"><Wordmark size="lg" /></Link>
          <div className="hidden items-center gap-8 text-sm font-medium text-ink-2 md:flex">
            <a href="#how-it-works" className="transition-colors hover:text-ink">How it works</a>
            <Link href="/verify" className="transition-colors hover:text-ink">Trust &amp; verification</Link>
          </div>
          <div className="flex items-center gap-3">
            <Link href="/login" className="hidden px-3 py-2 text-sm font-semibold text-ink-2 transition-colors hover:text-ink sm:inline-flex">Sign in</Link>
            <Link href="/login" className="btn btn-primary px-4 py-2 text-sm">Launch workspace <span aria-hidden>↗</span></Link>
          </div>
        </nav>
      </header>

      <section className="relative mx-auto grid max-w-7xl items-center gap-14 px-5 pb-20 pt-16 sm:px-8 sm:pt-24 lg:grid-cols-[0.94fr_1.06fr] lg:gap-16 lg:pb-28">
        <div className="pointer-events-none absolute -left-48 top-8 -z-10 h-[520px] w-[520px] rounded-full bg-[#e6f3eb] opacity-70 blur-3xl" />
        <div>
          <div className="inline-flex items-center gap-2 rounded-full border border-[#dbe8df] bg-white/80 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.13em] text-[#286344]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#16935b]" />
            Verified skill graphs · auditable campus placements
          </div>
          <h1 className="mt-7 max-w-[680px] font-display text-[3.1rem] font-extrabold leading-[0.99] tracking-[-0.055em] sm:text-[4.25rem] lg:text-[4.75rem]">
            No skill is verified until the proof is in.
          </h1>
          <p className="mt-6 max-w-xl text-lg leading-8 text-ink-2 sm:text-[19px]">
            Proofline turns evidence into trusted skill profiles, uses AI to bridge the gaps, and keeps every hiring decision in human hands.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <Link href="/login" className="btn btn-primary min-h-12 gap-2 rounded-lg px-5 text-[15px] shadow-[0_8px_24px_-12px_rgba(21,33,28,0.6)]">
              Launch workspace <span aria-hidden>→</span>
            </Link>
            <Link href="/verify" className="btn min-h-12 gap-2 rounded-lg border-transparent bg-white/70 px-5 text-[15px] hover:border-line">
              Verify a credential <span aria-hidden>↗</span>
            </Link>
          </div>
          <div className="mt-10 flex flex-wrap gap-x-7 gap-y-3 border-t border-[#e4e9e3] pt-5 text-xs font-medium text-ink-2">
            <span className="inline-flex items-center gap-2"><span className="text-[#0b7a4b]">✓</span> Evidence before claims</span>
            <span className="inline-flex items-center gap-2"><span className="text-[#0b7a4b]">✓</span> Decisions with a human owner</span>
            <span className="inline-flex items-center gap-2"><span className="text-[#0b7a4b]">✓</span> Tenant-isolated by design</span>
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-[640px]">
          <div className="absolute -inset-4 -z-10 rounded-[32px] bg-gradient-to-br from-[#dff0e5] via-[#f2f4ee] to-[#e6edfa] blur-xl" />
          <div className="overflow-hidden rounded-2xl border border-white/80 bg-white shadow-[0_32px_90px_-40px_rgba(25,49,37,0.3)]">
            <div className="flex items-center justify-between border-b border-line px-5 py-4 sm:px-6">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.15em] text-ink-2">Live skill passport</p>
                <p className="mt-1 font-display text-lg font-bold">Backend engineering <span className="font-sans text-xs font-medium text-ink-2">· specimen</span></p>
              </div>
              <span className="rounded-full bg-[#e7f4ec] px-2.5 py-1 text-[10px] font-bold text-[#17643d]">4 / 5 verified</span>
            </div>
            <div className="px-5 py-3 sm:px-6">
              <div className="mb-1 grid grid-cols-[1fr_auto] text-[10px] font-bold uppercase tracking-[0.12em] text-ink-2">
                <span>Skill evidence trail</span><span>Current state</span>
              </div>
              <ul className="divide-y divide-line">
                {passport.map((state) => (
                  <li key={state.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 py-3">
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold">{state.proof}</p>
                      <p className="mt-0.5 text-[10px] text-ink-2">Source recorded · audit trail attached</p>
                    </div>
                    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[11px] font-bold ${state.tone}`}>
                      <span aria-hidden>{state.mark}</span>{state.label}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-[#f7f9f6] px-5 py-3 text-[10px] text-ink-2 sm:px-6">
              <span className="font-code">sha256 · 9bf2…8c14</span><span>Evidence ages out. Verification does not.</span>
            </div>
          </div>
          <div className="absolute -bottom-5 -left-3 hidden rounded-xl border border-white bg-white px-4 py-3 shadow-lg sm:block">
            <p className="text-[9px] font-bold uppercase tracking-[0.14em] text-ink-2">Every claim has a trail</p>
            <p className="mt-1 text-xs font-semibold"><span className="text-[#0b7a4b]">●</span> Observed &nbsp;→&nbsp; Verified</p>
          </div>
        </div>
      </section>

      <section id="how-it-works" className="border-y border-[#e6eae5] bg-white py-20 sm:py-24">
        <div className="mx-auto max-w-7xl px-5 sm:px-8">
          <div className="mb-10 flex flex-wrap items-end justify-between gap-5">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#0b7a4b]">One connected workflow</p>
              <h2 className="mt-3 max-w-2xl font-display text-3xl font-bold tracking-[-0.035em] sm:text-4xl">Proof that moves from student work to hiring decisions.</h2>
            </div>
            <p className="max-w-sm text-sm leading-6 text-ink-2">A shared source of truth for students, placement teams, recruiters and university leadership.</p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <article className="rounded-2xl border border-line bg-[#fbfcfa] p-6 sm:p-8">
              <div className="flex items-start justify-between gap-4">
                <div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#0b7a4b]">01 · Evidence</p><h3 className="mt-2 font-display text-xl font-bold">Evidence-gated skill passport</h3></div>
                <span className="rounded-lg bg-[#e7f4ec] p-2 text-lg text-[#0b7a4b]" aria-hidden>⌁</span>
              </div>
              <p className="mt-2 max-w-lg text-sm leading-6 text-ink-2">Skills progress from claimed to observed, evidence-linked and verified. Stale proof expires instead of living forever on a CV.</p>
              <div className="mt-6 rounded-xl border border-line bg-white p-4">
                <div className="flex flex-wrap gap-1.5">
                  {["Claimed", "Observed", "Evidence-linked", "Verified", "Expired"].map((stage, i) => <span key={stage} className={`rounded-md px-2 py-1 text-[9px] font-bold ${i === 3 ? "bg-[#e7f4ec] text-[#17643d]" : "bg-[#f1f3f0] text-ink-2"}`}>{stage}</span>)}
                </div>
                <div className="mt-4 grid gap-2 border-t border-line pt-3 text-[10px] sm:grid-cols-3">
                  <span><b className="block text-ink">Commit hash</b><span className="font-code text-ink-2">a84c91e</span></span>
                  <span><b className="block text-ink">QuickJS / SQL</b><span className="text-ink-2">sandbox checks passed</span></span>
                  <span><b className="block text-ink">Mentor attestation</b><span className="text-ink-2">signed · 12 Oct</span></span>
                </div>
              </div>
            </article>

            <article className="rounded-2xl border border-line bg-[#fbfcfa] p-6 sm:p-8">
              <div className="flex items-start justify-between gap-4">
                <div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#2457a6]">02 · Readiness</p><h3 className="mt-2 font-display text-xl font-bold">AI gap-bridging &amp; mock drives</h3></div>
                <span className="rounded-lg bg-[#edf1fa] p-2 text-lg text-[#2457a6]" aria-hidden>▦</span>
              </div>
              <p className="mt-2 max-w-lg text-sm leading-6 text-ink-2">Translate market demand into cohort-level gaps, practical learning paths and consistent, role-specific mock drives.</p>
              <div className="mt-6 rounded-xl border border-line bg-white p-4">
                <div className="flex items-center justify-between text-[10px] font-bold"><span>Cohort skills gap</span><span className="text-ink-2">CSE · 2027</span></div>
                <div className="mt-3 grid grid-cols-[62px_repeat(4,1fr)] items-center gap-1.5 text-center text-[9px]">
                  <span /><span className="text-ink-2">Python</span><span className="text-ink-2">SQL</span><span className="text-ink-2">Cloud</span><span className="text-ink-2">Testing</span>
                  {[
                    ["Backend", "bg-[#d6eadc]", "bg-[#f5e6ca]", "bg-[#f3d9d4]", "bg-[#dce9df]"],
                    ["Data", "bg-[#dce9df]", "bg-[#efd8d4]", "bg-[#f5e6ca]", "bg-[#eee9d9]"],
                    ["DevOps", "bg-[#f5e6ca]", "bg-[#eee9d9]", "bg-[#f3d9d4]", "bg-[#dce9df]"],
                  ].map((row) => <div key={row[0]} className="contents"><span className="text-left font-semibold">{row[0]}</span>{row.slice(1).map((tone, i) => <span key={i} className={`h-5 rounded ${tone}`} />)}</div>)}
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[9px]">
                  <span className="font-bold">3-round mock drive</span><span className="rounded-full bg-[#f1f3f0] px-2 py-1">01 Aptitude</span><span className="rounded-full bg-[#f1f3f0] px-2 py-1">02 Technical</span><span className="rounded-full bg-[#f1f3f0] px-2 py-1">03 Interview</span>
                </div>
              </div>
            </article>

            <article className="rounded-2xl border border-line bg-[#fbfcfa] p-6 sm:p-8">
              <div className="flex items-start justify-between gap-4">
                <div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#a86400]">03 · Oversight</p><h3 className="mt-2 font-display text-xl font-bold">Human-controlled orchestrator</h3></div>
                <span className="rounded-lg bg-[#f7efe0] p-2 text-lg text-[#a86400]" aria-hidden>◎</span>
              </div>
              <p className="mt-2 max-w-lg text-sm leading-6 text-ink-2">Versioned eligibility rules propose the next step. A person reviews, approves or rejects every consequential decision.</p>
              <div className="mt-6 grid gap-3 sm:grid-cols-[1fr_0.82fr]">
                <div className="rounded-xl border border-line bg-white p-4">
                  <div className="flex items-center justify-between text-[10px]"><span className="font-bold">Eligibility rules</span><span className="rounded-full bg-[#e7f4ec] px-2 py-0.5 font-bold text-[#17643d]">v2.4 active</span></div>
                  <p className="mt-3 text-[10px] leading-5 text-ink-2">Verified skills ≥ 2<br />CGPA ≥ 7.0 · Backlogs ≤ 1</p>
                  <div className="mt-3 border-t border-line pt-3 text-[10px]"><span className="font-bold text-[#17643d]">Four-fifths (80%) fairness check</span><span className="ml-2 text-ink-2">review passed</span></div>
                </div>
                <div className="rounded-xl border border-line bg-white p-4">
                  <div className="flex items-center justify-between text-[10px]"><span className="font-bold">Approval queue</span><span className="text-ink-2">3 pending</span></div>
                  <div className="mt-3 space-y-3 text-[10px]">
                    <p className="flex items-center justify-between"><span>Drive eligibility</span><span className="rounded-full bg-[#fff4dd] px-2 py-0.5 font-semibold text-[#8a5900]">Review</span></p>
                    <p className="flex items-center justify-between"><span>Recruiter access</span><span className="rounded-full bg-[#f1f3f0] px-2 py-0.5 font-semibold text-ink-2">Review</span></p>
                  </div>
                </div>
              </div>
            </article>

            <article id="trust" className="rounded-2xl border border-[#20362b] bg-[#14221b] p-6 text-white sm:p-8">
              <div className="flex items-start justify-between gap-4">
                <div><p className="text-[10px] font-bold uppercase tracking-[0.15em] text-[#8fc8a5]">04 · Trust</p><h3 className="mt-2 font-display text-xl font-bold">Multi-tenant &amp; cryptographic trust</h3></div>
                <span className="rounded-lg bg-white/10 p-2 text-lg text-[#a8d7b8]" aria-hidden>⌑</span>
              </div>
              <p className="mt-2 max-w-lg text-sm leading-6 text-white/65">Built for separate institutions, verifiable credentials and an audit history designed to reveal tampering.</p>
              <div className="mt-6 grid gap-2 sm:grid-cols-3">
                {[["01", "Postgres RLS", "tenant isolation"], ["02", "Ed25519", "signed credentials"], ["03", "SHA-256", "tamper-evident audit chain"]].map(([n, title, detail]) => <div key={title} className="rounded-xl border border-white/10 bg-white/[0.05] p-3"><span className="font-code text-[9px] text-[#8fc8a5]">{n} / TRUST</span><p className="mt-3 text-sm font-bold">{title}</p><p className="mt-0.5 text-[10px] text-white/55">{detail}</p></div>)}
              </div>
              <Link href="/verify" className="mt-5 inline-flex items-center gap-2 text-xs font-semibold text-[#a8d7b8] hover:text-white">Explore trust &amp; verification <span aria-hidden>→</span></Link>
            </article>
          </div>
        </div>
      </section>

      <section className="mx-auto max-w-7xl px-5 py-20 sm:px-8 sm:py-24">
        <div className="mb-9 text-center">
          <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#0b7a4b]">One platform, four perspectives</p>
          <h2 className="mt-3 font-display text-3xl font-bold tracking-[-0.035em] sm:text-4xl">Better outcomes for everyone in the loop.</h2>
        </div>
        <div className="grid overflow-hidden rounded-2xl border border-line bg-white sm:grid-cols-2 lg:grid-cols-4">
          {roles.map((role, i) => (
            <article key={role.title} className={`p-6 sm:p-7 ${i > 0 ? "border-t border-line sm:border-l sm:border-t-0" : ""} ${i === 2 ? "lg:border-t-0" : ""}`}>
              <p className="font-code text-[10px] text-[#0b7a4b]">{role.number} / ROLE</p>
              <h3 className="mt-4 font-display text-lg font-bold">{role.title}</h3>
              <p className="mt-2 min-h-[48px] text-sm leading-6 text-ink-2">{role.description}</p>
              <ul className="mt-5 space-y-2.5 text-xs font-medium text-ink-2">
                {role.bullets.map((bullet) => <li key={bullet} className="flex gap-2"><span className="text-[#0b7a4b]">✓</span>{bullet}</li>)}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section className="px-5 pb-20 sm:px-8 sm:pb-24">
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-6 rounded-2xl bg-[#14221b] px-7 py-9 text-white sm:flex-row sm:items-center sm:px-10 sm:py-10">
          <div><p className="text-xs font-bold uppercase tracking-[0.15em] text-[#a8d7b8]">Make every claim count</p><h2 className="mt-2 font-display text-2xl font-bold tracking-[-0.03em] sm:text-3xl">Bring proof to the placement process.</h2></div>
          <Link href="/login" className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-white px-5 text-sm font-bold text-[#14221b] transition-colors hover:bg-[#e8f4ec]">Launch workspace <span aria-hidden>→</span></Link>
        </div>
      </section>

      <footer className="border-t border-line bg-white">
        <div className="mx-auto flex max-w-7xl flex-col gap-5 px-5 py-7 text-xs text-ink-2 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <Link href="/" aria-label="Proofline home"><Wordmark /></Link>
          <p>Evidence-led skills. Human-led decisions.</p>
          <div className="flex flex-wrap gap-5 font-medium">
            <a href="#how-it-works" className="hover:text-ink">How it works</a>
            <Link href="/verify" className="hover:text-ink">Trust &amp; verification</Link>
            <Link href="/login" className="hover:text-ink">Sign in</Link>
          </div>
        </div>
      </footer>
    </main>
  );
}
