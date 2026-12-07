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

  let need = 0, have = 0;
  for (const s of c) for (const r of ROLE_BY_ID[s.target_role]?.requires ?? []) if (r.weight >= 0.7) { need++; if (s.states[r.skill] === "verified") have++; }

  const paths = await rows<{ student_id: string; items: { skill: string; kind: string }[] }>(tx, "select student_id, items from learning_paths");
  let gapSkills = 0, closed = 0;
  const byId = new Map(c.map((s) => [s.id, s]));
  for (const pth of paths) {
    const s = byId.get(pth.student_id);
    if (!s) continue;
    for (const k of new Set(pth.items.filter((i) => i.kind === "project").map((i) => i.skill))) { gapSkills++; if (s.states[k] === "verified") closed++; }
  }
  const eng = await one<{ avg: number; replied: number; sent: number }>(tx, "select (select avg(engagement) from companies) avg, count(*) filter (where status='replied') replied, count(*) sent from mail_outbox");
  const replyRate = eng?.sent ? Number(eng.replied) / Number(eng.sent) : 0;
  return {
    students: ids.length,
    placed,
    placementRate: ids.length ? Math.round((placed / ids.length) * 100) : 0,
    verifiedCoverage: need ? Math.round((have / need) * 100) : 0,
    gapClosure: gapSkills ? Math.round((closed / gapSkills) * 100) : 0,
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

export function readinessOf(s: CohortStudent): number {
  return roleGap(s.target_role, s.states).readiness;
}
