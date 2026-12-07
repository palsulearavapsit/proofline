import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { addEvidence, claimSkill, linkGithub, linkLeetcode } from "@/app/actions/student";
import { consentOf, getEvidence, getSkills, getStudent, isMinor } from "@/lib/services/profile";
import { SKILLS, skillName } from "@/lib/taxonomy";
import { Card, Field, Flash, Ladder, PageHeader, Pill, Why, fmtDate } from "@/components/ui";
import { RepoDefenseChallenge } from "@/components/RepoDefenseChallenge";

const TYPE_LABEL: Record<string, string> = { repo: "Repository", leetcode: "Coding record", assessment: "Assessment", mentor_attestation: "Mentor sign-off", certificate: "Certificate", project: "Project", lab: "Lab work", competition: "Competition" };

export default async function Profile({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("student");
  const sid = u.student_id!;
  const d = await withTenant(u.tenant_id, async (tx) => ({
    s: (await getStudent(tx, sid))!, skills: await getSkills(tx, sid), evidence: await getEvidence(tx, sid),
    gh: await consentOf(tx, sid, "github_ingest"), lc: await consentOf(tx, sid, "leetcode_ingest"),
  }));
  const evById = new Map(d.evidence.map((e) => [e.id, e]));
  const minorBlocked = isMinor(d.s.dob) && !d.s.parental_consent;

  return (
    <>
      <PageHeader eyebrow="Skill profile" title="Your verified skill profile"
        actions={<Link href="/student/resume" className="btn btn-primary">Generate resume</Link>}>
        Built from your evidence, not a PDF. Proof older than a year needs refreshing.
      </PageHeader>
      <Flash msg={msg} />
      <div className="grid gap-x-12 gap-y-10 xl:grid-cols-[1.6fr_1fr]">
        <Card eyebrow={`${d.skills.length} skills · ${d.evidence.length} evidence items`} title="Skills and their proof">
          <ul className="divide-y divide-line">
            {d.skills.map((k) => (
              <li key={k.skill} className="grid grid-cols-[1fr_auto] gap-x-6 py-3.5">
                <div className="min-w-0">
                  <p className="font-semibold">{skillName(k.skill)}</p>
                  <p className="mt-0.5 text-xs text-ink-2">
                    {k.confidence}% confidence
                    {k.expires_at && <> · {k.state === "expired" ? "expired" : "re-verify by"} {fmtDate(k.expires_at)}</>}
                  </p>
                  {k.evidence_ids.length > 0 && (
                    <p className="mt-1 text-[13px] text-ink">
                      {k.evidence_ids.map((id) => evById.get(id)).filter(Boolean).map((e, i) => (
                        <span key={e!.id} title={e!.source}>
                          {i > 0 && <span className="text-claimed"> · </span>}
                          <span className="text-ink-2">{TYPE_LABEL[e!.type]}</span> {e!.url ? <a className="underline decoration-line underline-offset-2 hover:decoration-ink" href={e!.url} target="_blank" rel="noreferrer">{e!.title}</a> : e!.title}
                          {e!.type === "repo" && e!.source === "GitHub" && (() => {
                            const signal = e!.details.coherence as {
                              commitCount?: number; cadence?: string; authorVerified?: boolean; coherent?: boolean;
                              singleCommitDump?: boolean; zeroHistoryFork?: boolean; historyTruncated?: boolean;
                            } | undefined;
                            const flagged = k.state !== "verified" &&
                              (signal?.coherent === false || signal?.singleCommitDump === true || signal?.zeroHistoryFork === true);
                            const canDefend = k.state === "evidence_linked" || flagged;
                            return (
                              <span className="ml-1.5 inline-flex flex-wrap items-center gap-1">
                                {signal?.cadence === "incremental" && <Pill tone="good">{signal.historyTruncated ? `${signal.commitCount ?? 0}+` : signal.commitCount ?? 0} Incremental Commits</Pill>}
                                {signal?.authorVerified && <Pill tone="good">Author Verified</Pill>}
                                {flagged && <Pill tone="warn">Defense Challenge Required</Pill>}
                                {canDefend && <span className="block"><RepoDefenseChallenge skill={k.skill} evidenceId={e!.id} /></span>}
                              </span>
                            );
                          })()}
                        </span>
                      ))}
                    </p>
                  )}
                  <Why items={k.reasons} title="Why this state?" />
                </div>
                <Ladder state={k.state} />
              </li>
            ))}
          </ul>
        </Card>

        <div className="space-y-10">
          <Card surface title="Connect your accounts" eyebrow="Read-only, revocable">
            {minorBlocked && <p className="mb-3 rounded-md bg-accent-soft px-3 py-2 text-xs text-ink">You&rsquo;re under 18. A parent or guardian must give verified consent (recorded by the T&amp;P office) before we read any account.</p>}
            <label className="field-label " htmlFor="gh">GitHub username</label>
            <form action={linkGithub} className="flex gap-2">
              <input id="gh" name="username" className="input" defaultValue={d.s.github ?? ""} required />
              <button className="btn btn-primary shrink-0" disabled={!d.gh || minorBlocked}>{d.s.github ? "Re-sync" : "Link GitHub"}</button>
            </form>
            <label className="field-label mt-3" htmlFor="lc">LeetCode username</label>
            <form action={linkLeetcode} className="flex gap-2">
              <input id="lc" name="username" className="input" defaultValue={d.s.leetcode ?? ""} required />
              <button className="btn shrink-0" disabled={!d.lc || minorBlocked}>Sync LeetCode</button>
            </form>
            <p className="mt-2 text-xs text-ink-2">
              GitHub sync reads public repos, languages, commit author matches, cadence and changed-file summaries; it may keep a short code excerpt for a live challenge. We have no write access. {!d.gh || !d.lc ? <Link className="text-accent underline" href="/student/privacy">Turn sources on in Privacy &amp; consent.</Link> : "Withdraw anytime in Privacy & consent; the data is deleted."}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Pill tone={d.gh ? "good" : "neutral"}>GitHub {d.gh ? "allowed" : "off"}</Pill>
              <Pill tone={d.lc ? "good" : "neutral"}>LeetCode {d.lc ? "allowed" : "off"}</Pill>
            </div>
          </Card>

          <Card surface title="Add other evidence" eyebrow="Labs, certificates, contests">
            <form action={addEvidence} className="space-y-3">
              <Field label="Type"><select name="type" className="input" defaultValue="certificate">
                <option value="certificate">Certificate</option><option value="lab">Lab work</option><option value="competition">Competition / hackathon</option><option value="project">Project (no repo)</option>
              </select></Field>
              <Field label="Title"><input name="title" className="input" placeholder="e.g. IoT lab final project" required /></Field>
              <Field label="Skill it shows"><select name="skill" className="input">{SKILLS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <div className="grid grid-cols-[1fr_10rem] gap-2">
                <Field label="Link (optional)"><input name="url" className="input" placeholder="https://" /></Field>
                <Field label="Date"><input name="date" type="date" className="input" /></Field>
              </div>
              <button className="btn w-full">Add evidence</button>
            </form>
          </Card>

          <Card surface title="List a skill">
            <form action={claimSkill} className="flex gap-2">
              <select name="skill" className="input" aria-label="Skill to claim">{SKILLS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              <button className="btn shrink-0">Claim</button>
            </form>
            <p className="mt-2 text-xs text-ink-2">A claimed skill stays &ldquo;Claimed&rdquo; until evidence backs it.</p>
          </Card>
        </div>
      </div>
    </>
  );
}
