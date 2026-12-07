import Link from "next/link";
import { login } from "./actions/auth";
import { rows, withSystem } from "@/lib/db";
import type { SkillState } from "@/lib/engine/skills";
import { Flash, Ladder } from "@/components/ui";
import { Wordmark } from "@/components/shell";

export const dynamic = "force-dynamic";

interface Persona { id: string; name: string; role: string; title: string | null; tenant: string | null }

const ROLE_LABEL: Record<string, string> = { student: "Student", officer: "T&P officer", dept_head: "Dept head", recruiter: "Recruiter", uni_admin: "University" };
const ROLE_ORDER = ["student", "officer", "dept_head", "recruiter", "uni_admin"];

// Illustrative specimen (fictional student), so the page shows the product without exposing a real profile pre-login.
const SPECIMEN: { skill: string; state: SkillState; proof: string }[] = [
  { skill: "Data Structures & Algorithms", state: "verified", proof: "212 problems on LeetCode · 58 commits over 31 days" },
  { skill: "Python", state: "verified", proof: "Mentor sign-off after a live modification task" },
  { skill: "SQL & Databases", state: "evidence_linked", proof: "DBMS lab project. Needs a test score to verify" },
  { skill: "Docker", state: "claimed", proof: "Listed on profile. No evidence yet" },
  { skill: "Linux", state: "expired", proof: "Lab practical, 14 months old. Refresh to re-verify" },
];

export default async function Home({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const isProduction = process.env.NODE_ENV === "production";
  const personas = isProduction ? [] : await withSystem((tx) => rows<Persona>(tx, "select u.id, u.name, u.role, u.title, t.name tenant from users u left join tenants t on t.id = u.tenant_id"));
  const groups = new Map<string, Persona[]>();
  for (const p of personas.sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))) {
    const k = p.tenant ?? "Western State Technical University";
    groups.set(k, [...(groups.get(k) ?? []), p]);
  }

  return (
    <main className="min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <Wordmark size="lg" />
        <Link href="/verify" className="text-sm font-medium underline decoration-line underline-offset-4 hover:decoration-ink">Verify a credential</Link>
      </header>

      <section className="mx-auto grid max-w-6xl gap-12 px-6 pb-16 pt-6 lg:grid-cols-[1fr_1.05fr] lg:items-center lg:pt-14">
        <div>
          <h1 className="font-display text-[2.75rem] font-extrabold leading-[1.02] tracking-[-0.025em] sm:text-[3.6rem]">
            No skill is verified until the proof is in.
          </h1>
          <p className="mt-5 max-w-md text-lg leading-relaxed text-ink-2">
            Placement profiles built from code, test scores and mentor sign-offs, with every eligibility decision on the record.
          </p>
          <a href="#sign-in" className="btn btn-primary mt-8 min-h-11 px-5 text-[15px]">{isProduction ? "Sign in" : "Try the demo"}</a>
        </div>

        <figure className="rounded-xl bg-wash p-2" aria-label="Example skill profile">
          <div className="rounded-lg bg-white p-6 shadow-[0_1px_2px_rgb(21_33_28/0.06),0_8px_24px_-12px_rgb(21_33_28/0.18)]">
            <div className="flex items-baseline justify-between gap-4 border-b border-line pb-3">
              <div>
                <p className="font-display text-lg font-bold">Meghna Iyer</p>
                <p className="text-xs text-ink-2">B.E. Computer Engineering · Batch 2027 · Target: Backend Developer</p>
              </div>
              <span className="text-xs text-ink-2">Example</span>
            </div>
            <ul className="divide-y divide-line">
              {SPECIMEN.map((s) => (
                <li key={s.skill} className="grid items-center gap-x-4 gap-y-1 py-3 sm:grid-cols-[1fr_auto]">
                  <span className="text-sm font-semibold">{s.skill}</span>
                  <Ladder state={s.state} />
                  <span className="text-xs text-ink-2 sm:col-span-2">{s.proof}</span>
                </li>
              ))}
            </ul>
          </div>
          <figcaption className="px-3 pb-1 pt-3 text-xs text-ink-2">
            Claimed → Observed → Evidence-linked → Verified. Proof older than a year expires.
          </figcaption>
        </figure>
      </section>

      <section id="sign-in" className="border-t border-line bg-wash" aria-labelledby="signin">
        <div className="mx-auto max-w-6xl px-6 py-14">
          <h2 id="signin" className="font-display text-2xl font-bold">{isProduction ? "Sign in to Proofline" : "Sign in as a demo user"}</h2>
          <p className="mt-1 text-sm text-ink-2">{isProduction ? "Use the account provided by your institution." : "Each college is its own tenant. Try one user from each and neither can see the other&rsquo;s data."}</p>
          <div className="mt-6"><Flash msg={msg} /></div>
          {isProduction ? (
            <form action={login} className="mt-6 grid max-w-md gap-4">
              <label className="grid gap-1 text-sm font-semibold">
                Email
                <input required autoComplete="username" type="email" name="email" className="min-h-11 rounded-md border border-line bg-white px-3 font-normal" />
              </label>
              <label className="grid gap-1 text-sm font-semibold">
                Password
                <input required autoComplete="current-password" type="password" name="password" className="min-h-11 rounded-md border border-line bg-white px-3 font-normal" />
              </label>
              <button className="btn btn-primary mt-2 min-h-11 px-5 text-[15px]">Sign in</button>
            </form>
          ) : <div className="grid gap-x-10 gap-y-10 md:grid-cols-3">
            {[...groups].map(([tenant, ps]) => (
              <div key={tenant}>
                <h3 className="border-b border-ink pb-2 text-sm font-bold">{tenant}</h3>
                <ul className="divide-y divide-line">
                  {ps.map((p) => (
                    <li key={p.id}>
                      <form action={login}>
                        <input type="hidden" name="userId" value={p.id} />
                        <button className="group grid w-full grid-cols-[1fr_auto] items-center gap-x-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
                          <span className="text-[15px] font-semibold group-hover:underline group-hover:underline-offset-4">{p.name}</span>
                          <span className="text-xs font-semibold text-ink-2">{ROLE_LABEL[p.role]} <span aria-hidden className="inline-block transition-transform duration-150 group-hover:translate-x-0.5">→</span></span>
                          <span className="col-span-2 text-xs text-ink-2">{p.title}</span>
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>}
        </div>
      </section>
    </main>
  );
}
