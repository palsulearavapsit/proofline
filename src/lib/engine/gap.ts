import { ROLE_BY_ID, skillName } from "../taxonomy";
import type { SkillState } from "./skills";

const roleGapCache = new Map<string, { roleId: string; states: Record<string, SkillState>; result: ReturnType<typeof roleGap> }>();

export const STATE_CREDIT: Record<SkillState, number> = { verified: 1, evidence_linked: 0.5, observed: 0.25, claimed: 0, expired: 0 };

export interface GapItem {
  skill: string;
  weight: number;
  state: SkillState | "missing";
  credit: number;
}

/** Readiness for a role = weighted share of required skills, with only verified skills earning full credit. */
export function roleGap(roleId: string, states: Record<string, SkillState>): { readiness: number; items: GapItem[]; gaps: GapItem[] } {
  const role = ROLE_BY_ID[roleId];
  if (!role) return { readiness: 0, items: [], gaps: [] };
  const items = role.requires.map((r) => {
    const st = states[r.skill];
    return { skill: r.skill, weight: r.weight, state: st ?? ("missing" as const), credit: st ? STATE_CREDIT[st] : 0 };
  });
  const total = items.reduce((a, i) => a + i.weight, 0);
  const got = items.reduce((a, i) => a + i.weight * i.credit, 0);
  const gaps = items.filter((i) => i.credit < 1).sort((a, b) => b.weight * (1 - b.credit) - a.weight * (1 - a.credit));
  return { readiness: Math.round((got / total) * 100), items, gaps };
}

export function roleGapCached(tenantId: string, studentId: string, roleId: string, states: Record<string, SkillState>) {
  const key = `${tenantId}:${studentId}`;
  const cached = roleGapCache.get(key);
  if (cached?.roleId === roleId && JSON.stringify(cached.states) === JSON.stringify(states)) return cached.result;
  const result = roleGap(roleId, states);
  roleGapCache.set(key, { roleId, states, result });
  return result;
}

export function invalidateRoleGapCache(tenantId: string, studentId: string): void {
  roleGapCache.delete(`${tenantId}:${studentId}`);
}

export function companyFit(jdSkills: string[], states: Record<string, SkillState>): { fit: number; have: string[]; missing: string[] } {
  if (!jdSkills.length) return { fit: 0, have: [], missing: [] };
  const have = jdSkills.filter((s) => states[s] === "verified");
  const credit = jdSkills.reduce((a, s) => a + (states[s] ? STATE_CREDIT[states[s]] : 0), 0);
  return { fit: Math.round((credit / jdSkills.length) * 100), have, missing: jdSkills.filter((s) => states[s] !== "verified") };
}

export interface Trend {
  skill: string;
  recentPct: number;
  priorPct: number;
  delta: number;
  rising: boolean;
}

/** Share of job postings mentioning each skill in the last `windowDays` vs the period before. */
export function marketTrends(jobs: { skills: string[]; posted_at: string | Date }[], now = new Date(), windowDays = 90): Trend[] {
  const cut = now.getTime() - windowDays * 86_400_000;
  const recent = jobs.filter((j) => new Date(j.posted_at).getTime() >= cut);
  const prior = jobs.filter((j) => new Date(j.posted_at).getTime() < cut);
  const share = (set: typeof jobs, s: string) => (set.length ? Math.round((set.filter((j) => j.skills.includes(s)).length / set.length) * 100) : 0);
  const skills = new Set(jobs.flatMap((j) => j.skills));
  return [...skills]
    .map((s) => {
      const r = share(recent, s), p = share(prior, s);
      return { skill: s, recentPct: r, priorPct: p, delta: r - p, rising: r - p >= 10 || (p > 0 && r / p >= 1.5 && r >= 15) };
    })
    .sort((a, b) => b.recentPct - a.recentPct);
}

export function gapSentence(t: Trend, cohortPct: number): string {
  return `${t.recentPct}% of new job postings ask for ${skillName(t.skill)} (was ${t.priorPct}%), but only ${cohortPct}% of the batch is verified in it.`;
}

export function needsTrainingProposal(demandPct: number, verifiedCoveragePct: number): boolean {
  return demandPct > 30 && verifiedCoveragePct < 15;
}
