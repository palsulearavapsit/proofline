import { requireRole } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { getEvidence, getSkills, getStudent } from "@/lib/services/profile";
import { ROLE_BY_ID, skillName } from "@/lib/taxonomy";
import { PrintButton } from "@/components/print-button";
import { fmtDate } from "@/components/ui";

// One-click resume generated from the live profile. Only verified skills appear as skills; nothing is self-typed.
export default async function Resume() {
  const u = await requireRole("student");
  const sid = u.student_id!;
  const { s, skills, ev } = await withTenant(u.tenant_id, async (tx) => ({ s: (await getStudent(tx, sid))!, skills: await getSkills(tx, sid), ev: await getEvidence(tx, sid) }));
  const verified = skills.filter((k) => k.state === "verified");
  const linked = skills.filter((k) => k.state === "evidence_linked");
  const repos = ev.filter((e) => e.type === "repo").slice(0, 5);
  const achievementTypes = ["leetcode", "certificate", "competition", "mentor_attestation"];
  const seenAchievements = new Set<string>();
  const achievements = ev.filter((e) => {
    if (!achievementTypes.includes(e.type)) return false;
    const key = `${e.type}:${e.title.trim().toLowerCase()}`;
    if (seenAchievements.has(key)) return false;
    seenAchievements.add(key);
    return true;
  });

  return (
    <div className="mx-auto max-w-3xl">
      <div className="no-print mb-4 flex items-center justify-between">
        <p className="text-sm text-ink-2">Generated {fmtDate(new Date())} from your verified profile.</p>
        <PrintButton label="Print / save as PDF" />
      </div>
      <article className="card p-10 font-sans text-[13.5px] leading-relaxed print:border-0 print:p-0">
        <header className="border-b-2 border-ink pb-3">
          <h1 className="font-display text-3xl font-bold">{s.name}</h1>
          <p className="text-ink-2">{s.email} · {s.branch}, Batch {s.batch} · {u.tenant_name}{s.github ? ` · github.com/${s.github}` : ""}</p>
          <p className="mt-1 text-ink-2">Target role: {ROLE_BY_ID[s.target_role]?.name}</p>
        </header>
        <section className="mt-4">
          <h2 className="eyebrow">Verified skills</h2>
          <p className="mt-1">{verified.map((k) => skillName(k.skill)).join(" · ") || "None verified yet"}</p>
          {linked.length > 0 && <p className="mt-1 text-ink-2">Also working on: {linked.map((k) => skillName(k.skill)).join(", ")}</p>}
          <p className="mt-1 font-mono text-xs text-ink-2">Each verified skill is backed by code, a test score or a mentor sign-off. Ask {u.tenant_name} for the evidence trail.</p>
        </section>
        <section className="mt-4">
          <h2 className="eyebrow">Projects</h2>
          <ul className="mt-1 space-y-1.5">
            {repos.map((r) => (
              <li key={r.id}><strong>{r.title}</strong>, {String(r.details.language ?? Object.keys((r.details.languages as object) ?? {})[0] ?? "")}. {String(r.details.commits ?? "?")} commits over {String(r.details.activeDays ?? "?")} active days. Skills: {r.skills.map((x) => skillName(x.skill)).join(", ")}</li>
            ))}
          </ul>
        </section>
        <section className="mt-4">
          <h2 className="eyebrow">Achievements &amp; certifications</h2>
          <ul className="mt-1 list-disc pl-5">{achievements.map((a) => <li key={a.id}>{a.title} <span className="text-ink-2">({fmtDate(a.observed_at)})</span></li>)}</ul>
        </section>
        <section className="mt-4">
          <h2 className="eyebrow">Education</h2>
          <p className="mt-1">B.E. {s.branch}, {u.tenant_name}, {s.batch}. CGPA {s.cgpa}/10.</p>
        </section>
      </article>
    </div>
  );
}
