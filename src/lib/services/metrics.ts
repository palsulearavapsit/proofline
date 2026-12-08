import "server-only";
import { one, rows, type Tx } from "../db";
import { roleGap } from "../engine/gap";
import type { SkillState } from "../engine/skills";
import { ROLE_BY_ID } from "../taxonomy";

export interface Metrics {
  students: number;
  placementRate: number;
  placed: number;
  verifiedCoverage: number;
  gapClosure: number;
  shortlistToOffer: number;
  offers: number;
  timeToShortlist: number;
  recruiterEngagement: number;
}

export const HEAT_SKILLS = ["sql", "dsa", "rest", "python", "javascript", "react", "docker", "cloud", "ml", "statistics"];

export interface CohortStudent {
  id: string; name: string; branch: string; gender: string; category: string; cgpa: string; backlogs: number;
  target_role: string; dob: string; states: Record<string, SkillState>;
}

export async function cohort(tx: Tx, branch?: string | null): Promise<CohortStudent[]> {
  const ss = await rows<{ id: string; name: string; branch: string; gender: string; category: string; cgpa: string; backlogs: number; target_role: string; dob: string; skills: { skill: string; state: SkillState }[] | null }>(tx,
    `select s.id, s.name, s.branch, s.gender, s.category, s.cgpa, s.backlogs, s.target_role, s.dob,
       (select json_agg(json_build_object('skill', k.skill, 'state', k.state)) from student_skills k where k.student_id = s.id) as skills
     from students s where s.batch = 2027 ${branch ? "and s.branch = $1" : ""} order by s.name`, branch ? [branch] : []);
  return ss.map(({ skills, ...s }) => ({ ...s, states: Object.fromEntries((skills ?? []).map((k) => [k.skill, k.state])) }));
}

export async function metrics(tx: Tx, branch?: string | null): Promise<Metrics> {
  const c = await cohort(tx, branch);
  const ids = c.map((s) => s.id);
  const bf = branch ? "and s.branch = $1" : "";
  const p = branch ? [branch] : [];
  const placed = Number((await one<{ n: number }>(tx, `select count(distinct a.student_id) n from applications a join students s on s.id=a.student_id where a.stage in ('offered','accepted') and s.batch=2027 ${bf}`, p))?.n ?? 0);
  const sl = await one<{ shortlisted: number; offers: number; days: number | null }>(tx,
    `select count(*) filter (where a.shortlisted_at is not null) shortlisted, count(*) filter (where a.stage in ('offered','accepted')) offers,
       avg(extract(epoch from (a.shortlisted_at - a.applied_at)) / 86400) filter (where a.shortlisted_at is not null) days
     from applications a join students s on s.id = a.student_id where s.batch = 2027 ${bf}`, p);

  const roleRows = Object.entries(ROLE_BY_ID).flatMap(([role, data]) =>
    data.requires.filter((r) => r.weight >= 0.7).map((r) => ({ role, skill: r.skill })),
  );
  const coverage = await one<{ need: number; have: number }>(tx,
    `with requirements(role, skill) as (select * from jsonb_to_recordset($1::jsonb) as x(role text, skill text)),
     needed as (
       select s.id, r.skill
       from students s cross join requirements r
       where s.batch=2027 ${branch ? "and s.branch=$2" : ""} and s.target_role=r.role
     )
     select count(*)::int need,
       count(*) filter (where exists (
         select 1 from student_skills k where k.student_id=n.id and k.skill=n.skill and k.state='verified'
       ))::int have
     from needed n`,
    [JSON.stringify(roleRows), ...(branch ? [branch] : [])],
  );
  const closure = await one<{ gaps: number; closed: number }>(tx,
    `with project_gaps as (
       select distinct l.student_id, item->>'skill' skill
       from learning_paths l cross join lateral jsonb_array_elements(l.items) item
       join students s on s.id=l.student_id
       where item->>'kind'='project' and s.batch=2027 ${bf}
     )
     select count(*)::int gaps,
       count(*) filter (where exists (
         select 1 from student_skills k where k.student_id=g.student_id and k.skill=g.skill and k.state='verified'
       ))::int closed
     from project_gaps g`,
    p,
  );
  const eng = await one<{ avg: number; replied: number; sent: number }>(tx, "select (select avg(engagement) from companies) avg, count(*) filter (where status='replied') replied, count(*) sent from mail_outbox");
  const replyRate = eng?.sent ? Number(eng.replied) / Number(eng.sent) : 0;
  return {
    students: ids.length,
    placed,
    placementRate: ids.length ? Math.round((placed / ids.length) * 100) : 0,
    verifiedCoverage: coverage?.need ? Math.round((Number(coverage.have) / Number(coverage.need)) * 100) : 0,
    gapClosure: closure?.gaps ? Math.round((Number(closure.closed) / Number(closure.gaps)) * 100) : 0,
    shortlistToOffer: Number(sl?.shortlisted) ? Math.round((Number(sl!.offers) / Number(sl!.shortlisted)) * 100) : 0,
    offers: Number(sl?.offers ?? 0),
    timeToShortlist: Math.round(Number(sl?.days ?? 0) * 10) / 10,
    recruiterEngagement: Math.round(0.6 * Number(eng?.avg ?? 0) + 40 * replyRate),
  };
}

