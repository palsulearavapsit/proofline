import { requireRole } from "@/lib/auth";
import { rows, withTenant } from "@/lib/db";
import { marketTrends } from "@/lib/engine/gap";
import { runIndustryAgent } from "@/app/actions/officer";
import { cohort } from "@/lib/services/metrics";
import { skillName } from "@/lib/taxonomy";
import { Card, Flash, PageHeader, Pill, fmtDate } from "@/components/ui";
import { IngestLiveJD } from "@/components/IngestLiveJD";

export default async function Market({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("officer", "dept_head");
  const d = await withTenant(u.tenant_id, async (tx) => ({
    jobs: await rows<{ skills: string[]; posted_at: string }>(tx, "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions"),
    jds: await rows<{ id: number; title: string; skills: string[]; posted_at: string; company: string | null }>(tx, "select j.id, j.title, j.skills, j.posted_at, c.name company from job_descriptions j left join companies c on c.id=j.company_id order by j.id desc limit 8"),
    companies: await rows<{ id: string; name: string }>(tx, "select id, name from companies order by name"),
    c: await cohort(tx),
  }));
  const trends = marketTrends(d.jobs).slice(0, 18);
  const cov = (k: string) => Math.round((d.c.filter((s) => s.states[k] === "verified").length / Math.max(1, d.c.length)) * 100);

  return (
    <>
      <PageHeader eyebrow={`Industry skill-gap profiler · ${d.jobs.length} job postings`} title="Live demand vs what the batch can prove"
        actions={<><IngestLiveJD companies={d.companies} /><form action={runIndustryAgent}><button className="btn">Run industry gap agent</button></form></>}>
        Demand in the last 90 days against what the batch can prove. Gaps of 20+ points become training proposals.
      </PageHeader>
      <Flash msg={msg} />
      <div className="grid gap-x-12 gap-y-10 xl:grid-cols-[1.6fr_1fr]">
        <Card eyebrow="Last 90 days vs the 270 days before" title="Skill demand">
          <table className="tbl">
            <thead><tr><th>Skill</th><th>Demand in new jobs</th><th>Trend</th><th>Batch verified</th><th>Gap</th></tr></thead>
            <tbody>
              {trends.map((t) => {
                const c = cov(t.skill), gap = t.recentPct - c;
                return (
                  <tr key={t.skill}>
                    <td className="font-medium">{skillName(t.skill)}</td>
                    <td>
                      <span className="flex items-center gap-2">
                        <span className="relative h-2 w-28 overflow-hidden rounded-full bg-line"><span className="absolute inset-y-0 left-0 bg-ink" style={{ width: `${t.recentPct}%` }} /><span className="absolute inset-y-0 left-0 bg-verified/70" style={{ width: `${Math.min(c, t.recentPct)}%` }} /></span>
                        <span className="font-mono text-xs">{t.recentPct}%</span>
                      </span>
                    </td>
                    <td className="font-mono text-xs">{t.priorPct}% → {t.recentPct}% {t.rising && <Pill tone="warn">rising</Pill>}</td>
                    <td className="font-mono text-xs">{c}%</td>
                    <td>{gap >= 20 ? <Pill tone="bad">{gap} pts</Pill> : <span className="font-mono text-xs text-ink-2">{gap > 0 ? `${gap} pts` : "—"}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="mt-2 text-xs text-ink-2"><span className="inline-block h-2 w-3 bg-ink align-middle" /> demand · <span className="inline-block h-2 w-3 bg-verified/70 align-middle" /> share of batch verified</p>
        </Card>
        <div className="space-y-10">
          <Card eyebrow="Recent recruiter JDs" title="Parsed skills">
            <ul className="space-y-2 text-sm">{d.jds.map((j) => <li key={j.id}><span className="font-medium">{j.company ?? "Market"}: {j.title}</span> <span className="font-mono text-xs text-ink-2">{fmtDate(j.posted_at)}</span><p className="text-xs text-ink-2">{j.skills.map(skillName).join(", ")}</p></li>)}</ul>
          </Card>
        </div>
      </div>
    </>
  );
}
