import { requireRole } from "@/lib/auth";
import { audit } from "@/lib/audit";
import { one, rows, withTenant } from "@/lib/db";
import { SKILLS, skillName } from "@/lib/taxonomy";
import { Card, Empty, Ladder, PageHeader, Pill } from "@/components/ui";

interface Hit { id: string; name: string; branch: string; cgpa: string; skills: { skill: string; state: string; ev: { title: string; type: string; details: Record<string, unknown> }[] }[] }

const describe = (e: { title: string; type: string; details: Record<string, unknown> }) =>
  e.type === "repo" ? `repo "${e.title}" (${e.details.commits ?? "?"} commits / ${e.details.activeDays ?? "?"} days)`
  : e.type === "assessment" ? `${e.title}: ${e.details.scorePct}%`
  : e.type === "mentor_attestation" ? `mentor sign-off (${e.title})` : e.title;

export default async function Search({ searchParams }: { searchParams: Promise<{ skills?: string | string[]; branch?: string }> }) {
  const sp = await searchParams;
  const want = [...new Set([sp.skills ?? []].flat().filter((s) => SKILLS.some((k) => k.id === s)))].slice(0, 6);
  const u = await requireRole("recruiter");
  const tid = u.tenant_id;
  const d = await withTenant(tid, async (tx) => {
    const access = await one<{ status: string }>(tx, "select status from recruiter_access where user_id=$1", [u.id]);
    if (access?.status !== "approved") return { access: access?.status ?? "none", hits: [] as Hit[] };
    if (!want.length) return { access: "approved", hits: [] as Hit[] };
    // Only consenting students; only verified skills; gender/category never selected.
    const hits = await rows<Hit>(tx,
      `with qualified_students as (
         select k.student_id
         from student_skills k
         where k.state = 'verified' and k.skill = any($1::text[])
         group by k.student_id
         having count(distinct k.skill) = cardinality($1::text[])
       )
       select s.id, s.name, s.branch, s.cgpa,
         (select json_agg(json_build_object('skill', k.skill, 'state', k.state, 'ev',
            (select json_agg(json_build_object('title', e.title, 'type', e.type, 'details', e.details)) from evidence e where e.id in (select jsonb_array_elements_text(k.evidence_ids)::int))))
          from student_skills k where k.student_id = s.id and k.state = 'verified') skills
       from students s
       join qualified_students q on q.student_id = s.id
       where s.batch = 2027 and exists (select 1 from consents c where c.student_id = s.id and c.purpose = 'recruiter_visibility' and c.granted)
         ${sp.branch ? "and s.branch = $2" : ""}
       order by s.name limit 60`, sp.branch ? [want, sp.branch] : [want]);
    await audit(tx, tid, `recruiter:${u.id}`, "recruiter.search", "students", null, { skills: want, results: hits.length });
    return { access: "approved", hits };
  });

  if (d.access !== "approved") {
    return (
      <>
        <PageHeader eyebrow="Recruiter access" title="Waiting for the T&P office">Candidate search opens once the placement officer approves your access. This keeps student data shared only with verified recruiters.</PageHeader>
        <Pill tone="warn">Access {d.access}</Pill>
      </>
    );
  }

  return (
    <>
      <PageHeader eyebrow={`${u.title} · ${u.tenant_name}`} title="Find candidates by verified skill">
        Only students who opted in, and only skills backed by evidence. Listed alphabetically, never by a hidden score.
      </PageHeader>
      <Card>
        <form className="space-y-3">
          <fieldset className="flex flex-wrap gap-1.5">
            <legend className="eyebrow mb-1.5">Must be verified in (all of)</legend>
            {SKILLS.map((s) => (
              <label key={s.id} className="cursor-pointer rounded-full border border-line px-2.5 py-1 text-xs has-[:checked]:border-verified has-[:checked]:bg-emerald-50 has-[:checked]:text-verified">
                <input type="checkbox" name="skills" value={s.id} defaultChecked={want.includes(s.id)} className="sr-only" />{s.name}
              </label>
            ))}
          </fieldset>
          <div className="flex gap-2">
            <select name="branch" defaultValue={sp.branch ?? ""} className="input w-48" aria-label="Branch"><option value="">Any branch</option>{["CSE", "IT", "ENTC", "MECH"].map((b) => <option key={b}>{b}</option>)}</select>
            <button className="btn btn-primary">Search</button>
          </div>
        </form>
      </Card>

      <div className="mt-8">
        {!want.length ? <Empty>Pick one or more skills to search.</Empty> : d.hits.length === 0 ? <Empty>No visible students are verified in all of: {want.map(skillName).join(", ")}. Try fewer skills.</Empty> : (
          <>
            <p className="text-sm text-ink-2">{d.hits.length} candidate(s) verified in {want.map(skillName).join(" + ")}</p>
            {d.hits.map((h) => {
              const skills = h.skills ?? [];
              const matchedSkills = skills.filter((k) => want.includes(k.skill));
              const otherSkills = skills.filter((k) => !want.includes(k.skill));
              return (
                <Card key={h.id} className="border-t border-line py-5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div><p className="font-display text-lg font-bold">{h.name}</p><p className="text-xs text-ink-2">{h.branch} · CGPA {h.cgpa} · {skills.length} verified skills</p></div>
                  </div>
                  <div className="mt-3 rounded-md border border-verified/30 bg-emerald-50 px-3 py-2">
                    <p className="text-xs font-semibold uppercase tracking-wide text-verified">Matched verified skills</p>
                    <ul className="mt-1 space-y-1 text-sm">
                      {matchedSkills.map((k) => (
                        <li key={k.skill} className="flex flex-wrap items-center gap-2">
                          <Ladder state="verified" compact /><span className="font-semibold text-verified">{skillName(k.skill)}</span>
                          <span className="text-ink-2">Matched because: {(k.ev ?? []).map(describe).join("; ")}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {otherSkills.length > 0 && (
                    <div className="mt-3">
                      <p className="text-xs font-semibold text-ink-2">Other verified skills:</p>
                      <div className="mt-1 flex flex-wrap gap-1">{otherSkills.map((k) => <Pill key={k.skill}>{skillName(k.skill)}</Pill>)}</div>
                    </div>
                  )}
                </Card>
              );
            })}
          </>
        )}
      </div>
    </>
  );
}
