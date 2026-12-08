import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { one, rows, withTenant } from "@/lib/db";
import { HEAT_SKILLS, cohort, heatmapSql, metrics } from "@/lib/services/metrics";
import { skillName } from "@/lib/taxonomy";
import { Card, Field, Flash, PageHeader, Pill, Stat, fmtDate, fmtDateTime } from "@/components/ui";
import { marketTrends } from "@/lib/engine/gap";
import { IngestLiveJD } from "@/components/IngestLiveJD";
import { CompanyReplyIngest } from "@/components/CompanyReplyIngest";
import { reviewSubmittedEvidence } from "@/app/actions/officer";

// Sequential gap scale: near-white when the batch is covered, deep red when most of it is not verified.
const HEAT_BINS: [number, string, string][] = [
  [20, "#eef4f0", "var(--color-ink)"], [40, "#fbe3d6", "var(--color-ink)"], [60, "#f3b29a", "var(--color-ink)"],
  [80, "#d9664c", "#fff"], [101, "#a3241a", "#fff"],
];
const heat = (weak: number) => HEAT_BINS.find(([max]) => weak < max) ?? HEAT_BINS[HEAT_BINS.length - 1];
const SHORT: Record<string, string> = { dsa: "DSA", sql: "SQL", cloud: "Cloud", ml: "ML", rest: "REST APIs" };

