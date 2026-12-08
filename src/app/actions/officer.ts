"use server";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { audit } from "@/lib/audit";
import { actorOf, requireRole } from "@/lib/auth";
import { one, rows, withTenant, type Tx } from "@/lib/db";
import { evaluate, parseRules, type Rule } from "@/lib/engine/eligibility";
import { evidenceReviewTransition, type EvidenceReviewDecision } from "@/lib/engine/evidence-review";
import { gapSentence, marketTrends, roleGap } from "@/lib/engine/gap";
import type { PathItem } from "@/lib/engine/learning";
import { INTERVIEW_TEMPLATES } from "@/lib/engine/mock";
import { AT_RISK_BELOW, predict } from "@/lib/engine/predict";
import { findClashes, pickSlot, type Slot } from "@/lib/engine/schedule";
import { draftInterviewQuestions, parseRecruiterReply } from "@/lib/llm";
import { snapshotFor } from "@/lib/services/drives";
import { cohort } from "@/lib/services/metrics";
import { isMinor, invalidateProfileCache, recompute } from "@/lib/services/profile";
import { persistLiveJD } from "@/lib/services/market";
import { ROLE_BY_ID, SKILL_BY_ID, extractSkills, skillName } from "@/lib/taxonomy";

async function officer() {
  const u = await requireRole("officer", "dept_head");
  return { u, tid: u.tenant_id, actor: actorOf(u) };
}
/** Decisions that change a student's candidacy are reserved for the T&P officer, not department heads. */
async function tpo() {
  const u = await requireRole("officer");
  return { u, tid: u.tenant_id, actor: actorOf(u) };
}
const back = (path: string, msg: string): never => redirect(`${path}?msg=${encodeURIComponent(msg)}`);
const num = (v: FormDataEntryValue | null) => Number(v ?? NaN);
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const safeBackPath = (value: string | null, fallback: string) =>
  value && /^\/(?!\/)/.test(value) && !/[\\\r\n]/.test(value) ? value : fallback;

async function logAgent(tx: Tx, tid: string, agent: string, kind: string, summary: string, opts: { payload?: unknown; explanation?: string[]; candidacy?: boolean; status?: string } = {}) {
  const r = await one<{ id: number }>(tx,
    "insert into agent_actions (tenant_id, agent, kind, summary, payload, explanation, affects_candidacy, status) values ($1,$2,$3,$4,$5,$6,$7,$8) returning id",
    [tid, agent, kind, summary, JSON.stringify(opts.payload ?? {}), JSON.stringify(opts.explanation ?? []), opts.candidacy ?? false, opts.status ?? "proposed"]);
  await audit(tx, tid, agent, `agent.${kind}`, "agent_action", r!.id, { summary, status: opts.status ?? "proposed" });
  return r!.id;
}

// ---------------- Agents ----------------
export async function runIndustryAgent() {
  const { tid } = await officer();
  const n = await withTenant(tid, async (tx) => {
    const jobs = await rows<{ skills: string[]; posted_at: string }>(tx, "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions");
    const c = await cohort(tx);
    let created = 0;
    const coverage = (k: string) => Math.round((c.filter((s) => s.states[k] === "verified").length / Math.max(1, c.length)) * 100);
    // Rising skills, or very common ones, where demand outruns verified supply by 20+ points; top 4 by gap.
    const gaps = marketTrends(jobs).filter((x) => x.rising || x.recentPct >= 45)
      .map((t) => ({ t, cov: coverage(t.skill) })).filter((g) => g.t.recentPct - g.cov >= 20)
      .sort((a, b) => b.t.recentPct - b.cov - (a.t.recentPct - a.cov)).slice(0, 4);
    for (const { t, cov } of gaps) {
      const exists = await one(tx, "select 1 from agent_actions where kind='training.recommend' and status='proposed' and payload->>'skill'=$1", [t.skill]);
      if (exists) continue;
      await logAgent(tx, tid, "industry-gap-agent", "training.recommend", `Add ${skillName(t.skill)} training: ${t.recentPct}% of new jobs ask for it, ${cov}% of the batch is verified`, {
        payload: { skill: t.skill, demand: t.recentPct, prior: t.priorPct, coverage: cov },
        explanation: [gapSentence(t, cov), `Based on ${jobs.length} job postings (industry feed + recruiter JDs); window = last 90 days vs the 270 days before.`],
      });
      created++;
    }
    return created;
  });
  back("/officer/market", n ? `Industry gap agent raised ${n} training recommendation(s) for your approval.` : "No new gaps above the 20-point threshold.");
}

