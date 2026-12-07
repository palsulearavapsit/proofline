// Profiling agent core: turns an evidence trail into a per-skill state. Pure function, no I/O, fully explainable.
// Rule: a skill is never "verified" unless at least one *verifying* evidence item backs it.

export type SkillState = "claimed" | "observed" | "evidence_linked" | "verified" | "expired";
export const STATE_ORDER: SkillState[] = ["claimed", "observed", "evidence_linked", "verified"];
export const STATE_LABEL: Record<SkillState, string> = {
  claimed: "Claimed", observed: "Observed", evidence_linked: "Evidence-linked", verified: "Verified", expired: "Expired",
};

export type EvidenceType = "repo" | "leetcode" | "assessment" | "mentor_attestation" | "certificate" | "project" | "lab" | "competition";

export interface EvidenceItem {
  id: number;
  type: EvidenceType;
  title: string;
  observed_at: string | Date;
  details: Record<string, unknown>;
  skills: { skill: string; strength: number }[];
}

export interface SkillResult {
  skill: string;
  state: SkillState;
  confidence: number; // 0-100
  evidenceIds: number[];
  reasons: string[];
  verifiedAt: string | null;
  expiresAt: string | null;
}

export interface EngineConfig {
  expiryDays: number;
  minAssessmentPct: number;
  repoCoherence: { minCommits: number; minActiveDays: number; minAuthoredPct: number };
}

export const DEFAULT_CONFIG: EngineConfig = {
  expiryDays: 365,
  minAssessmentPct: 60,
  repoCoherence: { minCommits: 10, minActiveDays: 5, minAuthoredPct: 80 },
};

const TYPE_WEIGHT: Record<EvidenceType, number> = {
  mentor_attestation: 0.9, assessment: 0.85, repo: 0.8, leetcode: 0.75, competition: 0.5, certificate: 0.45, lab: 0.4, project: 0.35,
};

const DAY = 86_400_000;

/** Commit-history coherence: steady, self-authored history instead of a single bulk upload. No AI-detection scores are used. */
export function repoIsCoherent(d: Record<string, unknown>, cfg: EngineConfig = DEFAULT_CONFIG): boolean {
  const coherence = d.coherence;
  if (coherence && typeof coherence === "object" && "coherent" in coherence) {
    return (coherence as { coherent: boolean }).coherent === true;
  }
  const commits = Number(d.commits ?? 0), days = Number(d.activeDays ?? 0), authored = Number(d.authoredPct ?? 0);
  return commits >= cfg.repoCoherence.minCommits && days >= cfg.repoCoherence.minActiveDays && authored >= cfg.repoCoherence.minAuthoredPct;
}

/** Whether this evidence item, on its own, is strong enough to verify a skill (and why). */
export function verifies(e: EvidenceItem, strength: number, cfg: EngineConfig = DEFAULT_CONFIG): { ok: boolean; why: string } {
  switch (e.type) {
    case "mentor_attestation":
      return { ok: true, why: `Mentor sign-off: "${e.title}"` };
    case "assessment": {
      const pct = Number(e.details.scorePct ?? 0);
      return pct >= cfg.minAssessmentPct
        ? { ok: true, why: `Scored ${pct}% on "${e.title}" (pass mark ${cfg.minAssessmentPct}%)` }
        : { ok: false, why: `Scored ${pct}% on "${e.title}", below the ${cfg.minAssessmentPct}% pass mark` };
    }
    case "repo":
      if (strength < 0.4) return { ok: false, why: `Only a small amount of this skill's code in "${e.title}"` };
      return repoIsCoherent(e.details, cfg)
        ? { ok: true, why: `Code in "${e.title}" with a coherent commit history (${e.details.commits} commits over ${e.details.activeDays} days)` }
        : { ok: false, why: `Code found in "${e.title}", but the commit history is too thin to verify (${e.details.commits ?? 0} commits, ${e.details.activeDays ?? 0} active days)` };
    case "leetcode":
      return strength >= 0.5
        ? { ok: true, why: `Platform record: ${e.details.solved ?? "?"} problems solved on LeetCode` }
        : { ok: false, why: `LeetCode activity present but below the verification threshold` };
    default:
      return { ok: false, why: `${e.type[0].toUpperCase()}${e.type.slice(1)} "${e.title}" links to this skill but needs a test score, coherent code or mentor sign-off to verify it` };
  }
}

