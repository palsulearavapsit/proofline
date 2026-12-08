import "server-only";
import { audit } from "../audit";
import { one, rows, type Tx } from "../db";
import { computeSkills, DEFAULT_CONFIG, type EngineConfig, type EvidenceItem, type SkillState } from "../engine/skills";
import { invalidateRoleGapCache } from "../engine/gap";

const g = globalThis as unknown as { __piqProfileCache?: Map<string, { payload: unknown; expiresAt: string }> };
const profileCache = g.__piqProfileCache ?? (g.__piqProfileCache = new Map());

const profileKey = (tenantId: string, studentId: string) => `${tenantId}:${studentId}`;

export function invalidateProfileCache(tenantId: string, studentId: string): void {
  profileCache.delete(profileKey(tenantId, studentId));
  invalidateRoleGapCache(tenantId, studentId);
}

async function tenantOf(tx: Tx): Promise<string> {
  return (await one<{ tenant: string }>(tx, "select current_setting('app.tenant_id', true) tenant"))?.tenant ?? "";
}

async function readProfileCache(tx: Tx, tenantId: string, studentId: string): Promise<{ skills: SkillRow[] } | null> {
  const key = profileKey(tenantId, studentId);
  const memory = profileCache.get(key);
  if (memory && new Date(memory.expiresAt).getTime() > Date.now()) return memory.payload as { skills: SkillRow[] };
  if (memory) profileCache.delete(key);
  const cached = await one<{ payload: { skills: SkillRow[] }; expires_at: string }>(
    tx,
    "select payload, expires_at from profile_cache where tenant_id=$1 and student_id=$2 and expires_at > now()",
    [tenantId, studentId],
  );
  if (!cached) return null;
  profileCache.set(key, { payload: cached.payload, expiresAt: cached.expires_at });
  return cached.payload;
}

export interface Student {
  id: string; name: string; roll: string; email: string; branch: string; batch: number; gender: string; category: string;
  dob: string; cgpa: string; backlogs: number; github: string | null; leetcode: string | null; target_role: string;
  mentor: string; parental_consent: boolean; claims: string[]; outcome: string | null;
}

export interface SkillRow {
  skill: string; state: SkillState; confidence: number; evidence_ids: number[]; reasons: string[];
  verified_at: string | null; expires_at: string | null;
}

export interface EvidenceRow extends EvidenceItem {
  source: string;
  url: string | null;
}

export const isMinor = (dob: string | Date, now = new Date()): boolean => now.getTime() - new Date(dob).getTime() < 18 * 365.25 * 86_400_000;

export async function tenantConfig(tx: Tx): Promise<EngineConfig> {
  const t = await one<{ config: Partial<EngineConfig> }>(tx, "select config from tenants where id = current_setting('app.tenant_id')");
  return { ...DEFAULT_CONFIG, ...(t?.config ?? {}), repoCoherence: DEFAULT_CONFIG.repoCoherence };
}

export const getStudent = (tx: Tx, id: string) => one<Student>(tx, "select * from students where id = $1", [id]);
export async function getSkills(tx: Tx, id: string): Promise<SkillRow[]> {
  const tenantId = await tenantOf(tx);
  if (tenantId) {
    const cached = await readProfileCache(tx, tenantId, id);
    if (cached) return cached.skills;
  }
  return rows<SkillRow>(tx, "select * from student_skills where student_id = $1 order by confidence desc", [id]);
}
export const getEvidence = (tx: Tx, id: string) => rows<EvidenceRow>(tx, "select * from evidence where student_id = $1 order by observed_at desc", [id]);

export async function skillStates(tx: Tx, id: string): Promise<Record<string, SkillState>> {
  return Object.fromEntries((await getSkills(tx, id)).map((s) => [s.skill, s.state]));
}

export async function consentOf(tx: Tx, studentId: string, purpose: string): Promise<boolean> {
  return (await one<{ granted: boolean }>(tx, "select granted from consents where student_id=$1 and purpose=$2", [studentId, purpose]))?.granted ?? false;
}

/** Profiling agent: recompute skill states from evidence and log every state transition. */
export async function recompute(tx: Tx, tenantId: string, studentId: string, actor: string): Promise<{ changed: number }> {
  const s = await getStudent(tx, studentId);
  if (!s) throw new Error("Student not found");
  const before = await skillStates(tx, studentId);
  const res = computeSkills(await getEvidence(tx, studentId), s.claims ?? [], new Date(), await tenantConfig(tx));
  await tx.query("delete from student_skills where student_id = $1", [studentId]);
  for (const x of res) {
    await tx.query(
      `insert into student_skills (tenant_id, student_id, skill, state, confidence, evidence_ids, reasons, verified_at, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [tenantId, studentId, x.skill, x.state, x.confidence, JSON.stringify(x.evidenceIds), JSON.stringify(x.reasons), x.verifiedAt, x.expiresAt],
    );
  }
  const changes = res.filter((x) => before[x.skill] !== x.state).map((x) => ({ skill: x.skill, from: before[x.skill] ?? null, to: x.state }));
  for (const k of Object.keys(before)) if (!res.some((x) => x.skill === k)) changes.push({ skill: k, from: before[k], to: "removed" as SkillState });
  if (changes.length) await audit(tx, tenantId, actor, "skills.state_changed", "student", studentId, { changes });
  const skillRows: SkillRow[] = res.map((x) => ({
    skill: x.skill, state: x.state, confidence: x.confidence, evidence_ids: x.evidenceIds,
    reasons: x.reasons, verified_at: x.verifiedAt, expires_at: x.expiresAt,
  }));
  const expiryCandidates = skillRows.map((x) => x.expires_at).filter((value): value is string => Boolean(value));
  const expiresAt = expiryCandidates.length
    ? expiryCandidates.sort()[0]
    : new Date(Date.now() + 5 * 60_000).toISOString();
  const payload = { skills: skillRows };
  await tx.query(
    `insert into profile_cache (tenant_id, student_id, payload, expires_at)
     values ($1,$2,$3,$4)
     on conflict (tenant_id, student_id) do update set payload=excluded.payload, expires_at=excluded.expires_at, updated_at=now()`,
    [tenantId, studentId, JSON.stringify(payload), expiresAt],
  );
  profileCache.set(profileKey(tenantId, studentId), { payload, expiresAt });
  invalidateRoleGapCache(tenantId, studentId);
  await tx.query("insert into agent_actions (tenant_id, agent, kind, summary, payload, status) values ($1,'profiling-agent','profile.recompute',$2,$3,'auto_applied')",
    [tenantId, `Recomputed ${s.name}'s profile: ${changes.length} state change(s)`, JSON.stringify({ studentId, changes })]);
  return { changed: changes.length };
}