export async function runPredictiveAgent() {
  const { tid } = await officer();
  const summary = await withTenant(tid, async (tx) => {
    const c = await cohort(tx);
    const mocks = new Map((await rows<{ student_id: string; pct: number }>(tx, "select distinct on (student_id) student_id, (report->>'totalPct')::int pct from mock_attempts where stage='done' order by student_id, completed_at desc")).map((m) => [m.student_id, m.pct]));
    const paths = new Map((await rows<{ student_id: string; items: PathItem[] }>(tx, "select distinct on (student_id) student_id, items from learning_paths order by student_id, created_at desc")).map((p) => [p.student_id, Math.round((p.items.filter((i) => i.status !== "todo").length / p.items.length) * 100)]));
    await tx.query("delete from risk_flags where status='proposed'");
    let sum = 0, flagged = 0;
    for (const s of c) {
      const minor = isMinor(s.dob);
      const pr = predict({ readiness: roleGap(s.target_role, s.states).readiness, mockPct: mocks.get(s.id) ?? null, progressPct: paths.get(s.id) ?? null, cgpa: Number(s.cgpa), backlogs: s.backlogs, isMinor: minor });
      sum += pr.probability;
      if (pr.probability < AT_RISK_BELOW && !minor) {
        flagged++;
        await tx.query("insert into risk_flags (tenant_id, student_id, probability, factors) values ($1,$2,$3,$4)", [tid, s.id, pr.probability, JSON.stringify(pr.factors)]);
      }
    }
    const rate = Math.round((sum / Math.max(1, c.length)) * 100);
    await logAgent(tx, tid, "predictive-agent", "risk.forecast", `Batch placement likely ${rate}%. ${flagged} students proposed for early support`, {
      payload: { forecast: rate, flagged }, candidacy: true,
      explanation: ["Transparent logistic model: verified-skill readiness, latest mock score, academics, learning progress (not used for under-18s).", `Students below ${AT_RISK_BELOW * 100}% likelihood are proposed, never labelled, until an officer reviews each one.`],
    });
    return `Forecast: ${rate}% of the batch placed. ${flagged} students proposed for review. Nothing is visible to students until you confirm.`;
  });
  back("/officer/students", summary);
}

export async function reviewRisk(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("flag"));
  if (!validId(id)) back("/officer/students", "!Choose a valid risk flag.");
  const decision = String(form.get("decision"));
  const mentor = String(form.get("mentor") ?? "").trim().slice(0, 80);
  await withTenant(tid, async (tx) => {
    await tx.query("update risk_flags set status=$2, mentor=$3, reviewed_by=$4 where id=$1", [id, decision === "confirm" ? "confirmed" : "dismissed", mentor || null, actor]);
    await audit(tx, tid, actor, `risk.${decision}`, "risk_flag", id, { mentor });
  });
  back("/officer/students", decision === "confirm" ? `Confirmed and assigned ${mentor || "a mentor"}.` : "Dismissed. The student won't see any label.");
}

export async function decideAction(form: FormData) {
  const { tid, actor, u } = await officer();
  const id = num(form.get("action"));
  if (!validId(id)) back("/officer/agents", "!Choose a valid proposal.");
  const approve = form.get("decision") === "approve";
  const note = String(form.get("note") ?? "").slice(0, 300);
  const msg = await withTenant(tid, async (tx) => {
    const a = await one<{ kind: string; payload: Record<string, unknown>; status: string; affects_candidacy: boolean }>(tx, "select * from agent_actions where id=$1", [id]);
    if (!a || a.status !== "proposed") return "!This proposal was already handled";
    if (a.affects_candidacy && u.role !== "officer") return "!Only the T&P officer can decide actions that affect candidacy";
    if (approve) {
      const p = a.payload;
      if (a.kind === "training.recommend") {
        const c = await cohort(tx);
        const weak = Math.round((c.filter((s) => s.states[String(p.skill)] !== "verified").length / Math.max(1, c.length)) * 100);
        await tx.query("insert into interventions (tenant_id, skill, title, held_on, cohort, before_pct) values ($1,$2,$3,current_date + 14,'All 2027',$4)", [tid, p.skill, `${skillName(String(p.skill))} workshop`, weak]);
      } else if (a.kind === "drive.allocate") {
        const role = ROLE_BY_ID[String(p.role)];
        const company = await one<{ id: string }>(tx, "select id from companies where id=$1", [p.company_id]);
        const startsAt = new Date(String(p.starts_at)), endsAt = new Date(String(p.ends_at));
        if (!role || !company || !(Number(p.ctc) > 0) || !String(p.title ?? "").trim() ||
          Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
          return "!Drive proposal is incomplete; rerun the reply parser.";
        }
        const clash = await clashesWith(tx, [{ starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString(), venue: String(p.venue) }]);
        if (clash) return `!Can't confirm: the slot now clashes with ${clash}. Re-run the allocation agent.`;
        const rs = await one<{ id: number }>(tx, "select id from rule_sets where name='Standard tech drive' order by version desc limit 1");
        if (!rs) return "!No Standard tech drive rule set exists. Create a rule set before approving.";
        const rounds = Array.isArray(p.round_structure) ? p.round_structure.filter((round): round is string => typeof round === "string") : [];
        const capacity = Number(p.capacity);
        if (!Number.isInteger(capacity) || capacity < 1 || capacity > 5000) return "!Drive proposal has invalid student capacity.";
        const d = await one<{ id: number }>(tx, "insert into drives (tenant_id, company_id, title, role, ctc, status, rule_set_id, jd_skills, batch, student_capacity, round_structure) values ($1,$2,$3,$4,$5,'scheduled',$6,$7,2027,$8,$9) returning id",
          [tid, p.company_id, p.title, p.role, p.ctc, rs.id, JSON.stringify(role.requires.filter((r) => r.weight >= 0.7).map((r) => r.skill)), capacity, JSON.stringify(rounds)]);
        await tx.query("insert into drive_events (tenant_id, drive_id, kind, starts_at, ends_at, venue) values ($1,$2,$3,$4,$5,$6)",
          [tid, d!.id, rounds.length ? rounds.join(" + ").slice(0, 100) : "Pre-placement talk + test", p.starts_at, p.ends_at, p.venue]);
        await tx.query("update mail_outbox set status='allocated' where id=$1", [p.outbox_id]);
        await audit(tx, tid, actor, "drive.created", "drive", d!.id, { title: p.title, companyId: p.company_id, role: p.role, capacity, rounds, slot: { starts_at: p.starts_at, ends_at: p.ends_at, venue: p.venue } });
      } else if (a.kind === "evidence.review") {
        await attestSkill(tx, tid, String(p.studentId), String(p.skill), `Mentor reviewed project ${String(p.url)}`, actor, String(p.url));
        const path = await one<{ items: PathItem[] }>(tx, "select items from learning_paths where id=$1", [p.pathId]);
        if (path) await tx.query("update learning_paths set items=$2 where id=$1", [p.pathId, JSON.stringify(path.items.map((i) => (i.id === p.itemId ? { ...i, status: "done" } : i)))]);
      } else if (a.kind === "eligibility.evaluate") {
        await tx.query("update eligibility_decisions set status='approved', reviewed_by=$2 where drive_id=$1 and status='pending_review'", [p.driveId, actor]);
      } else if (a.kind === "risk.forecast") {
        // Approving the forecast only acknowledges it; each flag is still reviewed individually.
      }
    }
    await tx.query("update agent_actions set status=$2, reviewed_by=$3, review_note=$4, reviewed_at=now() where id=$1", [id, approve ? "approved" : "rejected", actor, note || null]);
    await audit(tx, tid, actor, approve ? "agent_action.approved" : "agent_action.rejected", "agent_action", id, { kind: a.kind, note });
    return approve ? "Approved and applied." : "Rejected. Nothing was changed.";
  });
  back(safeBackPath(form.get("back")?.toString() ?? null, "/officer/agents"), msg);
}

