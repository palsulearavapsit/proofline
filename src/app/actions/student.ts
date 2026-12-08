"use server";
import { createHash, randomUUID } from "node:crypto";
import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { audit } from "@/lib/audit";
import { actorOf, requireRole } from "@/lib/auth";
import { one, rows, withTenant, type Tx } from "@/lib/db";
import { roleGap } from "@/lib/engine/gap";
import { buildPath, type PathItem } from "@/lib/engine/learning";
import { buildReport, CODING_BANK, pickAptitudeSet, pickMachineSet, scoreAnswer } from "@/lib/engine/mock";
import { SQL_MACHINE_PROBLEMS } from "@/lib/engine/sql";
import { gradeSqlSolution } from "@/lib/engine/sql-grader";
import { createDefenseChallenge, defenseTransition } from "@/lib/engine/defense";
import { evaluate } from "@/lib/engine/eligibility";
import { runTests } from "@/lib/sandbox";
import { ingestGithub, ingestLeetcode, type NewEvidence } from "@/lib/services/ingest";
import { consentOf, getStudent, invalidateProfileCache, isMinor, recompute, skillStates } from "@/lib/services/profile";
import { snapshotFor } from "@/lib/services/drives";
import { ROLE_BY_ID, SKILL_BY_ID } from "@/lib/taxonomy";

async function me() {
  const u = await requireRole("student");
  if (!u.student_id) redirect("/");
  return { u, sid: u.student_id, tid: u.tenant_id, actor: actorOf(u) };
}
const back = (path: string, msg: string): never => redirect(`${path}?msg=${encodeURIComponent(msg)}`);
const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;
const safeBackPath = (value: string | null, fallback: string) =>
  value && /^\/(?!\/)/.test(value) && !/[\\\r\n]/.test(value) ? value : fallback;

