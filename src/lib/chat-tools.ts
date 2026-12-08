import { Type, type FunctionDeclaration } from "@google/genai";
import { audit } from "./audit";
import type { Role } from "./auth";
import { one, rows, withSystem, withTenant, type Tx } from "./db";
import { describeRule, evaluate, type RuleResult } from "./engine/eligibility";
import { impactRatiosFromCounts } from "./engine/fairness";
import { marketTrends, roleGap } from "./engine/gap";
import type { PathItem } from "./engine/learning";
import type { MockReport } from "./engine/mock";
import { parseRecruiterReplyFallback } from "./engine/recruiter-reply";
import { listDrives, snapshotFor } from "./services/drives";
import { HEAT_SKILLS, fairnessGroups, heatmapSql, metrics } from "./services/metrics";
import { getSkills, getStudent, isMinor, skillStates } from "./services/profile";
import { ROLES, ROLE_BY_ID, SKILLS, SKILL_BY_ID, extractSkills, skillName } from "./taxonomy";

export interface CopilotIdentity {
  userId: string;
  role: Role;
  tenantId: string | null;
  universityId: string | null;
  studentId: string | null;
  department: string | null;
  name: string;
  tenantName: string | null;
}

export interface CopilotDbRunner {
  withTenant: <T>(tenantId: string, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  withSystem: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
}

const DEFAULT_DB: CopilotDbRunner = { withTenant, withSystem };

type ToolHandler = (
  identity: CopilotIdentity,
  args: Record<string, unknown>,
  db: CopilotDbRunner,
) => Promise<Record<string, unknown>>;

interface RoleCopilotSpec {
  systemInstruction: string;
  declarations: FunctionDeclaration[];
  handlers: Record<string, ToolHandler>;
}

const actorOf = (id: CopilotIdentity) => `${id.role}:${id.userId}`;

function requireTenant(identity: CopilotIdentity): string {
  if (!identity.tenantId) throw new Error("Tenant scope is required for this role.");
  return identity.tenantId;
}

function describeEvidence(e: { title: string; type: string; details: Record<string, unknown> }): string {
  if (e.type === "repo") return `repo "${e.title}" (${e.details.commits ?? "?"} commits / ${e.details.activeDays ?? "?"} days)`;
  if (e.type === "assessment") return `${e.title}: ${e.details.scorePct ?? "?"}%`;
  if (e.type === "mentor_attestation") return `mentor sign-off (${e.title})`;
  return e.title;
}

// ---------------- Student Handlers ----------------

async function handleGetMySkillGraph(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  if (!identity.studentId) return { error: "No student profile linked to this account." };
  const sid = identity.studentId;
  return db.withTenant(tid, async (tx) => {
    const s = await getStudent(tx, sid);
    if (!s) return { error: "Student profile not found." };
    const skills = await getSkills(tx, sid);
    const minor = isMinor(s.dob);
    return {
      student: {
        name: s.name,
        branch: s.branch,
        batch: s.batch,
        targetRole: ROLE_BY_ID[s.target_role]?.name ?? s.target_role,
        cgpa: Number(s.cgpa),
        backlogs: s.backlogs,
        isMinor: minor,
      },
      skills: skills.map((k) => ({
        skill: k.skill,
        name: skillName(k.skill),
        state: k.state,
        confidence: k.confidence,
        verifiedAt: k.verified_at,
        expiresAt: k.expires_at,
        reasons: k.reasons,
      })),
    };
  });
}

async function handleGetMyRoleGapAndPath(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  if (!identity.studentId) return { error: "No student profile linked to this account." };
  const sid = identity.studentId;
  return db.withTenant(tid, async (tx) => {
    const s = await getStudent(tx, sid);
    if (!s) return { error: "Student profile not found." };
    const minor = isMinor(s.dob);
    const states = await skillStates(tx, sid);
    const gap = roleGap(s.target_role, states);
    const jobs = await rows<{ skills: string[]; posted_at: string }>(
      tx,
      "select skills, posted_at from market_jobs union all select skills, posted_at from job_descriptions",
    );
    const trends = marketTrends(jobs).slice(0, 6);
    const path = await one<{ id: number; role: string; items: PathItem[]; basis: { report?: string } }>(
      tx,
      "select id, role, items, basis from learning_paths where student_id=$1 order by created_at desc limit 1",
      [sid],
    );
    return {
      isMinor: minor,
      targetRole: ROLE_BY_ID[s.target_role]?.name ?? s.target_role,
      readinessPct: gap.readiness,
      missingOrUnverifiedSkills: gap.gaps.map((g) => ({
        skill: g.skill,
        name: skillName(g.skill),
        currentState: g.state,
        requiredWeight: g.weight,
      })),
      liveDemandTrends: trends.map((t) => ({
        skill: t.skill,
        name: skillName(t.skill),
        recentPct: t.recentPct,
        rising: t.rising,
      })),
      learningPath: path
        ? {
            basis: path.basis?.report ?? "Target role gap",
            items: path.items.map((item) => ({
              title: item.title,
              kind: item.kind,
              skill: skillName(item.skill),
              status: item.status,
              proof: item.proof,
              // Under-18 DPDP rule: omit behavioral tracking signals
              ...(minor ? {} : { detail: item.detail }),
            })),
          }
        : null,
    };
  });
}

async function handleGetMyDriveEligibility(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  if (!identity.studentId) return { error: "No student profile linked to this account." };
  const sid = identity.studentId;
  return db.withTenant(tid, async (tx) => {
    const drives = await listDrives(tx, "d.batch = (select batch from students where id=$1)", [sid]);
    const snap = await snapshotFor(tx, sid);
    const decisions = await rows<{
      id: number; drive_id: number; eligible: boolean; status: string; results: RuleResult[]; override_reason: string | null;
    }>(tx, "select id, drive_id, eligible, status, results, override_reason from eligibility_decisions where student_id=$1", [sid]);
    const apps = await rows<{ drive_id: number; stage: string }>(
      tx,
      "select drive_id, stage from applications where student_id=$1",
      [sid],
    );
    const appeals = await rows<{ decision_id: number; status: string; resolution: string | null }>(
      tx,
      "select decision_id, status, resolution from appeals where student_id=$1",
      [sid],
    );

    return {
      drives: drives.map((dr) => {
        const dec = decisions.find((x) => x.drive_id === dr.id);
        const live = evaluate(dr.rules, snap, Number(dr.ctc));
        const official = Boolean(dec && dec.status !== "pending_review");
        const results = official ? dec!.results : live.results;
        const eligible = official ? dec!.eligible : live.eligible;
        const app = apps.find((a) => a.drive_id === dr.id);
        const appeal = dec ? appeals.find((a) => a.decision_id === dec.id) : undefined;
        return {
          driveId: dr.id,
          company: dr.company,
          title: dr.title,
          role: ROLE_BY_ID[dr.role]?.name ?? dr.role,
          ctcLpa: Number(dr.ctc),
          status: dr.status,
          official,
          eligible,
          decisionStatus: dec?.status ?? "preview",
          overrideReason: dec?.override_reason ?? null,
          ruleBreakdown: results.map((r) => ({
            rule: describeRule(r.rule),
            pass: r.pass,
            plain: r.plain,
          })),
          applicationStage: app?.stage ?? null,
          appeal: appeal ? { status: appeal.status, resolution: appeal.resolution } : null,
        };
      }),
    };
  });
}

async function handleGetLatestMockReport(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  if (!identity.studentId) return { error: "No student profile linked to this account." };
  const sid = identity.studentId;
  return db.withTenant(tid, async (tx) => {
    const attempt = await one<{
      id: number; role: string; stage: string; report: MockReport | null; created_at: string; completed_at: string | null;
    }>(tx, "select id, role, stage, report, created_at, completed_at from mock_attempts where student_id=$1 order by created_at desc limit 1", [sid]);
    if (!attempt) return { attempt: null, message: "No mock drive attempts found yet." };
    return {
      attempt: {
        id: attempt.id,
        role: ROLE_BY_ID[attempt.role]?.name ?? attempt.role,
        stage: attempt.stage,
        createdAt: attempt.created_at,
        completedAt: attempt.completed_at,
        totalPct: attempt.report?.totalPct ?? null,
        rounds: attempt.report?.rounds ?? [],
        weakTopics: (attempt.report?.weak ?? []).map((w) => ({ topic: w.skill, name: w.label, why: w.why })),
      },
    };
  });
}

// ---------------- Recruiter Handlers ----------------

async function verifyRecruiterApproved(tx: Tx, userId: string): Promise<boolean> {
  const access = await one<{ status: string }>(tx, "select status from recruiter_access where user_id=$1", [userId]);
  return access?.status === "approved";
}

async function handleSearchVerifiedCandidates(identity: CopilotIdentity, args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const rawSkills = Array.isArray(args.skills) ? args.skills.map(String) : [];
  const want = [...new Set(rawSkills.filter((s) => Boolean(SKILL_BY_ID[s])))].slice(0, 6);
  const branch = typeof args.branch === "string" && args.branch.trim() ? args.branch.trim().slice(0, 20) : null;
  const minCgpa = typeof args.minCgpa === "number" && Number.isFinite(args.minCgpa) ? Math.max(0, Math.min(10, args.minCgpa)) : null;

  return db.withTenant(tid, async (tx) => {
    if (!(await verifyRecruiterApproved(tx, identity.userId))) {
      return { error: "Recruiter access is not approved yet. Wait for T&P office approval." };
    }
    if (!want.length) {
      return { error: "Provide at least one valid taxonomy skill ID (e.g. python, sql, dsa, react)." };
    }

    const params: unknown[] = [want];
    let extraWhere = "";
    if (branch) {
      params.push(branch);
      extraWhere += ` and s.branch = $${params.length}`;
    }
    if (minCgpa !== null) {
      params.push(minCgpa);
      extraWhere += ` and s.cgpa >= $${params.length}`;
    }

    // DPDP & Fairness guardrail: only consenting students, only verified skills, alphabetical order, zero gender/category.
    const hits = await rows<{
      id: string;
      name: string;
      branch: string;
      cgpa: string;
      skills: { skill: string; state: string; ev: { title: string; type: string; details: Record<string, unknown> }[] }[] | null;
    }>(
      tx,
      `with qualified_students as (
         select k.student_id
         from student_skills k
         where k.state = 'verified' and k.skill = any($1::text[])
         group by k.student_id
         having count(distinct k.skill) = cardinality($1::text[])
       )
       select s.id, s.name, s.branch, s.cgpa,
         (select json_agg(json_build_object('skill', k.skill, 'state', k.state, 'ev',
            (select json_agg(json_build_object('title', e.title, 'type', e.type, 'details', e.details))
             from evidence e where e.id in (select jsonb_array_elements_text(k.evidence_ids)::int))))
          from student_skills k where k.student_id = s.id and k.state = 'verified') as skills
       from students s
       join qualified_students q on q.student_id = s.id
       where s.batch = 2027
         and exists (select 1 from consents c where c.student_id = s.id and c.purpose = 'recruiter_visibility' and c.granted)
         ${extraWhere}
       order by s.name asc
       limit 30`,
      params,
    );

    await audit(tx, tid, actorOf(identity), "copilot.recruiter_search", "students", null, {
      skills: want,
      branch,
      minCgpa,
      results: hits.length,
    });

    return {
      requestedSkills: want.map((id) => ({ id, name: skillName(id) })),
      count: hits.length,
      candidates: hits.map((h) => ({
        id: h.id,
        name: h.name,
        branch: h.branch,
        cgpa: Number(h.cgpa),
        verifiedSkills: (h.skills ?? []).map((k) => ({
          skill: k.skill,
          name: skillName(k.skill),
          state: "verified" as const,
          evidenceReasons: (k.ev ?? []).map(describeEvidence),
        })),
      })),
    };
  });
}

async function handleParseJdRequirements(identity: CopilotIdentity, args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const jdText = String(args.jobDescription ?? "").trim().slice(0, 8000);
  return db.withTenant(tid, async (tx) => {
    if (!(await verifyRecruiterApproved(tx, identity.userId))) {
      return { error: "Recruiter access is not approved yet. Wait for T&P office approval." };
    }
    if (jdText.length < 10) return { error: "Provide a job description with at least 10 characters." };
    const matchedIds = extractSkills(jdText);
    const matchedSkills = matchedIds.map((id) => ({
      id,
      name: skillName(id),
      category: SKILL_BY_ID[id]?.category,
      esco: SKILL_BY_ID[id]?.esco,
    }));
    const bestRole = ROLES.map((r) => ({
      role: r,
      overlap: r.requires.filter((req) => matchedIds.includes(req.skill)).length,
    })).sort((a, b) => b.overlap - a.overlap)[0]?.role;

    return {
      matchedSkills,
      suggestedRole: bestRole ? { id: bestRole.id, name: bestRole.name, onet: bestRole.onet, nsqf: bestRole.nsqf } : null,
      suggestedRounds: ["Online Assessment (Aptitude + Coding/SQL)", "Technical Interview", "HR / Managerial Interview"],
      taxonomySize: SKILLS.length,
    };
  });
}

async function handleSummarizeCandidateEvidence(identity: CopilotIdentity, args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const studentId = String(args.studentId ?? "").trim();
  if (!studentId) return { error: "Provide a studentId." };
  return db.withTenant(tid, async (tx) => {
    if (!(await verifyRecruiterApproved(tx, identity.userId))) {
      return { error: "Recruiter access is not approved yet. Wait for T&P office approval." };
    }
    // Never select gender or category; enforce recruiter_visibility consent
    const student = await one<{ id: string; name: string; branch: string; batch: number; cgpa: string; target_role: string }>(
      tx,
      `select s.id, s.name, s.branch, s.batch, s.cgpa, s.target_role
       from students s
       where s.id = $1
         and exists (select 1 from consents c where c.student_id = s.id and c.purpose = 'recruiter_visibility' and c.granted)`,
      [studentId],
    );
    if (!student) return { error: "Candidate not found or has not granted recruiter visibility consent." };

    const verifiedSkills = await rows<{
      skill: string; confidence: number; verified_at: string | null; reasons: string[];
      ev: { title: string; type: string; details: Record<string, unknown> }[] | null;
    }>(
      tx,
      `select k.skill, k.confidence, k.verified_at, k.reasons,
         (select json_agg(json_build_object('title', e.title, 'type', e.type, 'details', e.details))
          from evidence e where e.id in (select jsonb_array_elements_text(k.evidence_ids)::int)) as ev
       from student_skills k
       where k.student_id = $1 and k.state = 'verified'
       order by k.skill asc`,
      [studentId],
    );

    await audit(tx, tid, actorOf(identity), "copilot.recruiter_candidate_summary", "student", studentId, {
      verifiedSkillCount: verifiedSkills.length,
    });

    return {
      candidate: {
        id: student.id,
        name: student.name,
        branch: student.branch,
        batch: student.batch,
        cgpa: Number(student.cgpa),
        targetRole: ROLE_BY_ID[student.target_role]?.name ?? student.target_role,
      },
      verifiedSkills: verifiedSkills.map((k) => ({
        skill: k.skill,
        name: skillName(k.skill),
        state: "verified" as const,
        confidence: k.confidence,
        verifiedAt: k.verified_at,
        evidenceReasons: (k.ev ?? []).map(describeEvidence),
        reasons: k.reasons,
      })),
    };
  });
}

// ---------------- Officer Handlers ----------------

async function handleGetCohortOverview(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  return db.withTenant(tid, async (tx) => {
    const m = await metrics(tx, null);
    const openAppeals = Number((await one<{ n: number }>(tx, "select count(*) n from appeals where status='open'"))?.n ?? 0);
    const hm = await heatmapSql(tx, null, HEAT_SKILLS);
    const allCells = hm.cells["All"] ?? {};
    const topWeakSkills = Object.entries(allCells)
      .filter(([, cell]) => cell.n > 0 && cell.weak >= 0)
      .sort((a, b) => b[1].weak - a[1].weak)
      .slice(0, 5)
      .map(([skill, cell]) => ({ skill, name: skillName(skill), unverifiedPct: cell.weak, studentsNeeding: cell.n }));

    await audit(tx, tid, actorOf(identity), "copilot.cohort_overview", "cohort", "2027", {});

    return {
      metrics: m,
      openAppeals,
      topWeakSkills,
      branchHeatmap: hm.cells,
    };
  });
}

async function handleGetPendingGovernanceItems(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  return db.withTenant(tid, async (tx) => {
    const pendingAttestations = await rows<{ id: number; student_name: string; branch: string; title: string; type: string; observed_at: string }>(
      tx,
      `select e.id, s.name student_name, s.branch, e.title, e.type, e.observed_at
       from evidence e join students s on s.id = e.student_id
       where e.source = 'Submitted by student' and coalesce(e.details->>'reviewStatus','pending') = 'pending'
       order by e.observed_at asc limit 15`,
    );
    const queuedProposals = await rows<{ id: number; agent: string; kind: string; summary: string; affects_candidacy: boolean; created_at: string }>(
      tx,
      "select id, agent, kind, summary, affects_candidacy, created_at from agent_actions where status='proposed' order by created_at desc limit 15",
    );

    const dims = ["gender", "category", "branch"] as const;
    const checks = [
      { label: "Shortlisting (completed drives)", outcome: "shortlisted" as const, pending: false },
      { label: "Offers (completed drives)", outcome: "offered" as const, pending: false },
      { label: "Proposed shortlist awaiting approval", outcome: "shortlisted" as const, pending: true },
    ];
    const fairnessAlerts: { section: string; dimension: string; group: string; impactRatio: number; n: number; selected: number; status: "flag" | "watch" }[] = [];
    for (const c of checks) {
      for (const dim of dims) {
        const groups = await fairnessGroups(tx, dim, c.outcome, c.pending);
        for (const stat of impactRatiosFromCounts(groups)) {
          if (stat.flagged || stat.watch) {
            fairnessAlerts.push({
              section: c.label,
              dimension: dim,
              group: stat.group,
              impactRatio: stat.impactRatio,
              n: stat.n,
              selected: stat.selected,
              status: stat.flagged ? "flag" : "watch",
            });
          }
        }
      }
    }

    await audit(tx, tid, actorOf(identity), "copilot.governance_items", "governance", null, {
      pendingAttestations: pendingAttestations.length,
      queuedProposals: queuedProposals.length,
      fairnessAlerts: fairnessAlerts.length,
    });

    return { pendingAttestations, queuedProposals, fairnessAlerts };
  });
}

async function handleDraftRecruiterOutreachOrParseReply(identity: CopilotIdentity, args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const mode = args.mode === "parse_reply" ? "parse_reply" : "draft_outreach";
  const companyName = String(args.companyName ?? "").trim().slice(0, 100);
  const replyText = String(args.replyText ?? "").trim().slice(0, 3000);

  return db.withTenant(tid, async (tx) => {
    await audit(tx, tid, actorOf(identity), "copilot.outreach_draft", "mail_outbox", null, { mode, companyName });
    if (mode === "parse_reply") {
      if (replyText.length < 10) return { error: "Paste the recruiter's reply text to parse." };
      try {
        const parsed = parseRecruiterReplyFallback(replyText, companyName || "Recruiter");
        return {
          mode: "parse_reply",
          draftOnly: true,
          proposal: {
            companyName: parsed.companyName,
            role: parsed.role,
            roleName: ROLE_BY_ID[parsed.role]?.name ?? parsed.role,
            capacity: parsed.capacity,
            rounds: parsed.rounds,
            preferredDates: parsed.preferredDates.map((d) => d.toISOString()),
            extractedSkills: extractSkills(replyText).map((id) => ({ id, name: skillName(id) })),
          },
          note: "Read-only parsed draft. Submit through Company Outreach / Approvals to create a drive.",
        };
      } catch (e) {
        return { error: e instanceof Error ? e.message : "Could not parse recruiter reply." };
      }
    }

    const template = await one<{ subject: string; body: string }>(tx, "select subject, body from mail_templates limit 1");
    const targetCompany = companyName || "Partner Engineering Team";
    const subject = template?.subject ?? `Campus Placement Invitation — ${identity.tenantName ?? "Proofline"}`;
    const body = (template?.body ?? "Dear {{company}} team,\n\nWe invite you to our upcoming campus placement drive.").replaceAll("{{company}}", targetCompany);
    return {
      mode: "draft_outreach",
      draftOnly: true,
      subject,
      body,
    };
  });
}

// ---------------- Department Head Handlers ----------------

async function handleGetDepartmentReadiness(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const dept = identity.department;
  if (!dept) return { error: "No department assigned to this department head account." };

  return db.withTenant(tid, async (tx) => {
    const m = await metrics(tx, dept);
    const hm = await heatmapSql(tx, dept, HEAT_SKILLS);
    const deptCells = hm.cells[dept] ?? {};
    const weakSkills = Object.entries(deptCells)
      .filter(([, cell]) => cell.n > 0 && cell.weak >= 0)
      .sort((a, b) => b[1].weak - a[1].weak)
      .map(([skill, cell]) => ({ skill, name: skillName(skill), unverifiedPct: cell.weak, studentsNeeding: cell.n }));

    await audit(tx, tid, actorOf(identity), "copilot.dept_readiness", "department", dept, {});

    return {
      department: dept,
      metrics: m,
      unplacedStudents: Math.max(0, m.students - m.placed),
      weakSkills,
      workshopRecommendation: weakSkills[0]
        ? `Prioritize a ${weakSkills[0].name} hands-on workshop (${weakSkills[0].unverifiedPct}% of ${dept} students needing it are not yet verified).`
        : "All tracked skills in the department are well covered.",
    };
  });
}

async function handleGetDepartmentPendingAttestations(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  const tid = requireTenant(identity);
  const dept = identity.department;
  if (!dept) return { error: "No department assigned to this department head account." };

  return db.withTenant(tid, async (tx) => {
    const items = await rows<{ id: number; student_name: string; roll: string; title: string; type: string; observed_at: string; skills: { skill: string }[] }>(
      tx,
      `select e.id, s.name student_name, s.roll, e.title, e.type, e.observed_at, e.skills
       from evidence e join students s on s.id = e.student_id
       where e.source = 'Submitted by student'
         and coalesce(e.details->>'reviewStatus','pending') = 'pending'
         and s.branch = $1
       order by e.observed_at asc limit 20`,
      [dept],
    );

    await audit(tx, tid, actorOf(identity), "copilot.dept_attestations", "evidence", dept, { count: items.length });

    return {
      department: dept,
      count: items.length,
      pendingSubmissions: items.map((item) => ({
        id: item.id,
        studentName: item.student_name,
        roll: item.roll,
        title: item.title,
        type: item.type,
        observedAt: item.observed_at,
        skills: (item.skills ?? []).map((s) => skillName(s.skill)),
      })),
    };
  });
}

// ---------------- University Admin Handler ----------------

async function handleGetUniversityCrossCollegeSummary(identity: CopilotIdentity, _args: Record<string, unknown>, db: CopilotDbRunner) {
  if (!identity.universityId) return { error: "No university scope linked to this account." };
  const colleges = await db.withSystem((tx) =>
    rows<{ id: string; name: string; city: string }>(
      tx,
      "select id, name, city from tenants where university_id=$1 order by name",
      [identity.universityId],
    ),
  );

  const perCollege: {
    collegeId: string;
    collegeName: string;
    city: string;
    students: number;
    placed: number;
    placementRate: number;
    verifiedCoverage: number;
    gapClosure: number;
    shortlistToOffer: number;
    timeToShortlist: number;
    recruiterEngagement: number;
  }[] = [];
  for (const c of colleges) {
    const m = await db.withTenant(c.id, async (tx) => {
      const res = await metrics(tx);
      await audit(tx, c.id, actorOf(identity), "copilot.uni_summary", "tenant", c.id, {});
      return res;
    });
    perCollege.push({
      collegeId: c.id,
      collegeName: c.name,
      city: c.city,
      students: m.students,
      placed: m.placed,
      placementRate: m.placementRate,
      verifiedCoverage: m.verifiedCoverage,
      gapClosure: m.gapClosure,
      shortlistToOffer: m.shortlistToOffer,
      timeToShortlist: m.timeToShortlist,
      recruiterEngagement: m.recruiterEngagement,
    });
  }

  const totalStudents = perCollege.reduce((sum, c) => sum + c.students, 0);
  const totalPlaced = perCollege.reduce((sum, c) => sum + c.placed, 0);
  const weighted = (key: "verifiedCoverage" | "gapClosure" | "shortlistToOffer") =>
    totalStudents ? Math.round(perCollege.reduce((sum, c) => sum + c[key] * c.students, 0) / totalStudents) : 0;

  return {
    collegesLive: perCollege.length,
    universityTotals: {
      totalStudents,
      totalPlaced,
      overallPlacementRate: totalStudents ? Math.round((totalPlaced / totalStudents) * 100) : 0,
      weightedVerifiedCoverage: weighted("verifiedCoverage"),
      weightedGapClosure: weighted("gapClosure"),
      weightedShortlistToOffer: weighted("shortlistToOffer"),
    },
    colleges: perCollege,
  };
}

// ---------------- Role-Scoped Registry ----------------

const ROLE_SPECS: Record<Role, RoleCopilotSpec> = {
  student: {
    systemInstruction: `You are Proofline AI, a supportive, sharp placement coach, technical mock interviewer, and plain-language rule explainer for a college student.
Rules:
- Ground every claim about the student's skills, role readiness, drive eligibility, or mock scores in your tool outputs.
- Conduct mock interviews one focused question at a time, then grade the student's answer constructively with concrete feedback.
- Explain why skills are Claimed/Observed/Evidence-linked/Verified/Expired and how to reach Verified.
- Explain failed drive eligibility rules in plain language and help draft appeal explanations when appropriate.
- Never leak hidden test cases or solutions.
- Human-in-the-loop: you cannot attest skills, override eligibility, or submit forms on the student's behalf.
- DPDP minor protection: if isMinor is true in tool outputs, NEVER mention behavioral tracking signals, engagement scores, or risk scores.`,
    declarations: [
      {
        name: "get_my_skill_graph",
        description: "Fetches the authenticated student's skill states (Claimed, Observed, Evidence-linked, Verified, Expired), confidence scores, expiry dates, and plain-language reasons.",
      },
      {
        name: "get_my_role_gap_and_path",
        description: "Fetches the student's target role readiness, missing/unverified skills, live market demand trends, and current learning-path tasks.",
      },
      {
        name: "get_my_drive_eligibility",
        description: "Fetches upcoming placement drives, pass/fail rule breakdowns, failure reasons, application stages, and appeal statuses.",
      },
      {
        name: "get_latest_mock_report",
        description: "Fetches the student's latest Mock Drive report across Round 1 (Aptitude), Round 2 (Coding/SQL), and Round 3 (Interview), plus weak topics.",
      },
    ],
    handlers: {
      get_my_skill_graph: handleGetMySkillGraph,
      get_my_role_gap_and_path: handleGetMyRoleGapAndPath,
      get_my_drive_eligibility: handleGetMyDriveEligibility,
      get_latest_mock_report: handleGetLatestMockReport,
    },
  },
  recruiter: {
    systemInstruction: `You are Proofline AI, a precise, evidence-first talent discovery assistant for an approved recruiter.
Rules:
- Only present candidates returned by your tools (who have active recruiter-visibility consent and Verified skills).
- Never invent or infer unverified claims, hidden ranking scores, gender, or category attributes.
- Always list candidates alphabetically as returned and cite concrete evidence reason codes (repos, assessments, mentor sign-offs).`,
    declarations: [
      {
        name: "search_verified_candidates",
        description: "Filters consenting students who hold Verified status on all requested taxonomy skills, optionally filtered by branch and minimum CGPA. Returns alphabetical results with evidence reason codes and zero gender/category attributes.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            skills: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Taxonomy skill IDs (e.g. python, sql, dsa, react, docker)." },
            branch: { type: Type.STRING, description: "Optional branch filter (e.g. CSE, IT, ENTC, MECH)." },
            minCgpa: { type: Type.NUMBER, description: "Optional minimum CGPA (0-10)." },
          },
          required: ["skills"],
        },
      },
      {
        name: "parse_jd_requirements",
        description: "Maps a pasted raw job description onto Proofline's 29 ESCO/O*NET/NSQF skills and suggests drive round structures.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            jobDescription: { type: Type.STRING, description: "Raw job description text." },
          },
          required: ["jobDescription"],
        },
      },
      {
        name: "summarize_candidate_evidence",
        description: "Generates a factual, evidence-cited summary for a single consenting, verified student ID.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            studentId: { type: Type.STRING, description: "The student ID returned from candidate search." },
          },
          required: ["studentId"],
        },
      },
    ],
    handlers: {
      search_verified_candidates: handleSearchVerifiedCandidates,
      parse_jd_requirements: handleParseJdRequirements,
      summarize_candidate_evidence: handleSummarizeCandidateEvidence,
    },
  },
  officer: {
    systemInstruction: `You are Proofline AI, a high-leverage campus placement operations, governance, and compliance copilot for a T&P Officer.
Rules:
- Ground all cohort numbers, fairness watches/flags, and pending items in tool outputs.
- Human-in-the-loop: you may summarize, draft outreach emails, and parse recruiter replies into read-only proposals, but you NEVER autonomously create drives, approve shortlists, attest skills, or confirm risk flags.`,
    declarations: [
      {
        name: "get_cohort_overview",
        description: "Returns Placement Rate, Verified Skill Coverage, Skill-Gap Closure, Shortlist-to-Offer Ratio, Time-to-Shortlist, open appeals, and branch-by-skill weak spots.",
      },
      {
        name: "get_pending_governance_items",
        description: "Lists pending evidence attestations, queued agent proposals, and active Four-Fifths (0.8) fairness watches and flags.",
      },
      {
        name: "draft_recruiter_outreach_or_parse_reply",
        description: "Drafts an invitation email from the tenant template or parses a pasted recruiter reply into a read-only drive/slot proposal.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            mode: { type: Type.STRING, description: "'draft_outreach' or 'parse_reply'" },
            companyName: { type: Type.STRING, description: "Target company name." },
            replyText: { type: Type.STRING, description: "Pasted recruiter email reply (for parse_reply mode)." },
          },
          required: ["mode"],
        },
      },
    ],
    handlers: {
      get_cohort_overview: handleGetCohortOverview,
      get_pending_governance_items: handleGetPendingGovernanceItems,
      draft_recruiter_outreach_or_parse_reply: handleDraftRecruiterOutreachOrParseReply,
    },
  },
  dept_head: {
    systemInstruction: `You are Proofline AI, a department readiness strategist and attestation triage assistant for a Department Head.
Rules:
- Stay strictly within your department's scope.
- Recommend workshops based on verified skill gaps and help triage pending lab/project submissions without autonomously attesting them.`,
    declarations: [
      {
        name: "get_department_readiness",
        description: "Returns department-scoped skill gaps, unplaced student counts, placement metrics, and workshop recommendations.",
      },
      {
        name: "get_department_pending_attestations",
        description: "Lists pending lab, hackathon, and project submissions awaiting faculty review in this department.",
      },
    ],
    handlers: {
      get_department_readiness: handleGetDepartmentReadiness,
      get_department_pending_attestations: handleGetDepartmentPendingAttestations,
    },
  },
  uni_admin: {
    systemInstruction: `You are Proofline AI, an executive cross-campus outcomes and accreditation analyst for a University Administrator.
Rules:
- Strictly aggregate college-level metrics only. Never reference or attempt to access individual student names, IDs, or tenant-level PII.
- Focus on NAAC/NIRF readiness, cross-college placement rates, verified skill coverage, and gap closure.`,
    declarations: [
      {
        name: "get_university_cross_college_summary",
        description: "Returns aggregate college-by-college placement rates, verified skill coverage, gap closure, and NAAC/NIRF readiness metrics.",
      },
    ],
    handlers: {
      get_university_cross_college_summary: handleGetUniversityCrossCollegeSummary,
    },
  },
};