async function attestSkill(
  tx: Tx, tid: string, studentId: string, skill: string, title: string, actor: string, url: string | null = null,
  extra: Record<string, unknown> = {}, recomputeNow = true,
) {
  const attestedAt = new Date().toISOString();
  await tx.query("insert into evidence (tenant_id, student_id, type, source, title, url, details, skills, observed_at) values ($1,$2,'mentor_attestation','Mentor',$3,$4,$5,$6,$7)",
    [tid, studentId, title, url, JSON.stringify({
      attestedBy: actor, attesterUserId: actor.split(":").pop(), attestedAt,
      method: "faculty/mentor attestation", ...extra,
    }), JSON.stringify([{ skill, strength: 0.9 }]), attestedAt]);
  await audit(tx, tid, actor, "evidence.attested", "student", studentId, { skill, title, ...extra });
  if (recomputeNow) await recompute(tx, tid, studentId, "profiling-agent");
}

export async function attest(form: FormData) {
  const { tid, actor } = await officer();
  const sid = String(form.get("student"));
  const skill = String(form.get("skill"));
  const method = String(form.get("method") ?? "Repo walkthrough");
  if (!SKILL_BY_ID[skill]) back(`/officer/students/${sid}`, "!Pick a skill");
  await withTenant(tid, (tx) => attestSkill(tx, tid, sid, skill, `${method}: ${skillName(skill)}`, actor));
  back(`/officer/students/${sid}`, `Recorded mentor sign-off for ${skillName(skill)}. The profile was recomputed.`);
}

export async function reviewSubmittedEvidence(form: FormData) {
  const { u, tid, actor } = await officer();
  const id = num(form.get("evidence"));
  const decision = String(form.get("decision")) as EvidenceReviewDecision;
  const note = String(form.get("note") ?? "").trim().slice(0, 1000);
  if (!validId(id) || !["attest", "request_revision"].includes(decision)) back("/officer", "!Choose a valid evidence review action");
  if (decision === "request_revision" && note.length < 5) back("/officer", "!Add a short explanation when requesting a revision");
  const message = await withTenant(tid, async (tx) => {
    const submission = await one<{
      id: number; student_id: string; student_name: string; branch: string; title: string;
      url: string | null; details: Record<string, unknown>; skills: { skill: string; strength: number }[];
    }>(tx, `select e.id, e.student_id, s.name student_name, s.branch, e.title, e.url, e.details, e.skills
      from evidence e join students s on s.id=e.student_id
      where e.id=$1 and e.source='Submitted by student'`, [id]);
    if (!submission || (u.role === "dept_head" && submission.branch !== u.branch)) return "!Submission not found in your review scope";
    const next = evidenceReviewTransition(String(submission.details.reviewStatus ?? "pending"), decision);
    if (!next) return "!This evidence submission has already been reviewed";
    if (decision === "attest" && (!submission.skills.length || submission.skills.some((item) => !SKILL_BY_ID[item.skill]))) {
      return "!Submission contains an invalid skill tag and cannot be attested";
    }

    const updateDetails = decision === "attest"
      ? { reviewStatus: next, reviewedBy: actor, attesterUserId: u.id, reviewedAt: new Date().toISOString(), verificationNote: note || null }
      : { reviewStatus: next, revisionRequestedBy: actor, revisionRequestedAt: new Date().toISOString(), revisionNote: note };
    const updated = await one<{ id: number }>(tx,
      `update evidence set details=details || $2::jsonb
       where id=$1 and source='Submitted by student' and coalesce(details->>'reviewStatus','pending')='pending'
       returning id`,
      [id, JSON.stringify(updateDetails)]);
    if (!updated) return "!This evidence submission has already been reviewed";

    if (decision === "attest") {
      for (const item of submission.skills) {
        await attestSkill(
          tx, tid, submission.student_id, item.skill, `Attested: ${submission.title}`, actor, submission.url,
          { sourceEvidenceId: id, attesterUserId: u.id, verificationNote: note || null }, false,
        );
      }
      await recompute(tx, tid, submission.student_id, "profiling-agent");
      await audit(tx, tid, actor, "evidence.submission_attested", "evidence", id, {
        studentId: submission.student_id, skills: submission.skills.map((item) => item.skill), note: note || null,
      });
      return `Attested "${submission.title}" for ${submission.student_name}.`;
    }

    await audit(tx, tid, actor, "evidence.revision_requested", "evidence", id, {
      studentId: submission.student_id, note,
    });
    return `Requested a revision for "${submission.title}".`;
  });
  revalidatePath("/officer");
  revalidatePath("/student");
  revalidatePath("/student/profile");
  back("/officer", message);
}