/** % of students (whose target role needs the skill) NOT verified in it, by branch. */
export function heatmap(c: CohortStudent[], skills: string[] = HEAT_SKILLS): { branches: string[]; cells: Record<string, Record<string, { weak: number; n: number }>> } {
  const branches = [...new Set(c.map((s) => s.branch))].sort();
  const cells: Record<string, Record<string, { weak: number; n: number }>> = {};
  for (const b of [...branches, "All"]) {
    cells[b] = {};
    const pool = b === "All" ? c : c.filter((s) => s.branch === b);
    for (const k of skills) {
      const needs = pool.filter((s) => ROLE_BY_ID[s.target_role]?.requires.some((r) => r.skill === k));
      cells[b][k] = { n: needs.length, weak: needs.length ? Math.round((needs.filter((s) => s.states[k] !== "verified").length / needs.length) * 100) : -1 };
    }
  }
  return { branches: [...branches, "All"], cells };
}

export async function heatmapSql(tx: Tx, branch: string | null, skills: string[] = HEAT_SKILLS): Promise<{ branches: string[]; cells: Record<string, Record<string, { weak: number; n: number }>> }> {
  const roleRows = Object.entries(ROLE_BY_ID).flatMap(([role, data]) => data.requires.map((r) => ({ role, skill: r.skill })));
  const skillParam = branch ? "$3" : "$2";
  const result = await rows<{ branch: string; skill: string; n: number; weak: number }>(tx,
    `with requirements(role, skill) as (select * from jsonb_to_recordset($1::jsonb) as x(role text, skill text)),
     needs as (
       select s.branch, s.id, r.skill
       from students s cross join requirements r
       where s.batch=2027 ${branch ? "and s.branch=$2" : ""} and s.target_role=r.role
         and r.skill=any(${skillParam}::text[])
     ),
     branch_stats as (
       select n.branch, n.skill, count(*) n,
         count(*) filter (where not exists (select 1 from student_skills k where k.student_id=n.id and k.skill=n.skill and k.state='verified')) weak
       from needs n group by n.branch,n.skill
     ),
     all_stats as (
       select 'All' branch, n.skill, count(*) n,
         count(*) filter (where not exists (select 1 from student_skills k where k.student_id=n.id and k.skill=n.skill and k.state='verified')) weak
       from needs n group by n.skill
     )
     select * from branch_stats union all select * from all_stats`,
    [JSON.stringify(roleRows), ...(branch ? [branch] : []), skills],
  );
  const branches = [...new Set(result.filter((r) => r.branch !== "All").map((r) => r.branch))].sort();
  const cells: Record<string, Record<string, { weak: number; n: number }>> = {};
  for (const b of [...branches, "All"]) {
    cells[b] = {};
    for (const skill of skills) {
      const found = result.find((r) => r.branch === b && r.skill === skill);
      const n = Number(found?.n ?? 0);
      cells[b][skill] = { n, weak: n ? Math.round((Number(found?.weak ?? 0) / n) * 100) : -1 };
    }
  }
  return { branches: [...branches, "All"], cells };
}

export function readinessOf(s: CohortStudent): number {
  return roleGap(s.target_role, s.states).readiness;
}

export async function fairnessGroups(
  tx: Tx,
  dimension: "gender" | "category" | "branch",
  outcome: "shortlisted" | "offered",
  pending = false,
): Promise<{ group: string; n: number; selected: number }[]> {
  const where = pending
    ? "d.status='shortlisting'"
    : "d.status<> 'shortlisting'";
  const selected = outcome === "shortlisted"
    ? "(a.shortlisted_at is not null or a.stage in ('proposed_shortlist','interview','offered','accepted'))"
    : "(a.stage in ('offered','accepted'))";
  return rows<{ group: string; n: number; selected: number }>(tx,
    `select s.${dimension}::text as "group", count(*)::int as n,
      count(*) filter (where ${selected})::int as selected
     from applications a
     join students s on s.id=a.student_id
     join drives d on d.id=a.drive_id
     where ${where}
     group by s.${dimension}
     order by s.${dimension}`,
  );
}