export function toolsForRole(role: Role): string[] {
  return Object.keys(ROLE_SPECS[role].handlers);
}

export function declarationsForRole(role: Role): FunctionDeclaration[] {
  return ROLE_SPECS[role].declarations;
}

export function systemInstructionForRole(role: Role): string {
  return ROLE_SPECS[role].systemInstruction;
}

export async function executeRoleTool(
  identity: CopilotIdentity,
  toolName: string,
  args: Record<string, unknown> = {},
  db: CopilotDbRunner = DEFAULT_DB,
): Promise<Record<string, unknown>> {
  const spec = ROLE_SPECS[identity.role];
  if (!spec || !Object.prototype.hasOwnProperty.call(spec.handlers, toolName)) {
    return { error: `Unauthorized tool "${toolName}" for role "${identity.role}".` };
  }
  return spec.handlers[toolName](identity, args, db);
}

export async function buildFallbackResponse(
  identity: CopilotIdentity,
  lastUserMessage: string,
  db: CopilotDbRunner = DEFAULT_DB,
): Promise<{ reply: string; toolsUsed: string[] }> {
  const q = lastUserMessage.toLowerCase();

  if (identity.role === "student") {
    if (/eligib|drive|appeal/.test(q)) {
      const data = await executeRoleTool(identity, "get_my_drive_eligibility", {}, db);
      const drives = (data.drives as { company: string; title: string; eligible: boolean; official: boolean; ruleBreakdown: { rule: string; pass: boolean }[] }[] | undefined) ?? [];
      const summary = drives.slice(0, 4).map((d) => {
        const failed = d.ruleBreakdown.filter((r) => !r.pass).map((r) => r.rule);
        return `- ${d.company} (${d.title}): ${d.eligible ? "Eligible" : `Not eligible (${failed.join("; ") || "criteria unmet"})`}`;
      });
      return {
        reply: summary.length
          ? `Here is your current drive eligibility summary:\n${summary.join("\n")}\n\nNote: Live Gemini coaching is offline (no GEMINI_API_KEY configured), so this is a direct database summary.`
          : "No upcoming drives matched your batch yet.",
        toolsUsed: ["get_my_drive_eligibility"],
      };
    }
    if (/mock|interview|score|round/.test(q)) {
      const data = await executeRoleTool(identity, "get_latest_mock_report", {}, db);
      const attempt = data.attempt as { role: string; totalPct: number | null; weakTopics: { name: string }[] } | null;
      return {
        reply: attempt
          ? `Latest Mock Drive (${attempt.role}): overall ${attempt.totalPct ?? "in progress"}%. Weak topics: ${attempt.weakTopics.map((t) => t.name).join(", ") || "none flagged"}.`
          : "You haven't completed a mock drive yet. Start one under Mock drive to get a baseline report.",
        toolsUsed: ["get_latest_mock_report"],
      };
    }
    const [skillData, gapData] = await Promise.all([
      executeRoleTool(identity, "get_my_skill_graph", {}, db),
      executeRoleTool(identity, "get_my_role_gap_and_path", {}, db),
    ]);
    const skills = (skillData.skills as { name: string; state: string }[] | undefined) ?? [];
    const verified = skills.filter((s) => s.state === "verified").map((s) => s.name);
    const gaps = ((gapData.missingOrUnverifiedSkills as { name: string; currentState: string }[] | undefined) ?? []).slice(0, 4);
    return {
      reply: [
        `Target role: ${String(gapData.targetRole ?? "Unset")} (${String(gapData.readinessPct ?? 0)}% readiness).`,
        `Verified skills (${verified.length}): ${verified.join(", ") || "none yet"}.`,
        gaps.length ? `Top skills to verify next: ${gaps.map((g) => `${g.name} (${g.currentState})`).join(", ")}.` : "All core target skills are verified!",
      ].join("\n"),
      toolsUsed: ["get_my_skill_graph", "get_my_role_gap_and_path"],
    };
  }

  if (identity.role === "recruiter") {
    if (/jd|job description|extract|parse/.test(q)) {
      const data = await executeRoleTool(identity, "parse_jd_requirements", { jobDescription: lastUserMessage }, db);
      if (data.error) return { reply: String(data.error), toolsUsed: ["parse_jd_requirements"] };
      const matched = (data.matchedSkills as { name: string }[] | undefined) ?? [];
      return {
        reply: `Extracted ${matched.length} taxonomy skill(s): ${matched.map((s) => s.name).join(", ") || "none matched"}.`,
        toolsUsed: ["parse_jd_requirements"],
      };
    }
    const extracted = extractSkills(lastUserMessage);
    const searchSkills = extracted.length ? extracted : ["python", "sql"];
    const data = await executeRoleTool(identity, "search_verified_candidates", { skills: searchSkills }, db);
    if (data.error) return { reply: String(data.error), toolsUsed: ["search_verified_candidates"] };
    const candidates = (data.candidates as { name: string; branch: string; cgpa: number }[] | undefined) ?? [];
    return {
      reply: candidates.length
        ? `Found ${candidates.length} consenting, verified candidate(s) for ${searchSkills.map(skillName).join(" + ")} (alphabetical):\n${candidates.slice(0, 8).map((c) => `- ${c.name} (${c.branch}, CGPA ${c.cgpa})`).join("\n")}`
        : `No consenting candidates hold Verified status in all of: ${searchSkills.map(skillName).join(" + ")}.`,
      toolsUsed: ["search_verified_candidates"],
    };
  }

  if (identity.role === "officer") {
    const [overview, gov] = await Promise.all([
      executeRoleTool(identity, "get_cohort_overview", {}, db),
      executeRoleTool(identity, "get_pending_governance_items", {}, db),
    ]);
    const m = overview.metrics as { students: number; placementRate: number; verifiedCoverage: number; gapClosure: number };
    const weak = (overview.topWeakSkills as { name: string; unverifiedPct: number }[] | undefined) ?? [];
    const pendingAtt = (gov.pendingAttestations as unknown[] | undefined)?.length ?? 0;
    const proposals = (gov.queuedProposals as unknown[] | undefined)?.length ?? 0;
    const fairness = (gov.fairnessAlerts as unknown[] | undefined)?.length ?? 0;
    return {
      reply: [
        `Cohort overview (${m.students} students): ${m.placementRate}% placement rate, ${m.verifiedCoverage}% verified skill coverage, ${m.gapClosure}% gap closure.`,
        `Top weak skills: ${weak.slice(0, 3).map((w) => `${w.name} (${w.unverifiedPct}% unverified)`).join(", ") || "none"}.`,
        `Pending governance: ${pendingAtt} attestation(s), ${proposals} agent proposal(s), ${fairness} Four-Fifths watch/flag item(s).`,
      ].join("\n"),
      toolsUsed: ["get_cohort_overview", "get_pending_governance_items"],
    };
  }

  if (identity.role === "dept_head") {
    const [readiness, att] = await Promise.all([
      executeRoleTool(identity, "get_department_readiness", {}, db),
      executeRoleTool(identity, "get_department_pending_attestations", {}, db),
    ]);
    const m = readiness.metrics as { students: number; placementRate: number; verifiedCoverage: number } | undefined;
    return {
      reply: [
        `${identity.department ?? "Department"} readiness (${m?.students ?? 0} students): ${m?.placementRate ?? 0}% placed, ${m?.verifiedCoverage ?? 0}% verified coverage.`,
        String(readiness.workshopRecommendation ?? ""),
        `Pending department attestations: ${String(att.count ?? 0)}.`,
      ].filter(Boolean).join("\n"),
      toolsUsed: ["get_department_readiness", "get_department_pending_attestations"],
    };
  }

  const uni = await executeRoleTool(identity, "get_university_cross_college_summary", {}, db);
  const totals = uni.universityTotals as { totalStudents: number; overallPlacementRate: number; weightedVerifiedCoverage: number; weightedGapClosure: number } | undefined;
  const colleges = (uni.colleges as { collegeName: string; placementRate: number; verifiedCoverage: number }[] | undefined) ?? [];
  return {
    reply: [
      `University aggregate (${colleges.length} colleges, ${totals?.totalStudents ?? 0} students): ${totals?.overallPlacementRate ?? 0}% placed, ${totals?.weightedVerifiedCoverage ?? 0}% verified skill coverage, ${totals?.weightedGapClosure ?? 0}% gap closure.`,
      ...colleges.map((c) => `- ${c.collegeName}: ${c.placementRate}% placed, ${c.verifiedCoverage}% verified coverage`),
    ].join("\n"),
    toolsUsed: ["get_university_cross_college_summary"],
  };
}