export async function recordParentalConsent(form: FormData) {
  const { tid, actor } = await tpo();
  const sid = String(form.get("student"));
  const guardian = String(form.get("guardian") ?? "").trim().slice(0, 120);
  if (guardian.length < 3) back(`/officer/students/${sid}`, "!Enter the guardian's name and how consent was verified");
  await withTenant(tid, async (tx) => {
    await tx.query("update students set parental_consent=true where id=$1", [sid]);
    await audit(tx, tid, actor, "consent.parental_verified", "student", sid, { guardian });
  });
  back(`/officer/students/${sid}`, "Verified parental consent recorded. The student can now turn on data sources.");
}

// ---------------- Eligibility ----------------
export async function publishRules(form: FormData) {
  const { tid, actor } = await tpo();
  const name = String(form.get("name") ?? "").trim().slice(0, 80);
  const note = String(form.get("note") ?? "").trim().slice(0, 300);
  let rules: Rule[];
  try { rules = parseRules(JSON.parse(String(form.get("rules") ?? ""))); } catch (e) { unstable_rethrow(e); back("/officer/rules", `!${e instanceof Error ? e.message : "Invalid rules"}`); }
  if (!name) back("/officer/rules", "!Name the rule set");
  if (!note) back("/officer/rules", "!Add a change note so the new version can be justified on appeal");
  const v = await withTenant(tid, async (tx) => {
    const cur = await one<{ v: number }>(tx, "select coalesce(max(version),0) v from rule_sets where name=$1", [name]);
    const version = Number(cur!.v) + 1;
    await tx.query("insert into rule_sets (tenant_id, name, version, rules, created_by, note) values ($1,$2,$3,$4,$5,$6)", [tid, name, version, JSON.stringify(rules!), actor, note]);
    await audit(tx, tid, actor, "rules.published", "rule_set", `${name}@${version}`, { rules: rules!, note });
    return version;
  });
  back("/officer/rules", `Published "${name}" v${v}. Earlier versions stay frozen for past decisions.`);
}

export async function runEligibility(form: FormData) {
  const { tid } = await officer();
  const driveId = num(form.get("drive"));
  if (!validId(driveId)) back("/officer/drives", "!Choose a valid drive.");
  const res = await withTenant(tid, async (tx) => {
    const d = await one<{ ctc: string; batch: number; rule_set_id: number; rules: Rule[]; version: number; title: string }>(tx, "select d.ctc, d.batch, d.title, d.rule_set_id, r.rules, r.version from drives d join rule_sets r on r.id=d.rule_set_id where d.id=$1", [driveId]);
    if (!d) return null;
    const ss = await rows<{ id: string }>(tx, "select id from students where batch=$1", [d.batch]);
    let ok = 0;
    for (const s of ss) {
      const snap = await snapshotFor(tx, s.id);
      const ev = evaluate(d.rules, snap, Number(d.ctc));
      if (ev.eligible) ok++;
      await tx.query(`insert into eligibility_decisions (tenant_id, drive_id, student_id, rule_set_id, rule_version, eligible, inputs, results, status)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'pending_review') on conflict (drive_id, student_id) do update set rule_set_id=$4, rule_version=$5, eligible=$6, inputs=$7, results=$8, status='pending_review', decided_at=now(), override_reason=null`,
        [tid, driveId, s.id, d.rule_set_id, d.version, ev.eligible, JSON.stringify(snap), JSON.stringify(ev.results)]);
    }
    await tx.query("delete from agent_actions where kind='eligibility.evaluate' and status='proposed' and payload->>'driveId'=$1", [String(driveId)]);
    await logAgent(tx, tid, "eligibility-agent", "eligibility.evaluate", `Checked ${ss.length} students for "${d.title}": ${ok} eligible, ${ss.length - ok} not`, {
      payload: { driveId, eligible: ok, total: ss.length, ruleVersion: d.version }, candidacy: true,
      explanation: [`Rule set version ${d.version} applied to each student's current verified profile.`, "Each decision stores the rule version and exact inputs, so it can be reproduced or appealed."],
    });
    return `${ok}/${ss.length}`;
  });
  if (!res) back("/officer/drives", "!Drive not found in this tenant.");
  back(`/officer/drives/${driveId}`, `Eligibility agent finished: ${res} eligible. Review and publish the list.`);
}