export default async function OfficerHome({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("officer", "dept_head");
  const scope = u.role === "dept_head" ? u.branch : null;
  const d = await withTenant(u.tenant_id, async (tx) => ({
    m: await metrics(tx, scope),
    c: await cohort(tx, scope),
    marketJobs: await rows<{ skills: string[]; posted_at: string }>(tx, "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions"),
    companies: await rows<{ id: string; name: string }>(tx, "select id, name from companies order by name"),
    pending: await one<{ n: number; c: number }>(tx, "select count(*) n, count(*) filter (where affects_candidacy) c from agent_actions where status='proposed'"),
    risk: await one<{ n: number }>(tx, "select count(*) n from risk_flags where status='proposed'"),
    appeals: await one<{ n: number }>(tx, "select count(*) n from appeals where status='open'"),
    interventions: await rows<{ title: string; skill: string; held_on: string; cohort: string; before_pct: number; after_pct: number | null }>(tx, "select * from interventions order by held_on desc"),
    activity: await rows<{ id: number; agent: string; summary: string; status: string; created_at: string }>(tx, "select id, agent, summary, status, created_at from agent_actions order by created_at desc limit 6"),
    evidenceQueue: await rows<{
      id: number; student_id: string; student_name: string; branch: string; roll: string; title: string;
      type: string; url: string | null; details: Record<string, unknown>; skills: { skill: string }[]; observed_at: string;
    }>(tx, `select e.id, e.student_id, s.name student_name, s.branch, s.roll, e.title, e.type, e.url, e.details, e.skills, e.observed_at
      from evidence e join students s on s.id=e.student_id
      where e.source='Submitted by student'
        and coalesce(e.details->>'reviewStatus','pending')='pending'
        and ($1::text is null or s.branch=$1)
      order by e.observed_at asc limit 30`, [u.role === "dept_head" ? (u.branch ?? "") : null]),
  }));
  const demand = marketTrends(d.marketJobs);
  const heatSkills = [...new Set([...HEAT_SKILLS, ...demand.map((trend) => trend.skill)])];
  const risingSkills = new Set(demand.filter((trend) => trend.rising).map((trend) => trend.skill));
  const hm = await withTenant(u.tenant_id, (tx) => heatmapSql(tx, scope, heatSkills));
  const todo = [
    { n: Number(d.pending?.n ?? 0), label: "agent proposals", note: `${d.pending?.c ?? 0} affect candidacy`, href: "/officer/agents" },
    { n: Number(d.risk?.n ?? 0), label: "early-support flags", note: "need a human check", href: "/officer/students" },
    { n: Number(d.appeals?.n ?? 0), label: "open appeals", note: "eligibility decisions", href: "/officer/rules" },
  ].filter((t) => t.n > 0);

  return (
    <>
      <PageHeader eyebrow={`${u.tenant_name}${scope ? ` · ${scope} department` : ""} · Batch 2027`} title="Placement dashboard"
        actions={<><Link href="/officer/reports" className="btn">Reports & export</Link><Link href="/officer/agents" className="btn btn-primary">Review approvals</Link></>} />
      <Flash msg={msg} />
      {u.role === "officer" && <div className="mb-6 flex flex-wrap gap-2"><CompanyReplyIngest companies={d.companies} /><IngestLiveJD companies={d.companies} /></div>}

      <Card className="mb-8" eyebrow="Faculty and mentor review" title="Pending evidence attestations">
        {d.evidenceQueue.length ? (
          <ul className="divide-y divide-line">
            {d.evidenceQueue.map((e) => {
              const reference = String(e.details.artifactReference ?? e.url ?? "");
              const isUrl = /^https:\/\/\S+$/i.test(reference);
              return (
                <li key={e.id} className="py-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-semibold">{e.title}</p>
                      <p className="text-xs text-ink-2">{e.student_name} · {e.roll} · {e.branch} · {e.type} · {fmtDate(e.observed_at)}</p>
                      {typeof e.details.description === "string" && <p className="mt-2 max-w-3xl whitespace-pre-wrap text-sm">{e.details.description}</p>}
                      <p className="mt-1 text-xs text-ink-2">Skills: {e.skills.map((item) => skillName(item.skill)).join(", ")}</p>
                      {reference && (isUrl
                        ? <a href={reference} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sm text-accent underline">{reference}</a>
                        : <p className="mt-1 text-sm">Artifact reference: {reference}</p>)}
                    </div>
                    <form action={reviewSubmittedEvidence} className="w-full max-w-xl space-y-2 rounded-md bg-wash p-3">
                      <input type="hidden" name="evidence" value={e.id} />
                      <Field label="Optional attestation note"><textarea name="note" className="input" rows={2} maxLength={1000} placeholder="Verification details or revision guidance" /></Field>
                      <div className="flex flex-wrap gap-2">
                        <button className="btn btn-primary" name="decision" value="attest">Attest &amp; Verify</button>
                        <button className="btn" name="decision" value="request_revision">Request Revision</button>
                      </div>
                    </form>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : <p className="text-sm text-ink-2">No student evidence is waiting for review.</p>}
      </Card>

      {todo.length > 0 && (
        <nav aria-label="Waiting on you" className="mb-8 flex flex-wrap gap-x-8 gap-y-2 rounded-lg bg-ink px-5 py-3 text-white">
          <span className="text-sm font-semibold">Waiting on you</span>
          {todo.map((t) => (
            <Link key={t.href} href={t.href} className="text-sm text-white/80 underline decoration-white/30 underline-offset-4 hover:text-white hover:decoration-white">
              <strong className="text-white tabular-nums">{t.n}</strong> {t.label} <span className="text-white/60">· {t.note}</span>
            </Link>
          ))}
        </nav>
      )}

      <div className="grid grid-cols-2 gap-y-6 sm:grid-cols-3 xl:grid-cols-6">
        <Stat label="Placement rate" value={d.m.placementRate} unit="%" note={`${d.m.placed} of ${d.m.students} placed`} tone={d.m.placementRate >= 60 ? "good" : "warn"} />
        <Stat label="Verified skill coverage" value={d.m.verifiedCoverage} unit="%" note="Core role skills verified" />
        <Stat label="Skill-gap closure" value={d.m.gapClosure} unit="%" note="Path gaps now verified" />
        <Stat label="Shortlist to offer" value={d.m.shortlistToOffer} unit="%" note={`${d.m.offers} offers so far`} />
        <Stat label="Time to shortlist" value={d.m.timeToShortlist} unit=" days" note="Application → shortlist" />
        <Stat label="Recruiter engagement" value={d.m.recruiterEngagement} unit="/100" note="Activity and reply rate" />
      </div>

      <Card className="mt-12" title="Skill gaps by branch" eyebrow="Share of students who need the skill for their target role but aren't verified in it">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] table-fixed border-separate border-spacing-[3px] text-sm">
            <thead>
              <tr>
                <th className="w-20" />
                {heatSkills.map((k) => <th key={k} className="px-1 pb-1.5 text-left align-bottom text-xs font-semibold text-ink-2">{SHORT[k] ?? skillName(k)}{risingSkills.has(k) && <span className="ml-1 text-observed" title="Rising industry demand">↑</span>}</th>)}
              </tr>
            </thead>
            <tbody>
              {hm.branches.map((b) => (
                <tr key={b}>
                  <th className={`pr-3 text-left text-sm ${b === "All" ? "font-bold" : "font-medium text-ink-2"}`}>{b === "All" ? "Batch" : b}</th>
                  {heatSkills.map((k) => {
                    const c = hm.cells[b][k];
                    const [, bg, fg] = heat(c.weak);
                    const trend = demand.find((item) => item.skill === k);
                    return (
                      <td key={k} className={`h-10 min-w-14 rounded-[4px] text-center text-[13px] font-semibold tabular-nums ${b === "All" ? "ring-1 ring-ink/20 ring-inset" : ""} ${risingSkills.has(k) && c.weak >= 0 ? "outline outline-2 outline-observed" : ""}`}
                        style={c.weak < 0 ? undefined : { background: bg, color: fg }} title={`${c.n ? `${c.weak}% of ${c.n} students not verified` : "No students need this skill"}${trend ? ` · market demand ${trend.priorPct}% → ${trend.recentPct}%${trend.rising ? " rising" : ""}` : ""}`}>
                        {c.weak < 0 ? <span className="text-claimed">–</span> : c.weak}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex items-center gap-3 text-xs text-ink-2" aria-label="Legend">
          <span>% not verified</span>
          {HEAT_BINS.map(([max, bg], i) => (
            <span key={max} className="inline-flex items-center gap-1"><span className="h-3 w-5 rounded-[3px]" style={{ background: bg }} />{i === 0 ? "0–19" : i === HEAT_BINS.length - 1 ? "80+" : `${HEAT_BINS[i - 1][0]}–${max - 1}`}</span>
          ))}
        </div>
      </Card>

      <div className="mt-12 grid gap-x-12 gap-y-10 lg:grid-cols-2">
        <Card title="Training impact" eyebrow="Weak share before and after each intervention">
          <table className="tbl">
            <thead><tr><th>Intervention</th><th>Cohort</th><th className="text-right">Before</th><th className="text-right">After</th></tr></thead>
            <tbody>
              {d.interventions.map((i) => (
                <tr key={i.title}>
                  <td><span className="font-medium">{i.title}</span><span className="block text-xs text-ink-2">{fmtDate(i.held_on)}</span></td>
                  <td className="text-ink-2">{i.cohort}</td>
                  <td className="text-right font-mono">{i.before_pct}%</td>
                  <td className="text-right font-mono">{i.after_pct == null ? <Pill>planned</Pill> : <span className="font-semibold text-verified">{i.after_pct}% <span className="font-normal">(−{i.before_pct - i.after_pct})</span></span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <Card title="Recent agent activity" actions={<Link href="/officer/agents" className="text-sm font-medium underline decoration-line underline-offset-4 hover:decoration-ink">All activity</Link>}>
          <ul className="divide-y divide-line">
            {d.activity.map((a) => (
              <li key={a.id} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                <span>{a.summary}<span className="block text-xs text-ink-2">{a.agent} · {fmtDateTime(a.created_at)}</span></span>
                <Pill tone={a.status === "proposed" ? "warn" : a.status === "rejected" ? "bad" : a.status === "approved" ? "good" : "neutral"}>{a.status === "proposed" ? "needs you" : a.status.replace("_", " ")}</Pill>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
