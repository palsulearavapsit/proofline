import { requireRole } from "@/lib/auth";
import { rows, withTenant } from "@/lib/db";
import { companyFit, marketTrends, roleGap } from "@/lib/engine/gap";
import { setTargetRole } from "@/app/actions/student";
import { getStudent, skillStates } from "@/lib/services/profile";
import { ROLES, skillName } from "@/lib/taxonomy";
import { Card, Flash, Meter, PageHeader, Pill } from "@/components/ui";
import { IngestLiveJD } from "@/components/IngestLiveJD";

export default async function Targets({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("student");
  const sid = u.student_id!;
  const d = await withTenant(u.tenant_id, async (tx) => ({
    s: (await getStudent(tx, sid))!,
    states: await skillStates(tx, sid),
    companies: await rows<{ id: string; name: string; sector: string; past_ctc: string; skills: string[] | null; roles: string[] | null }>(tx,
      `select c.id, c.name, c.sector, c.past_ctc,
         (select jsonb_agg(distinct x) from job_descriptions j, jsonb_array_elements_text(j.skills) x where j.company_id = c.id) skills,
         (select jsonb_agg(distinct d.role) from drives d where d.company_id = c.id) roles
       from companies c`),
    jobs: await rows<{ skills: string[]; posted_at: string }>(tx, "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions"),
  }));
  const fits = d.companies.filter((c) => c.skills?.length).map((c) => ({ ...c, ...companyFit(c.skills!, d.states) })).sort((a, b) => b.fit - a.fit);
  const trends = marketTrends(d.jobs).filter((t) => t.rising);

  return (
    <>
      <PageHeader eyebrow="Targets & skill gap" title="Best-fit companies for you" actions={<IngestLiveJD companies={d.companies} />}>
        Fit counts only your verified skills against each company&rsquo;s job descriptions.
      </PageHeader>
      <Flash msg={msg} />
      <div className="grid gap-x-12 gap-y-10 xl:grid-cols-[1.5fr_1fr]">
        <Card eyebrow={`${fits.length} companies hiring from your college`} title="Company fit">
          <table className="tbl">
            <thead><tr><th>Company</th><th className="w-44">Fit</th><th>You have</th><th>Gap</th></tr></thead>
            <tbody>
              {fits.map((c) => (
                <tr key={c.id}>
                  <td><span className="font-medium">{c.name}</span><span className="block text-xs text-ink-2">{c.sector} · ~₹{c.past_ctc} LPA</span></td>
                  <td><Meter value={c.fit} /></td>
                  <td className="text-xs">{c.have.map(skillName).join(", ") || "—"}</td>
                  <td className="text-xs text-expired">{c.missing.map(skillName).join(", ") || "None"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
        <div className="space-y-10">
          <Card eyebrow="Role readiness" title="Across all roles">
            <ul className="space-y-2.5">
              {ROLES.map((r) => {
                const g = roleGap(r.id, d.states);
                return (
                  <li key={r.id}>
                    <div className="flex items-center justify-between text-sm">
                      <span>{r.name} {r.id === d.s.target_role && <Pill tone="accent">target</Pill>}</span>
                      <span className="font-mono text-xs text-ink-2">O*NET {r.onet} · NSQF {r.nsqf}</span>
                    </div>
                    <Meter value={g.readiness} />
                  </li>
                );
              })}
            </ul>
            <form action={setTargetRole} className="mt-4 flex gap-2">
              <select name="role" defaultValue={d.s.target_role} className="input" aria-label="Target role">{ROLES.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select>
              <button className="btn shrink-0">Set target</button>
            </form>
          </Card>
          <Card eyebrow="Live industry demand" title="Rising skills you don't have verified">
            <ul className="space-y-2 text-sm">
              {trends.filter((t) => d.states[t.skill] !== "verified").map((t) => (
                <li key={t.skill} className="flex justify-between"><span>{skillName(t.skill)}</span><span className="font-mono text-xs">{t.priorPct}% → <strong className="text-observed">{t.recentPct}%</strong> of new jobs</span></li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
    </>
  );
}