export async function publishEligibility(form: FormData) {
  const { tid, actor } = await tpo();
  const driveId = num(form.get("drive"));
  if (!validId(driveId)) back("/officer/drives", "!Choose a valid drive.");
  await withTenant(tid, async (tx) => {
    await tx.query("update eligibility_decisions set status='approved', reviewed_by=$2 where drive_id=$1 and status='pending_review'", [driveId, actor]);
    await tx.query("update agent_actions set status='approved', reviewed_by=$2, reviewed_at=now() where kind='eligibility.evaluate' and status='proposed' and payload->>'driveId'=$1", [String(driveId), actor]);
    await audit(tx, tid, actor, "eligibility.published", "drive", driveId);
  });
  back(`/officer/drives/${driveId}`, "Eligibility list published to students.");
}

export async function overrideDecision(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("decision"));
  if (!validId(id)) back("/officer/drives", "!Choose a valid eligibility decision.");
  const eligible = form.get("eligible") === "true";
  const reason = String(form.get("reason") ?? "").trim().slice(0, 300);
  const back2 = safeBackPath(form.get("back")?.toString() ?? null, "/officer/drives");
  if (reason.length < 5) back(back2, "!Overrides need a written reason");
  await withTenant(tid, async (tx) => {
    await tx.query("update eligibility_decisions set eligible=$2, status='overridden', override_reason=$3, reviewed_by=$4 where id=$1", [id, eligible, reason, actor]);
    await audit(tx, tid, actor, "eligibility.overridden", "eligibility_decision", id, { eligible, reason });
  });
  back(back2, "Override recorded with reason in the audit trail.");
}

export async function resolveAppeal(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("appeal"));
  if (!validId(id)) back("/officer/rules", "!Choose a valid appeal.");
  const grant = form.get("decision") === "grant";
  const resolution = String(form.get("resolution") ?? "").trim().slice(0, 300) || (grant ? "Appeal granted" : "Appeal reviewed; decision stands");
  await withTenant(tid, async (tx) => {
    const a = await one<{ decision_id: number }>(tx, "update appeals set status=$2, resolution=$3, resolved_by=$4 where id=$1 returning decision_id", [id, grant ? "granted" : "upheld", resolution, actor]);
    if (grant && a) await tx.query("update eligibility_decisions set eligible=true, status='overridden', override_reason=$2, reviewed_by=$3 where id=$1", [a.decision_id, `Appeal granted: ${resolution}`, actor]);
    await audit(tx, tid, actor, grant ? "appeal.granted" : "appeal.upheld", "appeal", id, { resolution });
  });
  back("/officer/rules", grant ? "Appeal granted and decision overridden." : "Appeal closed; the original decision stands.");
}

// ---------------- Drives ----------------
async function clashesWith(tx: Tx, slots: Slot[]): Promise<string | null> {
  const ev = await rows<Slot & { label: string }>(tx, "select e.starts_at, e.ends_at, e.venue, c.name || ' · ' || e.kind label from drive_events e join drives d on d.id=e.drive_id join companies c on c.id=d.company_id where d.status <> 'closed'");
  for (const s of slots) {
    const hit = findClashes([...ev, { ...s, label: "new" }]).find(([a, b]) => a.label === "new" || b.label === "new");
    if (hit) return (hit[0].label === "new" ? hit[1] : hit[0]).label ?? "another event";
  }
  return null;
}

export async function createDrive(form: FormData) {
  const { tid, actor } = await tpo();
  const company = String(form.get("company"));
  const title = String(form.get("title") ?? "").trim().slice(0, 100);
  const role = String(form.get("role"));
  const ctc = num(form.get("ctc"));
  const ruleSet = num(form.get("ruleSet"));
  const date = String(form.get("date"));
  const time = String(form.get("time") || "10:00");
  const venue = String(form.get("venue") || "Main Auditorium").slice(0, 80);
  const hours = Math.min(10, Math.max(1, num(form.get("hours")) || 4));
  if (!title || !ROLE_BY_ID[role] || !(ctc > 0 && ctc < 200) || !validId(ruleSet) || isNaN(Date.parse(`${date}T${time}:00+05:30`))) back("/officer/drives", "!Fill in company, title, role, rule set, CTC and a valid date");
  const start = new Date(`${date}T${time}:00+05:30`);
  const slot = { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + hours * 3_600_000).toISOString(), venue };
  const msg = await withTenant(tid, async (tx) => {
    const companyExists = await one(tx, "select 1 from companies where id=$1", [company]);
    if (!companyExists) return "!Choose a company in your tenant.";
    const ruleExists = await one(tx, "select 1 from rule_sets where id=$1", [ruleSet]);
    if (!ruleExists) return "!Choose a rule set in your tenant.";
    const clash = await clashesWith(tx, [slot]);
    if (clash) return `!Clash: that time overlaps "${clash}". Every drive draws on the same batch, so pick another slot.`;
    const d = await one<{ id: number }>(tx, "insert into drives (tenant_id, company_id, title, role, ctc, status, rule_set_id, jd_skills, batch) values ($1,$2,$3,$4,$5,'scheduled',$6,$7,2027) returning id",
      [tid, company, title, role, ctc, ruleSet, JSON.stringify(ROLE_BY_ID[role].requires.filter((r) => r.weight >= 0.7).map((r) => r.skill))]);
    await tx.query("insert into drive_events (tenant_id, drive_id, kind, starts_at, ends_at, venue) values ($1,$2,'Pre-placement talk + test',$3,$4,$5)", [tid, d!.id, slot.starts_at, slot.ends_at, venue]);
    await audit(tx, tid, actor, "drive.created", "drive", d!.id, { title, company, slot });
    return `Drive scheduled with no clashes.`;
  });
  back("/officer/drives", msg);
}