export function computeSkills(
  evidence: EvidenceItem[], claims: string[], now: Date = new Date(), cfg: EngineConfig = DEFAULT_CONFIG,
): SkillResult[] {
  const bySkill = new Map<string, { e: EvidenceItem; strength: number }[]>();
  for (const e of evidence) for (const s of e.skills) {
    if (!bySkill.has(s.skill)) bySkill.set(s.skill, []);
    bySkill.get(s.skill)!.push({ e, strength: s.strength });
  }
  const all = new Set<string>([...claims, ...bySkill.keys()]);
  const out: SkillResult[] = [];

  for (const skill of all) {
    const items = bySkill.get(skill) ?? [];
    const reasons: string[] = [];
    if (claims.includes(skill)) reasons.push("You listed this skill on your profile");
    if (items.length === 0) {
      reasons.push("No evidence yet. Add code, a test score or a mentor sign-off to move it forward");
      out.push({ skill, state: "claimed", confidence: 0, evidenceIds: [], reasons, verifiedAt: null, expiresAt: null });
      continue;
    }

    let freshVerify: Date | null = null, freshExpiry: Date | null = null;
    let staleVerify: Date | null = null, staleExpiry: Date | null = null, linked = false, miss = 1;
    for (const { e, strength } of items) {
      const at = new Date(e.observed_at);
      const ageDays = (now.getTime() - at.getTime()) / DAY;
      const recency = Math.max(0.5, 1 - (0.5 * ageDays) / cfg.expiryDays);
      const v = verifies(e, strength, cfg);
      const customExpiry = typeof e.details.expiresAt === "string" ? new Date(e.details.expiresAt) : null;
      const expiresAt = customExpiry && !Number.isNaN(customExpiry.getTime())
        ? customExpiry
        : new Date(at.getTime() + cfg.expiryDays * DAY);
      if (v.ok && now <= expiresAt) {
        if (!freshVerify || at > freshVerify) {
          freshVerify = at;
          freshExpiry = expiresAt;
        }
        miss *= 1 - TYPE_WEIGHT[e.type] * Math.min(1, strength + 0.2) * recency;
      } else if (v.ok) {
        if (!staleVerify || at > staleVerify) {
          staleVerify = at;
          staleExpiry = expiresAt;
        }
      } else {
        if (strength >= 0.4) linked = true;
        miss *= 1 - 0.5 * TYPE_WEIGHT[e.type] * strength * recency;
      }
      reasons.push(v.ok && ageDays > cfg.expiryDays ? `${v.why}, but it is ${Math.round(ageDays)} days old (expires after ${cfg.expiryDays})` : v.why);
    }

    let state: SkillState, verifiedAt: string | null = null, expiresAt: string | null = null;
    if (freshVerify) {
      state = "verified";
      verifiedAt = freshVerify.toISOString();
      expiresAt = freshExpiry!.toISOString();
    } else if (staleVerify) {
      state = "expired";
      expiresAt = staleExpiry!.toISOString();
      reasons.push("Refresh with new evidence to re-verify");
    } else state = linked ? "evidence_linked" : "observed";

    let confidence = Math.round((1 - miss) * 100);
    if (state !== "verified") confidence = Math.min(confidence, 59); // unverified skills never display high confidence
    out.push({ skill, state, confidence, evidenceIds: items.map((i) => i.e.id), reasons, verifiedAt, expiresAt });
  }
  const rank = (s: SkillState) => (s === "verified" ? 4 : s === "evidence_linked" ? 3 : s === "observed" ? 2 : s === "expired" ? 1 : 0);
  return out.sort((a, b) => rank(b.state) - rank(a.state) || b.confidence - a.confidence);
}
