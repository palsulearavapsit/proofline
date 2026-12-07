import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { one, rows, withTenant } from "@/lib/db";
import { roleGap } from "@/lib/engine/gap";
import type { PathItem } from "@/lib/engine/learning";
import type { MockReport } from "@/lib/engine/mock";
import { getEvidence, getSkills, getStudent, isMinor } from "@/lib/services/profile";
import { ROLE_BY_ID, SKILLS, skillName } from "@/lib/taxonomy";
import { Card, Field, Flash, Ladder, PageHeader, Pill, Stat, fmtDate } from "@/components/ui";
import { RepoDefenseChallenge } from "@/components/RepoDefenseChallenge";
import { submitNonRepoEvidence } from "@/app/actions/student";

export default async function StudentHome({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("student");
  const sid = u.student_id!;
  const d = await withTenant(u.tenant_id, async (tx) => {
    const s = (await getStudent(tx, sid))!;
    const skills = await getSkills(tx, sid);
    const evidence = await getEvidence(tx, sid);
    const mock = await one<{ id: number; role: string; report: MockReport; completed_at: string }>(tx, "select id, role, report, completed_at from mock_attempts where student_id=$1 and stage='done' order by completed_at desc limit 1", [sid]);
    const path = await one<{ items: PathItem[] }>(tx, "select items from learning_paths where student_id=$1 order by created_at desc limit 1", [sid]);
    const flag = await one<{ mentor: string | null }>(tx, "select mentor from risk_flags where student_id=$1 and status='confirmed' order by created_at desc limit 1", [sid]);
    const drives = await rows<{ id: number; title: string; company: string; starts: string }>(tx,
      "select d.id, d.title, c.name company, min(e.starts_at) starts from drives d join companies c on c.id=d.company_id join drive_events e on e.drive_id=d.id where d.status in ('scheduled','open') and d.batch=$1 group by d.id, c.name order by starts limit 3", [s.batch]);
    return { s, skills, evidence, mock, path, flag, drives };
  });
  const states = Object.fromEntries(d.skills.map((k) => [k.skill, k.state]));
  const gap = roleGap(d.s.target_role, states);
  const count = (st: string) => d.skills.filter((k) => k.state === st).length;
  const nextTasks = d.path?.items.filter((i) => i.status === "todo").slice(0, 3) ?? [];
  const role = ROLE_BY_ID[d.s.target_role];
  const submittedEvidence = d.evidence.filter((e) => e.source === "Submitted by student");
  const defenseItems = d.skills.flatMap((skill) => skill.evidence_ids
    .map((id) => d.evidence.find((e) => e.id === id))
    .flatMap((e) => {
      if (!e || e.type !== "repo" || e.source !== "GitHub") return [];
      const signal = e.details.coherence as { coherent?: boolean; commitCount?: number; cadence?: string; authorVerified?: boolean; singleCommitDump?: boolean; zeroHistoryFork?: boolean; historyTruncated?: boolean } | undefined;
      const flagged = skill.state !== "verified" &&
        (signal?.coherent === false || signal?.singleCommitDump === true || signal?.zeroHistoryFork === true);
      return [{ skill, evidence: e, signal, flagged }];
    })
    .filter(({ skill, flagged }) => skill.state === "evidence_linked" || flagged));

  return (
    <>
      <PageHeader eyebrow={`${d.s.branch} · Batch ${d.s.batch} · Roll ${d.s.roll}`} title={`Hi ${d.s.name.split(" ")[0]}, here's where you stand`}>
        Target role: <strong className="text-ink">{role?.name ?? "not set"}</strong>. Only verified skills count toward readiness.
        {isMinor(d.s.dob) && <span className="ml-2"><Pill tone="accent">Under 18: no behavioural tracking</Pill></span>}
      </PageHeader>
      <Flash msg={msg} />
      <div className="grid grid-cols-2 gap-y-6 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label={`Readiness · ${role?.name ?? "—"}`} value={gap.readiness} unit="%" tone={gap.readiness >= 70 ? "good" : gap.readiness >= 45 ? "warn" : "bad"} note="Weighted by required skills" />
        <Stat label="Verified skills" value={count("verified")} note={`${count("evidence_linked")} evidence-linked · ${count("claimed")} claimed`} />
        <Stat label="Expired" value={count("expired")} tone={count("expired") ? "bad" : undefined} note="Need fresh evidence" />
        <Stat label="Last mock drive" value={d.mock ? d.mock.report.totalPct : "—"} unit={d.mock ? "%" : undefined} note={d.mock ? fmtDate(d.mock.completed_at) : "Not taken yet"} />
      </div>

      {d.flag && (
        <p className="mt-4 rounded-lg border border-accent/30 bg-accent-soft px-4 py-3 text-sm text-ink">
          Your T&amp;P officer has assigned <strong>{d.flag.mentor}</strong> as your placement mentor. They&rsquo;ll help you work through your learning path before drive season.
        </p>
      )}

      {defenseItems.length > 0 && (
        <Card className="mt-8" eyebrow="Repository evidence" title="Verify a skill with a live repo defense">
          <ul className="divide-y divide-line">
            {defenseItems.map(({ skill, evidence, signal, flagged }) => (
              <li key={`${skill.skill}-${evidence.id}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div>
                  <p className="font-semibold">{skillName(skill.skill)} <span className="font-normal text-ink-2">· {evidence.title}</span></p>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {signal?.cadence === "incremental" && <Pill tone="good">{signal.historyTruncated ? `${signal.commitCount ?? 0}+` : signal.commitCount ?? 0} Incremental Commits</Pill>}
                    {signal?.authorVerified && <Pill tone="good">Author Verified</Pill>}
                    {flagged && <Pill tone="warn">Defense Challenge Required</Pill>}
                  </div>
                </div>
                <RepoDefenseChallenge skill={skill.skill} evidenceId={evidence.id} />
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mt-8" surface eyebrow="For lab work, projects, hackathons and certifications" title="Add non-repository evidence">
        <form action={submitNonRepoEvidence} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Evidence type"><select name="type" className="input" defaultValue="lab">
              <option value="lab">Lab work</option><option value="competition">Hackathon / competition</option>
              <option value="project">Project demo</option><option value="certificate">Certification</option>
            </select></Field>
            <Field label="Title"><input name="title" className="input" placeholder="e.g. Smart irrigation capstone" required minLength={3} maxLength={140} /></Field>
          </div>
          <Field label="Description"><textarea name="description" className="input" rows={3} required minLength={10} maxLength={3000} placeholder="What did you build or complete? What was your contribution?" /></Field>
          <Field label="Artifact URL or reference (optional)"><input name="artifactReference" className="input" maxLength={500} placeholder="https://… or a lab record / certificate reference" /></Field>
          <fieldset>
            <legend className="field-label">Skills shown (choose one or more)</legend>
            <div className="grid max-h-40 grid-cols-2 gap-1 overflow-y-auto rounded-md border border-line bg-white p-2 sm:grid-cols-3">
              {SKILLS.map((skill) => (
                <label key={skill.id} className="flex items-center gap-2 rounded px-2 py-1 text-xs hover:bg-wash">
                  <input type="checkbox" name="skills" value={skill.id} className="accent-[color:var(--color-accent)]" />
                  {skill.name}
                </label>
              ))}
            </div>
          </fieldset>
          <button className="btn btn-primary">Submit for attestation</button>
          <p className="text-xs text-ink-2">Your selected skills become Evidence-linked. A faculty member or placement officer must attest them before they become Verified.</p>
        </form>
        {submittedEvidence.length > 0 && (
          <div className="mt-5 border-t border-line pt-4">
            <h3 className="text-sm font-semibold">Your submissions</h3>
            <ul className="mt-2 space-y-2">
              {submittedEvidence.slice(0, 5).map((e) => {
                const status = String(e.details.reviewStatus ?? "pending");
                return (
                  <li key={e.id} className="rounded-md border border-line bg-white px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">{e.title}</span>
                      <Pill tone={status === "attested" ? "good" : status === "revision_requested" ? "warn" : "neutral"}>
                        {status === "attested" ? "Attested" : status === "revision_requested" ? "Revision requested" : "Pending review"}
                      </Pill>
                    </div>
                    <p className="mt-1 text-xs text-ink-2">{e.skills.map((item) => skillName(item.skill)).join(", ")}</p>
                    {status === "revision_requested" && typeof e.details.revisionNote === "string" && <p className="mt-1 text-xs text-observed">{e.details.revisionNote}</p>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </Card>

      <div className="mt-10 grid gap-x-12 gap-y-10 lg:grid-cols-[1.3fr_1fr]">
        <Card eyebrow="Role gap" title={`What ${role?.name ?? "your role"} needs`} actions={<Link className="btn" href="/student/targets">Compare companies</Link>}>
          <ul className="divide-y divide-line">
            {gap.items.map((i) => (
              <li key={i.skill} className="flex items-center justify-between gap-3 py-2">
                <span className="text-sm">{skillName(i.skill)} {i.weight >= 1 ? <span className="text-xs text-ink-2">core</span> : null}</span>
                <Ladder state={i.state} />
              </li>
            ))}
          </ul>
        </Card>
        <div className="space-y-10">
          <Card eyebrow="Learning path" title="Next up" actions={<Link className="btn" href="/student/path">Open path</Link>}>
            {nextTasks.length ? (
              <ul className="space-y-2">{nextTasks.map((t) => <li key={t.id} className="text-sm"><span className="font-medium">{t.title}</span><span className="block text-xs text-ink-2">{t.proof}</span></li>)}</ul>
            ) : <p className="text-sm text-ink-2">{d.path ? "All tasks done. Retake the mock drive to measure your progress." : "Take a mock drive to get a personal learning path."}</p>}
            {d.mock && <div className="mt-3 border-t border-line pt-3 text-sm"><span className="eyebrow">Last report</span><p className="mt-1 font-medium">{d.mock.report.summary}</p></div>}
          </Card>
          <Card eyebrow="Upcoming" title="Drives for your batch" actions={<Link className="btn" href="/student/drives">Check eligibility</Link>}>
            <ul className="space-y-2">{d.drives.map((x) => <li key={x.id} className="flex justify-between text-sm"><span>{x.company} · {x.title}</span><span className="font-mono text-xs text-ink-2">{fmtDate(x.starts)}</span></li>)}</ul>
          </Card>
        </div>
      </div>
    </>
  );
}