export async function approveShortlist(form: FormData) {
  const { tid, actor } = await tpo();
  const driveId = num(form.get("drive"));
  if (!validId(driveId)) back("/officer/drives", "!Choose a valid drive.");
  const remove = form.getAll("remove").map(String);
  await withTenant(tid, async (tx) => {
    if (remove.length) await tx.query("update applications set stage='applied' where drive_id=$1 and student_id = any($2) and stage='proposed_shortlist'", [driveId, remove]);
    const r = await rows<{ id: number }>(tx, "update applications set stage='interview', shortlisted_at=now(), updated_at=now() where drive_id=$1 and stage='proposed_shortlist' returning id", [driveId]);
    await tx.query("update drives set status='interviews' where id=$1", [driveId]);
    await audit(tx, tid, actor, "shortlist.approved", "drive", driveId, { approved: r.length, removed: remove });
  });
  back(`/officer/drives/${driveId}`, "Shortlist approved. Candidates moved to interviews.");
}

export async function setStage(form: FormData) {
  const { tid, actor } = await tpo();
  const appId = num(form.get("app"));
  const stage = String(form.get("stage"));
  const driveId = num(form.get("drive"));
  if (!validId(appId) || !validId(driveId)) back("/officer/drives", "!Choose a valid application and drive.");
  if (!["offered", "rejected", "accepted"].includes(stage)) back(`/officer/drives/${driveId}`, "!Unknown stage");
  await withTenant(tid, async (tx) => {
    await tx.query("update applications set stage=$2, offer_ctc = case when $2 in ('offered','accepted') then (select ctc from drives where id=$3) else null end, updated_at=now() where id=$1", [appId, stage, driveId]);
    await audit(tx, tid, actor, `application.${stage}`, "application", appId);
  });
  back(`/officer/drives/${driveId}`, `Marked ${stage}.`);
}

// ---------------- Company outreach ----------------
export async function saveTemplate(form: FormData) {
  const { tid, actor } = await tpo();
  const subject = String(form.get("subject") ?? "").trim().slice(0, 200), body = String(form.get("body") ?? "").trim().slice(0, 5000);
  if (!subject || !body.includes("{{company}}")) back("/officer/mail", "!Subject is required and the body must include {{company}}");
  await withTenant(tid, async (tx) => {
    await tx.query("update mail_templates set subject=$1, body=$2, updated_at=now()", [subject, body]);
    await audit(tx, tid, actor, "mail.template_saved", "mail_template", null);
  });
  back("/officer/mail", "Template saved.");
}

export async function sendBulk() {
  const { tid, actor } = await tpo();
  const n = await withTenant(tid, async (tx) => {
    const t = await one<{ subject: string; body: string }>(tx, "select subject, body from mail_templates limit 1");
    const cs = await rows<{ id: string; name: string }>(tx, "select id, name from companies where id not in (select company_id from mail_outbox where status in ('sent','replied') and sent_at > now() - interval '7 days')");
    for (const c of cs) await tx.query("insert into mail_outbox (tenant_id, company_id, subject, body) values ($1,$2,$3,$4)", [tid, c.id, t!.subject, t!.body.replaceAll("{{company}}", c.name)]);
    await audit(tx, tid, actor, "mail.bulk_sent", "mail_outbox", null, { recipients: cs.length });
    return cs.length;
  });
  // shortcut: queued in the outbox only; wire an SMTP/email provider to actually deliver.
  back("/officer/mail", n ? `Queued ${n} invitation(s). Companies already invited this week were skipped.` : "Every company was already invited this week.");
}

export async function recordReply(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("mail"));
  if (!validId(id)) back("/officer/mail", "!Choose a valid outreach message.");
  const reply = String(form.get("reply") ?? "").trim().slice(0, 3000);
  if (reply.length < 5) back("/officer/mail", "!Paste the company's reply");
  await withTenant(tid, async (tx) => {
    await tx.query("update mail_outbox set status='replied', reply=$2, replied_at=now() where id=$1", [id, reply]);
    await audit(tx, tid, actor, "mail.reply_recorded", "mail_outbox", id);
  });
  back("/officer/mail", "Reply recorded. Run the allocation agent to propose a slot.");
}