async function insertEvidence(tx: Tx, tid: string, sid: string, e: NewEvidence | (Omit<NewEvidence, "type" | "url"> & { type: string; url: string | null })) {
  await tx.query("insert into evidence (tenant_id, student_id, type, source, title, url, details, skills, observed_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [tid, sid, e.type, e.source, e.title, e.url, JSON.stringify(e.details), JSON.stringify(e.skills), e.observed_at]);
}

async function hasActiveSubmission(tx: Tx, sid: string, title: string, url: string | null): Promise<boolean> {
  const existing = await one<{ id: number }>(tx, `select id from evidence
    where student_id=$1 and source='Submitted by student'
      and coalesce(details->>'reviewStatus','pending') in ('pending','attested')
      and (lower(trim(title))=lower(trim($2)) or ($3::text is not null and url=$3))
    limit 1`, [sid, title, url]);
  return Boolean(existing);
}

export async function claimSkill(form: FormData) {
  const { sid, tid, actor } = await me();
  const skill = String(form.get("skill"));
  if (!SKILL_BY_ID[skill]) back("/student/profile", "!Pick a skill from the list");
  await withTenant(tid, async (tx) => {
    await tx.query("update students set claims = (select jsonb_agg(distinct x) from jsonb_array_elements(claims || $2::jsonb) x) where id=$1", [sid, JSON.stringify([skill])]);
    await audit(tx, tid, actor, "profile.claim_added", "student", sid, { skill });
    await recompute(tx, tid, sid, "profiling-agent");
  });
  back("/student/profile", `Added ${SKILL_BY_ID[skill].name} as Claimed. Add evidence to move it up the ladder.`);
}

export async function addEvidence(form: FormData) {
  const { sid, tid, actor } = await me();
  const type = String(form.get("type"));
  const title = String(form.get("title") ?? "").trim().slice(0, 140);
  const url = String(form.get("url") ?? "").trim();
  const skill = String(form.get("skill"));
  const date = String(form.get("date") ?? "");
  if (!["certificate", "lab", "competition", "project"].includes(type)) back("/student/profile", "!Choose an evidence type");
  if (title.length < 3) back("/student/profile", "!Give the evidence a title");
  if (!SKILL_BY_ID[skill]) back("/student/profile", "!Choose the skill this evidence shows");
  if (url && !/^https:\/\/[^\s]+$/.test(url)) back("/student/profile", "!Links must start with https://");
  const at = date && !isNaN(Date.parse(date)) && Date.parse(date) <= Date.now() ? new Date(date).toISOString() : new Date().toISOString();
  await withTenant(tid, async (tx) => {
    if (await hasActiveSubmission(tx, sid, title, url || null)) {
      back("/student/profile", "!A pending or attested submission already uses this title or URL");
    }
    await insertEvidence(tx, tid, sid, { type, source: "Submitted by student", title, url: url || null, details: {}, skills: [{ skill, strength: 0.6 }], observed_at: at });
    await audit(tx, tid, actor, "evidence.submitted", "student", sid, { type, title, skill });
    await recompute(tx, tid, sid, "profiling-agent");
  });
  back("/student/profile", `Added "${title}". It links to ${SKILL_BY_ID[skill].name}; a mentor sign-off or test score will verify it.`);
}

export async function submitNonRepoEvidence(form: FormData) {
  const { sid, tid, actor } = await me();
  const type = String(form.get("type"));
  const title = String(form.get("title") ?? "").trim().slice(0, 140);
  const description = String(form.get("description") ?? "").trim().slice(0, 3000);
  const artifactReference = String(form.get("artifactReference") ?? "").trim().slice(0, 500);
  const skills = form.getAll("skills").map(String);
  if (!["certificate", "lab", "competition", "project"].includes(type)) back("/student", "!Choose a supported evidence type");
  if (title.length < 3 || description.length < 10) back("/student", "!Add a title and a short description of the evidence");
  if (!skills.length || skills.some((skill) => !SKILL_BY_ID[skill]) || new Set(skills).size !== skills.length) back("/student", "!Choose at least one valid skill");
  if (/^https?:\/\//i.test(artifactReference) && !/^https:\/\/[^\s]+$/i.test(artifactReference)) back("/student", "!Artifact links must use https://");
  await withTenant(tid, async (tx) => {
    const url = /^https:\/\/[^\s]+$/i.test(artifactReference) ? artifactReference : null;
    if (await hasActiveSubmission(tx, sid, title, url)) {
      back("/student", "!A pending or attested submission already uses this title or URL");
    }
    await insertEvidence(tx, tid, sid, {
      type, source: "Submitted by student", title,
      url,
      details: { description, artifactReference, reviewStatus: "pending", submittedBy: sid },
      skills: skills.map((skill) => ({ skill, strength: 0.6 })),
      observed_at: new Date().toISOString(),
    });
    await audit(tx, tid, actor, "evidence.submitted", "student", sid, { type, title, skills, reviewStatus: "pending" });
    await recompute(tx, tid, sid, "profiling-agent");
  });
  revalidatePath("/student");
  back("/student", `Submitted "${title}" for faculty or mentor attestation.`);
}

async function guardIngest(tx: Tx, sid: string, purpose: string): Promise<string | null> {
  const s = await getStudent(tx, sid);
  if (s && isMinor(s.dob) && !s.parental_consent) return "You're under 18, so a parent or guardian must consent before we read your accounts. Ask your T&P office to record it.";
  if (!(await consentOf(tx, sid, purpose))) return "Turn on this data source in Privacy & consent first.";
  return null;
}

export async function linkGithub(form: FormData) {
  const { sid, tid, actor } = await me();
  const username = String(form.get("username") ?? "").trim();
  const blocked = await withTenant(tid, (tx) => guardIngest(tx, sid, "github_ingest"));
  if (blocked) back("/student/profile", `!${blocked}`);
  const student = await withTenant(tid, (tx) => getStudent(tx, sid));
  if (!student) return back("/student/profile", "!Your student record could not be found. Contact your placement office.");
  let ev: NewEvidence[] = [];
  try { ev = await ingestGithub(username, student.email); } catch (e) { unstable_rethrow(e); back("/student/profile", `!${errMsg(e)}`); }
  const res = await withTenant(tid, async (tx) => {
    await tx.query("update students set github=$2 where id=$1", [sid, username]);
    await tx.query(
      `delete from evidence where student_id=$1 and source='Live repo defense'
       and details->>'defenseRunId' in (
         select r.id from repo_defense_runs r
         join evidence source_evidence on source_evidence.id=r.evidence_id
         where r.student_id=$1 and source_evidence.source='GitHub'
       )`,
      [sid],
    );
    await tx.query("delete from evidence where student_id=$1 and source='GitHub'", [sid]);
    for (const e of ev) await insertEvidence(tx, tid, sid, e);
    await audit(tx, tid, "ingestion-agent", "evidence.ingested", "student", sid, { source: "GitHub", username, repos: ev.length, scope: "public, read-only", by: actor });
    return recompute(tx, tid, sid, "profiling-agent");
  });
  back("/student/profile", `Read ${ev.length} public repos from GitHub (read-only). ${res.changed} skill state(s) changed.`);
}

export interface DefenseChallenge {
  id: string;
  skill: string;
  title: string;
  prompt: string;
  starter: string;
  sourceSnippet: string;
  sourcePath: string;
  expiresAt: string;
}

export async function startRepoDefense(skill: string, evidenceId: number): Promise<DefenseChallenge> {
  const { sid, tid } = await me();
  if (!SKILL_BY_ID[skill] || !validId(evidenceId)) throw new Error("Choose a valid skill and repository.");
  return withTenant(tid, async (tx) => {
    const skillRow = await one<{ state: string; evidence_ids: number[] }>(
      tx, "select state, evidence_ids from student_skills where student_id=$1 and skill=$2", [sid, skill],
    );
    if (!skillRow || !skillRow.evidence_ids.includes(evidenceId)) throw new Error("This repository is not linked to that skill.");
    const evidence = await one<{ id: number; title: string; details: Record<string, unknown>; skills: { skill: string }[] }>(
      tx, "select id, title, details, skills from evidence where id=$1 and student_id=$2 and source='GitHub' and type='repo'",
      [evidenceId, sid],
    );
    if (!evidence || !evidence.skills.some((item) => item.skill === skill)) throw new Error("GitHub repository evidence not found.");
    const coherence = evidence.details.coherence as { coherent?: boolean; singleCommitDump?: boolean; zeroHistoryFork?: boolean } | undefined;
    const flagged = skillRow.state !== "verified" &&
      (coherence?.coherent === false || coherence?.singleCommitDump === true || coherence?.zeroHistoryFork === true);
    if (skillRow.state !== "evidence_linked" && !flagged) throw new Error("Live repo defense is available for evidence-linked or flagged skills.");

    const id = randomUUID();
    const startedAt = new Date();
    const expiresAt = new Date(startedAt.getTime() + 2 * 60_000);
    const challenge = createDefenseChallenge(evidence.details, skill);
    await tx.query(
      "insert into repo_defense_runs (id, tenant_id, student_id, skill, evidence_id, challenge, status, started_at, expires_at) values ($1,$2,$3,$4,$5,$6,'pending',$7,$8)",
      [id, tid, sid, skill, evidenceId, JSON.stringify(challenge), startedAt.toISOString(), expiresAt.toISOString()],
    );
    return {
      id, skill, title: challenge.title, prompt: challenge.prompt, starter: challenge.starter,
      sourceSnippet: challenge.sourceSnippet, sourcePath: challenge.sourcePath, expiresAt: expiresAt.toISOString(),
    };
  });
}

export async function submitRepoDefense(runId: string, code: string): Promise<{ status: "passed" | "failed" | "expired"; passed: number; total: number; error?: string }> {
  const { sid, tid, actor } = await me();
  if (!/^[\da-f-]{36}$/i.test(runId)) return { status: "failed", passed: 0, total: 0, error: "Invalid defense run." };
  if (typeof code !== "string" || code.length > 20_000) return { status: "failed", passed: 0, total: 0, error: "Keep your submission under 20,000 characters." };
  const run = await withTenant(tid, (tx) => one<{
    id: string; skill: string; evidence_id: number; status: string; challenge: {
      tests: { input: unknown[]; expected: unknown }[];
    }; expires_at: string | Date;
  }>(tx, "select id, skill, evidence_id, status, challenge, expires_at from repo_defense_runs where id=$1 and student_id=$2", [runId, sid]));
  if (!run) return { status: "failed", passed: 0, total: 0, error: "Defense run not found." };
  if (run.status !== "pending") return { status: "failed", passed: 0, total: run.challenge.tests.length, error: "This defense run has already been submitted." };
  if (new Date(run.expires_at).getTime() <= Date.now()) {
    await withTenant(tid, (tx) => tx.query("update repo_defense_runs set status='expired' where id=$1 and student_id=$2 and status='pending'", [runId, sid]));
    return { status: "expired", passed: 0, total: run.challenge.tests.length, error: "The two-minute challenge window has ended." };
  }

  const result = await runTests(code, run.challenge.tests);
  const transition = defenseTransition(result.passed, result.total);
  const codeHash = createHash("sha256").update(code).digest("hex");
  const completed = await withTenant(tid, async (tx) => {
    const updated = await one<{ id: string }>(
      tx,
      `update repo_defense_runs set status=$3, completed_at=now(), passed=$4, total=$5, code_hash=$6
       where id=$1 and student_id=$2 and status='pending' and expires_at > now() returning id`,
      [runId, sid, transition.status, result.passed, result.total, codeHash],
    );
    if (!updated) return { status: "failed" as const, passed: 0, total: run.challenge.tests.length, error: "This challenge expired or was already submitted." };
    if (transition.status === "passed") {
      await insertEvidence(tx, tid, sid, {
        type: "assessment", source: "Live repo defense", title: `Live repo defense: ${run.skill}`, url: null,
        details: { scorePct: 100, defenseRunId: runId, expiresAt: transition.expiresAt },
        skills: [{ skill: run.skill, strength: 1 }],
        observed_at: transition.verifiedAt!,
      });
      await recompute(tx, tid, sid, "profiling-agent");
    }
    await audit(
      tx, tid, actor, `repo_defense.${transition.status}`, "repo_defense_run", runId,
      { skill: run.skill, evidenceId: run.evidence_id, passed: result.passed, total: result.total, codeHash },
    );
    return { status: transition.status, passed: result.passed, total: result.total, error: result.error };
  });
  revalidatePath("/student");
  revalidatePath("/student/profile");
  return completed;
}

export async function linkLeetcode(form: FormData) {
  const { sid, tid, actor } = await me();
  const username = String(form.get("username") ?? "").trim();
  const blocked = await withTenant(tid, (tx) => guardIngest(tx, sid, "leetcode_ingest"));
  if (blocked) back("/student/profile", `!${blocked}`);
  let ev: NewEvidence | null = null;
  try { ev = await ingestLeetcode(username); } catch (e) { unstable_rethrow(e); back("/student/profile", `!${errMsg(e)}`); }
  await withTenant(tid, async (tx) => {
    await tx.query("update students set leetcode=$2 where id=$1", [sid, username]);
    await tx.query("delete from evidence where student_id=$1 and type='leetcode'", [sid]);
    await insertEvidence(tx, tid, sid, ev!);
    await audit(tx, tid, "ingestion-agent", "evidence.ingested", "student", sid, { source: "LeetCode", username, by: actor });
    await recompute(tx, tid, sid, "profiling-agent");
  });
  back("/student/profile", `Synced LeetCode: ${String(ev!.details.solved)} problems solved.`);
}

export async function syncAccounts(form: FormData) {
  const { sid, tid, actor } = await me();
  const github = String(form.get("github") ?? "").trim();
  const leetcode = String(form.get("leetcode") ?? "").trim();
  const blocked = await withTenant(tid, (tx) => Promise.all([
    github ? guardIngest(tx, sid, "github_ingest") : Promise.resolve(null),
    leetcode ? guardIngest(tx, sid, "leetcode_ingest") : Promise.resolve(null),
  ]));
  if (blocked.some(Boolean)) back("/student/profile", `!${blocked.find(Boolean)}`);
  const student = await withTenant(tid, (tx) => getStudent(tx, sid));
  if (!student) return back("/student/profile", "!Your student record could not be found.");
  const [ghResult, lcResult] = await Promise.allSettled([
    github ? ingestGithub(github, student.email) : Promise.resolve(null),
    leetcode ? ingestLeetcode(leetcode) : Promise.resolve(null),
  ]);
  await withTenant(tid, async (tx) => {
    if (ghResult.status === "fulfilled" && ghResult.value) {
      await tx.query("update students set github=$2 where id=$1", [sid, github]);
      await tx.query("delete from evidence where student_id=$1 and source='GitHub'", [sid]);
      for (const evidence of ghResult.value) await insertEvidence(tx, tid, sid, evidence);
      await audit(tx, tid, "ingestion-agent", "evidence.ingested", "student", sid, { source: "GitHub", username: github, repos: ghResult.value.length, by: actor });
    }
    if (lcResult.status === "fulfilled" && lcResult.value) {
      await tx.query("update students set leetcode=$2 where id=$1", [sid, leetcode]);
      await tx.query("delete from evidence where student_id=$1 and type='leetcode'", [sid]);
      await insertEvidence(tx, tid, sid, lcResult.value);
      await audit(tx, tid, "ingestion-agent", "evidence.ingested", "student", sid, { source: "LeetCode", username: leetcode, by: actor });
    }
    if (ghResult.status === "fulfilled" || lcResult.status === "fulfilled") await recompute(tx, tid, sid, "profiling-agent");
  });
  const failures = [ghResult, lcResult].filter((result) => result.status === "rejected").length;
  back("/student/profile", failures ? "Source sync completed with one or more failures; existing and seeded evidence was preserved." : "Synced GitHub and LeetCode accounts.");
}

export async function setConsent(form: FormData) {
  const { sid, tid, actor } = await me();
  const purpose = String(form.get("purpose"));
  const granted = form.get("granted") === "true";
  if (!["github_ingest", "leetcode_ingest", "recruiter_visibility", "analytics"].includes(purpose)) back("/student/privacy", "!Unknown purpose");
  let deleted = 0;
  await withTenant(tid, async (tx) => {
    invalidateProfileCache(tid, sid);
    await tx.query("delete from profile_cache where tenant_id=$1 and student_id=$2", [tid, sid]);
    await tx.query("insert into consents (tenant_id, student_id, purpose, granted, changed_at) values ($1,$2,$3,$4,now()) on conflict (student_id, purpose) do update set granted=$4, changed_at=now()", [tid, sid, purpose, granted]);
    if (!granted && (purpose === "github_ingest" || purpose === "leetcode_ingest")) {
      // Purpose limitation: withdrawing consent deletes the data collected under it.
      if (purpose === "github_ingest") {
        const defenses = await rows<{ id: number }>(
          tx,
          `delete from evidence where student_id=$1 and source='Live repo defense'
           and details->>'defenseRunId' in (select id from repo_defense_runs where student_id=$1) returning id`,
          [sid],
        );
        deleted += defenses.length;
      }
      const r = await rows<{ id: number }>(tx, purpose === "github_ingest"
        ? "delete from evidence where student_id=$1 and source like 'GitHub%' returning id"
        : "delete from evidence where student_id=$1 and type='leetcode' returning id", [sid]);
      deleted += r.length;
      if (purpose === "github_ingest") await tx.query("update students set github=null where id=$1", [sid]);
      await recompute(tx, tid, sid, "profiling-agent");
    }
    await audit(tx, tid, actor, granted ? "consent.granted" : "consent.withdrawn", "student", sid, { purpose, evidenceDeleted: deleted });
  });
  back("/student/privacy", granted ? "Consent recorded." : `Consent withdrawn.${deleted ? ` Deleted ${deleted} evidence item(s) collected under it and recomputed your profile.` : ""}`);
}

export async function requestData(form: FormData) {
  const { sid, tid, actor } = await me();
  const kind = String(form.get("kind"));
  if (!["erasure", "correction"].includes(kind)) back("/student/privacy", "!Unknown request");
  await withTenant(tid, async (tx) => {
    await tx.query("insert into data_requests (tenant_id, student_id, kind) values ($1,$2,$3)", [tid, sid, kind]);
    await audit(tx, tid, actor, `data_request.${kind}`, "student", sid);
  });
  back("/student/privacy", `Your ${kind} request was sent to the T&P office. They must respond within the DPDP timeline.`);
}

export async function setTargetRole(form: FormData) {
  const { sid, tid, actor } = await me();
  const role = String(form.get("role"));
  if (!ROLE_BY_ID[role]) back("/student/targets", "!Unknown role");
  await withTenant(tid, async (tx) => {
    await tx.query("update students set target_role=$2 where id=$1", [sid, role]);
    await audit(tx, tid, actor, "profile.target_role", "student", sid, { role });
  });
  back(safeBackPath(form.get("back")?.toString() ?? null, "/student/targets"), `Target role set to ${ROLE_BY_ID[role].name}.`);
}

// ---------------- Mock drive ----------------
export async function startMock(form: FormData) {
  const { sid, tid } = await me();
  const role = String(form.get("role"));
  if (!ROLE_BY_ID[role]) back("/student/mock", "!Pick a role");
  const result = await withTenant(tid, async (tx) => {
    const n = Number((await one<{ n: number }>(tx, "select count(*) n from mock_attempts where student_id=$1", [sid]))?.n ?? 0);
    const bank = await rows<{ id: number; topic: string }>(tx, "select id, topic from questions where kind='aptitude' and active");
    if (bank.length < 30) return { error: "The mock question bank is temporarily unavailable. Please contact your placement office." };
    const seed = `${sid}-${n + 1}-${Date.now()}`;
    const apt = pickAptitudeSet(bank, seed).map((q) => q.id);
    const coding = pickMachineSet(seed);
    const qs = await rows<{ id: number }>(tx, "select id from interview_questions where role=$1 and status='approved' order by random() limit 5", [role]);
    const r = await one<{ id: number }>(tx, "insert into mock_attempts (tenant_id, student_id, role, stage, aptitude, coding, interview) values ($1,$2,$3,'aptitude',$4,$5,$6) returning id",
      [tid, sid, role, JSON.stringify({ ids: apt }), JSON.stringify({ problems: coding }), JSON.stringify({ ids: qs.map((q) => q.id) })]);
    if (!r) return { error: "Could not start the mock drive. Please try again." };
    return { id: r.id };
  });
  if ("error" in result) back("/student/mock", `!${result.error}`);
  redirect(`/student/mock/${result.id}`);
}

async function attemptFor(tx: Tx, sid: string, id: number) {
  return one<{ id: number; stage: string; role: string; aptitude: Record<string, unknown>; coding: Record<string, unknown>; interview: Record<string, unknown> }>(tx,
    "select * from mock_attempts where id=$1 and student_id=$2", [id, sid]);
}

export async function submitAptitude(form: FormData) {
  const { sid, tid } = await me();
  const id = Number(form.get("attempt"));
  if (!validId(id)) back("/student/mock", "!Choose a valid mock attempt.");
  const found = await withTenant(tid, async (tx) => {
    const a = await attemptFor(tx, sid, id);
    if (!a) return false;
    if (a.stage !== "aptitude") return true;
    const ids = a.aptitude.ids as number[];
    const qs = await rows<{ id: number; topic: string; answer: string }>(tx, "select id, topic, answer from questions where id = any($1)", [ids]);
    const byId = new Map(qs.map((q) => [q.id, q]));
    const graded = ids.flatMap((qid) => {
      const question = byId.get(qid);
      return question ? [{ id: qid, topic: question.topic, chosen: String(form.get(`q${qid}`) ?? ""), correct: String(form.get(`q${qid}`) ?? "") === question.answer }] : [];
    });
    if (graded.length !== ids.length) return false;
    await tx.query("update mock_attempts set stage='coding', aptitude=$2 where id=$1", [id, JSON.stringify({ ids, graded, correct: graded.filter((g) => g.correct).length })]);
    return true;
  });
  if (!found) back("/student/mock", "!Mock attempt not found. Start a new mock drive.");
  redirect(`/student/mock/${id}`);
}

export async function submitCoding(form: FormData) {
  const { sid, tid } = await me();
  const id = Number(form.get("attempt"));
  if (!validId(id)) back("/student/mock", "!Choose a valid mock attempt.");
  const a = await withTenant(tid, (tx) => attemptFor(tx, sid, id));
  if (!a) return back("/student/mock", "!Mock attempt not found. Start a new mock drive.");
  if (a.stage !== "coding") redirect(`/student/mock/${id}`);
  const rawProblems = a.coding.problems as (number | { language?: string; problemIndex?: number })[];
  const problems = rawProblems.map((ref) => typeof ref === "number"
    ? { language: "javascript", problemIndex: ref }
    : { language: ref.language ?? "javascript", problemIndex: ref.problemIndex ?? 0 });
  const results: { title: string; topic: string; language: string; passed: number; total: number; error?: string; code: string }[] = [];
  for (const [i, ref] of problems.entries()) {
    const code = String(form.get(`code${i}`) ?? "");
    if (ref.language === "sql") {
      const problem = SQL_MACHINE_PROBLEMS[ref.problemIndex];
      if (!problem) back(`/student/mock/${id}`, "!This machine-test is unavailable. Restart the mock drive.");
      const run = await gradeSqlSolution(problem.id, code);
      results.push({ title: problem.title, topic: "sql", language: "sql", passed: run.passed, total: run.total, error: run.error, code: code.slice(0, 20_000) });
    } else {
      const p = CODING_BANK[ref.problemIndex];
      if (!p) back(`/student/mock/${id}`, "!This machine-test is unavailable. Restart the mock drive.");
      const run = await runTests(code, p.tests);
      results.push({ title: p.title, topic: "dsa", language: "javascript", passed: run.passed, total: run.total, error: run.error, code: code.slice(0, 20_000) });
    }
  }
  const updated = await withTenant(tid, async (tx) => {
    const updated = await one(tx, "update mock_attempts set stage='interview', coding=$2 where id=$1 and student_id=$3 and stage='coding' returning id", [id, JSON.stringify({ problems, results }), sid]);
    return Boolean(updated);
  });
  if (!updated) {
    back(`/student/mock/${id}`, "!This machine-test round was already submitted.");
  }
  redirect(`/student/mock/${id}`);
}

export async function submitInterview(form: FormData) {
  const { sid, tid, actor } = await me();
  const id = Number(form.get("attempt"));
  if (!validId(id)) back("/student/mock", "!Choose a valid mock attempt.");
  const found = await withTenant(tid, async (tx) => {
    const a = await attemptFor(tx, sid, id);
    if (!a) return false;
    if (a.stage !== "interview") return true;
    const qs = await rows<{ id: number; topic: string; prompt: string; rubric: string[][] }>(tx, "select * from interview_questions where id = any($1)", [a.interview.ids as number[]]);
    const answers = qs.map((q) => {
      const text = String(form.get(`a${q.id}`) ?? "").slice(0, 4000);
      return { id: q.id, topic: q.topic, prompt: q.prompt, answer: text, ...scoreAnswer(text, q.rubric) };
    });
    const graded = (a.aptitude.graded as { topic: string; correct: boolean }[]) ?? [];
    const coding = (a.coding.results as { title: string; topic: string; passed: number; total: number }[]) ?? [];
    const report = buildReport({ aptitude: graded, coding, interview: answers });
    await tx.query("update mock_attempts set stage='done', interview=$2, report=$3, completed_at=now() where id=$1", [id, JSON.stringify({ ids: a.interview.ids, answers }), JSON.stringify(report)]);

    // Mock results become assessment evidence. A pass verifies; a low score only records the attempt.
    const role = ROLE_BY_ID[a.role];
    const pct = (s: number, m: number) => Math.round((s / Math.max(1, m)) * 100);
    const aptPct = pct(report.rounds[0].score, 30), codePct = pct(report.rounds[1].score, 20);
    const javascript = coding.filter((result) => result.topic !== "sql");
    const jsPct = pct(javascript.reduce((sum, result) => sum + result.passed, 0), javascript.reduce((sum, result) => sum + result.total, 0));
    const ev = [
      { title: `Mock drive aptitude (${role.name})`, skills: [{ skill: "aptitude", strength: 0.8 }], scorePct: aptPct },
      { title: `Mock drive machine test (${role.name})`, skills: [{ skill: "dsa", strength: 0.8 }, { skill: "javascript", strength: 0.5 }], scorePct: javascript.length ? jsPct : codePct },
      ...(() => {
        const sql = coding.filter((result) => result.topic === "sql");
        if (!sql.length) return [];
        const passed = sql.reduce((sum, result) => sum + result.passed, 0);
        const total = sql.reduce((sum, result) => sum + result.total, 0);
        return [{ title: `Mock drive SQL machine test (${role.name})`, skills: [{ skill: "sql", strength: 0.9 }], scorePct: pct(passed, total) }];
      })(),
      ...[...new Set(answers.map((x) => x.topic))].map((topic) => {
        const xs = answers.filter((x) => x.topic === topic);
        return { title: `Mock interview: ${SKILL_BY_ID[topic]?.name ?? topic}`, skills: [{ skill: topic, strength: 0.7 }], scorePct: pct(xs.reduce((s, x) => s + x.score, 0), xs.length * 4) };
      }),
    ];
    for (const e of ev) await insertEvidence(tx, tid, sid, { type: "assessment", source: "Mock drive", title: e.title, url: null, details: { scorePct: e.scorePct, attempt: id }, skills: e.skills, observed_at: new Date().toISOString() });
    await audit(tx, tid, actor, "mock.completed", "mock_attempt", id, { role: a.role, rounds: report.rounds, weak: report.weak.map((w) => w.skill) });
    await recompute(tx, tid, sid, "profiling-agent");
    const gaps = roleGap(a.role, await skillStates(tx, sid)).gaps.slice(0, 2);
    const items = buildPath(role.name, report.weak, gaps);
    await tx.query("insert into learning_paths (tenant_id, student_id, role, items, basis) values ($1,$2,$3,$4,$5)", [tid, sid, a.role, JSON.stringify(items), JSON.stringify({ report: report.summary, attempt: id })]);
    await tx.query("insert into agent_actions (tenant_id, agent, kind, summary, payload, status) values ($1,'gap-bridging-agent','path.generate',$2,$3,'auto_applied')",
      [tid, `Built a ${items.length}-task learning path from mock drive #${id}`, JSON.stringify({ studentId: sid, weak: report.weak.map((w) => w.skill) })]);
    return true;
  });
  if (!found) back("/student/mock", "!Mock attempt not found. Start a new mock drive.");
  redirect(`/student/mock/${id}`);
}

export async function updatePathItem(form: FormData) {
  const { sid, tid, actor } = await me();
  const pathId = Number(form.get("path"));
  if (!validId(pathId)) back("/student/path", "!Choose a valid learning path.");
  const itemId = String(form.get("item"));
  const submission = String(form.get("submission") ?? "").trim();
  let msg = "Marked done.";
  await withTenant(tid, async (tx) => {
    const p = await one<{ items: PathItem[] }>(tx, "select items from learning_paths where id=$1 and student_id=$2", [pathId, sid]);
    if (!p) { msg = "!Learning path not found."; return; }
    const item = p.items.find((i) => i.id === itemId);
    if (!item) { msg = "!Task not found in this learning path."; return; }
    let status: PathItem["status"] = "done";
    if (item.kind === "project") {
      const m = submission.match(/^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/?$/);
      if (!m) { msg = "!Submit the project as a GitHub repo link (https://github.com/user/repo)."; return; }
      status = "submitted";
      msg = "Submitted. Your mentor will review the repo; a walkthrough sign-off verifies the skill.";
      await tx.query("insert into agent_actions (tenant_id, agent, kind, summary, payload, affects_candidacy) values ($1,'gap-bridging-agent','evidence.review',$2,$3,false)",
        [tid, `Review project "${item.title}" submitted by student ${sid}`, JSON.stringify({ studentId: sid, skill: item.skill, url: submission, pathId, itemId })]);
    }
    const items = p.items.map((i) => (i.id === itemId ? { ...i, status, submission: submission || undefined } : i));
    await tx.query("update learning_paths set items=$2 where id=$1", [pathId, JSON.stringify(items)]);
    await audit(tx, tid, actor, "path.item_updated", "learning_path", pathId, { itemId, status });
  });
  revalidatePath("/student/path");
  back("/student/path", msg);
}

// ---------------- Drives ----------------
export async function applyDrive(form: FormData) {
  const { sid, tid, actor } = await me();
  const driveId = Number(form.get("drive"));
  if (!validId(driveId)) back("/student/drives", "!Choose a valid drive.");
  const msg = await withTenant(tid, async (tx) => {
    const d = await one<{ ctc: string; rules: never; status: string }>(tx, "select d.ctc, d.status, r.rules from drives d join rule_sets r on r.id=d.rule_set_id where d.id=$1", [driveId]);
    if (!d || !["scheduled", "open"].includes(d.status)) return "!This drive is not accepting applications";
    const dec = await one<{ eligible: boolean; status: string }>(tx, "select eligible, status from eligibility_decisions where drive_id=$1 and student_id=$2", [driveId, sid]);
    const ok = dec ? dec.eligible && dec.status !== "pending_review" : evaluate(d.rules, await snapshotFor(tx, sid), Number(d.ctc)).eligible;
    if (!ok) return "!You're not eligible for this drive. See which rule failed below.";
    await tx.query("insert into applications (tenant_id, drive_id, student_id) values ($1,$2,$3) on conflict do nothing", [tid, driveId, sid]);
    await audit(tx, tid, actor, "application.submitted", "drive", driveId, {});
    return "Applied. Your verified profile is what the recruiter will see.";
  });
  back("/student/drives", msg);
}

export async function appeal(form: FormData) {
  const { sid, tid, actor } = await me();
  const decisionId = Number(form.get("decision"));
  const reason = String(form.get("reason") ?? "").trim().slice(0, 1000);
  if (!validId(decisionId)) back("/student/drives", "!Choose a valid eligibility decision.");
  if (reason.length < 10) back("/student/drives", "!Explain your appeal in a sentence or two");
  const found = await withTenant(tid, async (tx) => {
    const d = await one<{ id: number }>(tx, "select id from eligibility_decisions where id=$1 and student_id=$2", [decisionId, sid]);
    if (!d) return false;
    await tx.query("insert into appeals (tenant_id, decision_id, student_id, reason) values ($1,$2,$3,$4)", [tid, decisionId, sid, reason]);
    await audit(tx, tid, actor, "appeal.filed", "eligibility_decision", decisionId, { reason });
    return true;
  });
  if (!found) back("/student/drives", "!This eligibility decision could not be found.");
  back("/student/drives", "Appeal filed. The T&P officer will review the exact rule version and inputs used.");
}