export async function runAllocationAgent(form: FormData) {
  const { tid, actor } = await officer();
  const mailId = num(form.get("mail"));
  const rawReply = String(form.get("reply") ?? "").trim().slice(0, 3000);
  const selectedCompany = String(form.get("company") ?? "");
  if (rawReply && !selectedCompany) back("/officer/mail", "!Choose the company that sent this reply.");
  if (!rawReply && !validId(mailId)) back("/officer/mail", "!Choose a valid recruiter reply.");
  const source = await withTenant(tid, async (tx) => {
    if (rawReply) {
      const company = await one<{ id: string; name: string; past_ctc: string | null }>(tx, "select id, name, past_ctc from companies where id=$1", [selectedCompany]);
      if (!company) return undefined;
      const mail = await one<{ id: number }>(
        tx,
        "insert into mail_outbox (tenant_id, company_id, subject, body, status, reply, replied_at) values ($1,$2,'Inbound recruiter reply','', 'replied',$3,now()) returning id",
        [tid, company.id, rawReply],
      );
      await audit(tx, tid, actor, "mail.reply_recorded", "mail_outbox", mail!.id, { source: "officer_simulation" });
      return { id: mail!.id, reply: rawReply, company_id: company.id, name: company.name, past_ctc: company.past_ctc };
    }
    return one<{ id: number; reply: string; company_id: string; name: string; past_ctc: string | null }>(
      tx,
      "select m.id, m.reply, m.company_id, c.name, c.past_ctc from mail_outbox m join companies c on c.id=m.company_id where m.id=$1",
      [mailId],
    );
  });
  if (!source || !source.reply) return back("/officer/mail", "!No recruiter reply found. Paste a reply or select a replied message.");
  const constraints = await parseReplyForOfficer(source.reply, source.name);
  const context = await withTenant(tid, async (tx) => ({
    events: await rows<Slot>(tx, "select e.starts_at, e.ends_at, e.venue from drive_events e join drives d on d.id=e.drive_id where d.status <> 'closed'"),
    students: await cohort(tx),
  }));
  const hours = Math.min(10, Math.max(2, constraints.rounds.length * 2 || 4));
  const { slot, reason } = pickSlot(constraints.preferredDates, context.events, hours);
  const available = context.students.filter((student) => /\b(cse|cs|it|information technology|computer science)\b/i.test(student.branch)).length;
  const clashReason = `NO_CLASH: ${new Date(slot.starts_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })} has no overlap with existing tenant drives.`;
  const capacityReason = available >= constraints.capacity
    ? `CAPACITY: fits ${constraints.capacity} requested seats within ${available} CSE/IT students.`
    : `CAPACITY_REVIEW: ${constraints.capacity} seats requested; current CSE/IT cohort is ${available}. Officer should confirm capacity.`;
  const skills = extractSkills(source.reply);
  const msg = await withTenant(tid, async (tx) => {
    await tx.query("delete from agent_actions where kind='drive.allocate' and status='proposed' and payload->>'outbox_id'=$1", [String(source.id)]);
    await logAgent(tx, tid, "scheduling-agent", "drive.allocate", `Allocate ${source.name} on ${new Date(slot.starts_at).toDateString()} (${ROLE_BY_ID[constraints.role].name})`, {
      payload: {
        outbox_id: source.id, company_id: source.company_id,
        title: ROLE_BY_ID[constraints.role].name, role: constraints.role,
        ctc: Number(source.past_ctc) > 0 ? Number(source.past_ctc) : 1,
        capacity: constraints.capacity, round_structure: constraints.rounds,
        starts_at: new Date(slot.starts_at).toISOString(), ends_at: new Date(slot.ends_at).toISOString(), venue: slot.venue,
      },
      explanation: [
        clashReason, capacityReason, `PREFERRED_DATES: ${constraints.preferredDates.map((date) => date.toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })).join(", ") || "none found"}. ${reason}`,
        `ROLE: ${ROLE_BY_ID[constraints.role].name}; ${skills.length ? `skills mentioned: ${skills.map(skillName).join(", ")}.` : "no taxonomy skills explicitly mentioned."}`,
        `COMPANY: ${constraints.companyName} resolved from the selected tenant company.`,
        `ROUNDS: ${constraints.rounds.join(", ") || "not specified in reply."}`,
        constraints.parserNote,
        "HUMAN_APPROVAL_REQUIRED: no drive is created until an officer approves this proposal.",
      ],
    });
    return `Scheduling agent proposed ${new Date(slot.starts_at).toDateString()} for ${source.name}. Confirm it in Approvals.`;
  });
  back("/officer/mail", msg);
}

async function parseReplyForOfficer(reply: string, companyName: string): Promise<Awaited<ReturnType<typeof parseRecruiterReply>>> {
  try {
    return await parseRecruiterReply(reply, companyName);
  } catch (error) {
    unstable_rethrow(error);
    return back("/officer/mail", `!Could not parse recruiter reply: ${error instanceof Error ? error.message : "include a supported role and student capacity"}`);
  }
}

// ---------------- Mock drive setup ----------------
export async function addQuestion(form: FormData) {
  const { tid, actor } = await officer();
  const topic = String(form.get("topic") ?? "").trim().slice(0, 40);
  const prompt = String(form.get("prompt") ?? "").trim().slice(0, 500);
  const options = [1, 2, 3, 4].map((i) => String(form.get(`o${i}`) ?? "").trim()).filter(Boolean);
  const answer = String(form.get("answer") ?? "").trim();
  if (!topic || prompt.length < 8 || options.length !== 4 || !options.includes(answer)) back("/officer/mock", "!Need a topic, a question, 4 options, and an answer that matches one option exactly");
  await withTenant(tid, async (tx) => {
    const r = await one<{ id: number }>(tx, "insert into questions (tenant_id, kind, topic, prompt, options, answer, skill) values ($1,'aptitude',$2,$3,$4,$5,'aptitude') returning id", [tid, topic, prompt, JSON.stringify(options), answer]);
    await audit(tx, tid, actor, "question.added", "question", r!.id);
  });
  back("/officer/mock", "Question added to the aptitude bank.");
}

export async function toggleQuestion(form: FormData) {
  const { tid, actor } = await officer();
  const id = num(form.get("q"));
  if (!validId(id)) back("/officer/mock", "!Choose a valid question.");
  await withTenant(tid, async (tx) => {
    await tx.query("update questions set active = not active where id=$1", [id]);
    await audit(tx, tid, actor, "question.toggled", "question", id);
  });
  back("/officer/mock", "Question updated.");
}

export async function reviewInterviewQ(form: FormData) {
  const { tid, actor } = await officer();
  const id = num(form.get("q"));
  if (!validId(id)) back("/officer/mock", "!Choose a valid interview question.");
  const ok = form.get("decision") === "approve";
  await withTenant(tid, async (tx) => {
    await tx.query("update interview_questions set status=$2 where id=$1", [id, ok ? "approved" : "rejected"]);
    await audit(tx, tid, actor, ok ? "interview_q.approved" : "interview_q.rejected", "interview_question", id);
  });
  back("/officer/mock", ok ? "Approved. It can now appear in mock interviews." : "Rejected.");
}

export async function generateInterviewQs(form: FormData) {
  const { tid } = await officer();
  const role = ROLE_BY_ID[String(form.get("role"))];
  if (!role) back("/officer/mock", "!Pick a role");
  let drafts = INTERVIEW_TEMPLATES.filter((q) => role.interviewTopics.includes(q.topic)).map((q) => ({ ...q, source: "template-agent" }));
  let note = "Template agent";
  try {
    const llm = await draftInterviewQuestions(role.name, role.interviewTopics);
    if (llm?.length) { drafts = llm.map((q) => ({ ...q, source: "llm-agent" })); note = "LLM agent"; }
  } catch (e) {
    unstable_rethrow(e);
    note = `Template agent (LLM unavailable: ${e instanceof Error ? e.message : "error"})`;
  }
  const n = await withTenant(tid, async (tx) => {
    let created = 0;
    for (const q of drafts) {
      if (await one(tx, "select 1 from interview_questions where role=$1 and prompt=$2", [role.id, q.prompt])) continue;
      await tx.query("insert into interview_questions (tenant_id, role, topic, prompt, rubric, status, source) values ($1,$2,$3,$4,$5,'ai_draft',$6)", [tid, role.id, q.topic, q.prompt, JSON.stringify(q.rubric), q.source]);
      created++;
    }
    await logAgent(tx, tid, "interview-agent", "questions.draft", `Drafted ${created} interview question(s) for ${role.name}`, { status: "auto_applied", explanation: [`${note}. Drafts stay hidden from students until approved.`] });
    return created;
  });
  back("/officer/mock", n ? `${note} drafted ${n} question(s) for ${role.name}. Review them below.` : "No new questions; every draft already exists.");
}

// ---------------- Access & data requests ----------------
export async function decideRecruiter(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("access"));
  if (!validId(id)) back("/officer/audit", "!Choose a valid recruiter access request.");
  const status = form.get("decision") === "approve" ? "approved" : "revoked";
  await withTenant(tid, async (tx) => {
    await tx.query("update recruiter_access set status=$2, approved_by=$3 where id=$1", [id, status, actor]);
    await audit(tx, tid, actor, `recruiter_access.${status}`, "recruiter_access", id);
  });
  back("/officer/audit", `Recruiter access ${status}.`);
}

export async function closeDataRequest(form: FormData) {
  const { tid, actor } = await tpo();
  const id = num(form.get("req"));
  if (!validId(id)) back("/officer/audit", "!Choose a valid data request.");
  await withTenant(tid, async (tx) => {
    const r = await one<{ kind: string; student_id: string }>(tx, "update data_requests set status='completed' where id=$1 returning kind, student_id", [id]);
    if (r?.kind === "erasure") {
      // Erase evidence and derived data; the audit trail keeps only the fact that erasure happened.
      invalidateProfileCache(tid, r.student_id);
      await tx.query("delete from profile_cache where tenant_id=$1 and student_id=$2", [tid, r.student_id]);
      await tx.query("delete from evidence where student_id=$1", [r.student_id]);
      await recompute(tx, tid, r.student_id, "privacy-agent");
    }
    await audit(tx, tid, actor, "data_request.completed", "data_request", id, { kind: r?.kind });
  });
  back("/officer/audit", "Request completed.");
}

export async function addJD(form: FormData) {
  const { tid, actor } = await officer();
  const company = String(form.get("company") ?? "");
  const title = String(form.get("title") ?? "").trim().slice(0, 120);
  const text = String(form.get("text") ?? "").trim().slice(0, 8000);
  if (!title || text.length < 30) back("/officer/market", "!Paste the full job description (at least a few lines)");
  const result = await withTenant(tid, (tx) => persistLiveJD(tx, tid, actor, company || null, title, text));
  revalidatePath("/officer");
  revalidatePath("/student/targets");
  back("/officer/market", `Parsed the JD: found ${result.skills.length} skills (${result.skills.map(skillName).join(", ") || "none"}). ${result.proposals ? `${result.proposals} workshop recommendation(s) added to Approvals.` : ""}`);
}
