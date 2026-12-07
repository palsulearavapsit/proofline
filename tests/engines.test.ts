import { describe, expect, test } from "vitest";
import { computeSkills, type EvidenceItem } from "@/lib/engine/skills";
import { scoreCommitCoherence } from "@/lib/engine/commit-coherence";
import { defenseTransition } from "@/lib/engine/defense";
import { evaluate, parseRules, type Rule } from "@/lib/engine/eligibility";
import { impactRatios } from "@/lib/engine/fairness";
import { parseDates, pickSlot, findClashes } from "@/lib/engine/schedule";
import { parseRecruiterReplyFallback } from "@/lib/engine/recruiter-reply";
import { buildReport, generateAptitudeBank, pickAptitudeSet, pickMachineSet, scoreAnswer } from "@/lib/engine/mock";
import { predict } from "@/lib/engine/predict";
import { needsTrainingProposal, roleGap } from "@/lib/engine/gap";
import { extractSkills } from "@/lib/taxonomy";
import { evidenceReviewTransition } from "@/lib/engine/evidence-review";
import { isReadOnlySelect } from "@/lib/engine/sql";

const NOW = new Date("2026-12-07T00:00:00Z");
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();
const ev = (p: Partial<EvidenceItem> & Pick<EvidenceItem, "type" | "skills">): EvidenceItem => ({ id: Math.floor(Math.random() * 1e6), title: "x", observed_at: daysAgo(10), details: {}, ...p });
const stateOf = (items: EvidenceItem[], claims: string[] = [], skill = "python") => computeSkills(items, claims, NOW).find((s) => s.skill === skill)!;

describe("skill verification states", () => {
  test("a claim with no evidence stays Claimed with zero confidence", () => {
    const s = stateOf([], ["python"]);
    expect(s.state).toBe("claimed");
    expect(s.confidence).toBe(0);
  });

  describe("non-repo evidence attestation", () => {
    test("submissions remain linked until an officer attests, and reviewed items cannot transition again", () => {
      expect(evidenceReviewTransition("pending", "request_revision")).toBe("revision_requested");
      expect(evidenceReviewTransition("pending", "attest")).toBe("attested");
      expect(evidenceReviewTransition("revision_requested", "attest")).toBeNull();
      expect(evidenceReviewTransition("attested", "request_revision")).toBeNull();
      expect(stateOf([ev({ type: "project", skills: [{ skill: "sql", strength: 0.6 }] })], [], "sql").state).toBe("evidence_linked");
      expect(stateOf([ev({ type: "mentor_attestation", skills: [{ skill: "sql", strength: 0.9 }] })], [], "sql").state).toBe("verified");
    });
  });

  test("never verified without verifying evidence: a certificate only links the skill", () => {
    const s = stateOf([ev({ type: "certificate", skills: [{ skill: "python", strength: 0.9 }] })]);
    expect(s.state).toBe("evidence_linked");
    expect(s.confidence).toBeLessThan(60);
  });

  test("weak signal is only Observed", () => {
    expect(stateOf([ev({ type: "project", skills: [{ skill: "python", strength: 0.2 }] })]).state).toBe("observed");
  });

  test("repo with coherent commit history verifies; a bulk upload does not", () => {
    const good = ev({ type: "repo", skills: [{ skill: "python", strength: 0.8 }], details: { commits: 40, activeDays: 12, authoredPct: 95 } });
    const bulk = ev({ type: "repo", skills: [{ skill: "python", strength: 0.8 }], details: { commits: 1, activeDays: 1, authoredPct: 100 } });
    expect(stateOf([good]).state).toBe("verified");
    expect(stateOf([bulk]).state).toBe("evidence_linked");
  });

  test("assessment below pass mark does not verify; above does", () => {
    expect(stateOf([ev({ type: "assessment", skills: [{ skill: "python", strength: 0.8 }], details: { scorePct: 40 } })]).state).not.toBe("verified");
    expect(stateOf([ev({ type: "assessment", skills: [{ skill: "python", strength: 0.8 }], details: { scorePct: 75 } })]).state).toBe("verified");
  });

  test("proof older than a year expires, with a re-verify date", () => {
    const s = stateOf([ev({ type: "mentor_attestation", skills: [{ skill: "python", strength: 0.9 }], observed_at: daysAgo(400) })]);
    expect(s.state).toBe("expired");
    expect(s.expiresAt).not.toBeNull();
    expect(s.reasons.join(" ")).toMatch(/400 days old/);
  });

  test("every state carries plain-language reasons", () => {
    const s = stateOf([ev({ type: "leetcode", skills: [{ skill: "dsa", strength: 1 }], details: { solved: 200 } })], [], "dsa");
    expect(s.state).toBe("verified");
    expect(s.reasons[0]).toMatch(/200 problems/);
  });

  test("a successful live defense verifies with its exact twelve-month expiry", () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const transition = defenseTransition(5, 5, now);
    const result = stateOf([ev({
      type: "assessment",
      observed_at: transition.verifiedAt!,
      skills: [{ skill: "javascript", strength: 1 }],
      details: { scorePct: 100, expiresAt: transition.expiresAt },
    })], [], "javascript");
    expect(transition).toMatchObject({ status: "passed", verifiedAt: now.toISOString(), expiresAt: "2027-12-07T12:00:00.000Z" });
    expect(result).toMatchObject({ state: "verified", expiresAt: transition.expiresAt });
  });

  test("an incomplete live defense never promotes a skill", () => {
    expect(defenseTransition(4, 5, NOW)).toMatchObject({ status: "failed", verifiedAt: null, expiresAt: null });
    expect(defenseTransition(0, 0, NOW).status).toBe("failed");
  });
});

describe("GitHub commit coherence", () => {
  const identity = { username: "student-dev", email: "student@college.edu", fork: false };
  const incremental = Array.from({ length: 14 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
    email: i % 2 ? "STUDENT@COLLEGE.EDU" : "other@example.com",
    login: i % 2 ? null : "Student-Dev",
  }));

  test("binds authorship by linked username or institutional email and detects incremental cadence", () => {
    const result = scoreCommitCoherence(incremental, identity);
    expect(result).toMatchObject({
      commitCount: 14, activeDays: 14, authoredCommits: 14, authoredPct: 100,
      authorVerified: true, coherent: true, cadence: "incremental",
    });
  });

  test("flags one-commit bulk uploads and forks with no bound author history", () => {
    expect(scoreCommitCoherence(
      [{ date: "2026-11-01T10:00:00Z", email: "student@college.edu", login: "student-dev" }],
      identity,
    )).toMatchObject({ singleCommitDump: true, coherent: false, cadence: "single_commit" });
    expect(scoreCommitCoherence(incremental.map((commit) => ({ ...commit, email: "upstream@example.com", login: "upstream" })), {
      ...identity, fork: true, forkAheadBy: 0,
    })).toMatchObject({ authoredCommits: 0, zeroHistoryFork: true, coherent: false, cadence: "zero_history_fork" });
    expect(scoreCommitCoherence(incremental.map((commit) => ({ ...commit, email: "other@example.com", login: "other" })), {
      ...identity, fork: true, forkAheadBy: 3,
    })).toMatchObject({ authoredCommits: 0, zeroHistoryFork: false, coherent: false, cadence: "sparse" });
  });
});

describe("eligibility engine", () => {
  const rules: Rule[] = [{ kind: "min_cgpa", value: 7 }, { kind: "max_backlogs", value: 0 }, { kind: "verified_skills", value: ["sql", "python"], min: 1 }, { kind: "offer_policy", maxOffers: 1, dreamMultiplier: 1.5 }];
  const base = { cgpa: 7.5, backlogs: 0, branch: "CSE", batch: 2027, verifiedSkills: ["python"], offers: 0, bestOfferCtc: 0 };

  test("passes when every rule passes", () => expect(evaluate(rules, base, 10).eligible).toBe(true));
  test("reports exactly which rule failed and why", () => {
    const r = evaluate(rules, { ...base, cgpa: 6.2 }, 10);
    expect(r.eligible).toBe(false);
    const failed = r.results.filter((x) => !x.pass);
    expect(failed).toHaveLength(1);
    expect(failed[0].plain).toMatch(/6.2/);
  });
  test("offer policy allows a dream upgrade only", () => {
    expect(evaluate(rules, { ...base, offers: 1, bestOfferCtc: 6 }, 8).eligible).toBe(false);
    expect(evaluate(rules, { ...base, offers: 1, bestOfferCtc: 6 }, 9).eligible).toBe(true);
  });
  test("rejects malformed rule JSON at the boundary", () => {
    expect(() => parseRules([{ kind: "min_cgpa", value: 42 }])).toThrow(/between 0 and 10/);
    expect(() => parseRules([{ kind: "drop_table" }])).toThrow(/unknown kind/);
    expect(() => parseRules([])).toThrow();
  });
});

describe("fairness four-fifths rule", () => {
  test("flags a significant group below 0.8 of the best rate, ignores tiny groups", () => {
    const recs = [
      ...Array.from({ length: 20 }, (_, i) => ({ group: "CSE", selected: i < 10 })), // 50%
      ...Array.from({ length: 20 }, (_, i) => ({ group: "ENTC", selected: i < 4 })), // 20% -> 0.4
      ...Array.from({ length: 3 }, () => ({ group: "MECH", selected: false })),
    ];
    const s = impactRatios(recs);
    expect(s.find((g) => g.group === "ENTC")!.flagged).toBe(true);
    expect(s.find((g) => g.group === "ENTC")!.impactRatio).toBe(0.4);
    expect(s.find((g) => g.group === "MECH")!.flagged).toBe(false);
    expect(s.find((g) => g.group === "CSE")!.flagged).toBe(false);
  });
  test("a small, non-significant gap is 'watch', not flagged", () => {
    const s = impactRatios([
      ...Array.from({ length: 6 }, (_, i) => ({ group: "A", selected: i < 3 })), // 50%
      ...Array.from({ length: 6 }, (_, i) => ({ group: "B", selected: i < 2 })), // 33% -> 0.67
    ]);
    expect(s.find((g) => g.group === "B")).toMatchObject({ flagged: false, watch: true });
  });
});

describe("scheduling agent", () => {
  test("reads dates in common email formats", () => {
    const d = parseDates("Can we do 14 Jan or Jan 15th? Else 2027-01-20 or 21/01/2027.", NOW).map((x) => x.toISOString().slice(0, 10));
    expect(d).toEqual(["2027-01-14", "2027-01-15", "2027-01-20", "2027-01-21"]);
  });
  test("skips a clashing preferred date", () => {
    const busy = { starts_at: "2027-01-14T03:00:00Z", ends_at: "2027-01-14T12:00:00Z", venue: "Hall" };
    const { slot } = pickSlot(parseDates("14 Jan or 15 Jan", NOW), [busy], 6, NOW);
    expect(new Date(slot.starts_at).toISOString().slice(0, 10)).toBe("2027-01-15");
    expect(findClashes([busy, slot])).toHaveLength(0);
  });

  test("allocates the first clash-free date from a recruiter reply", () => {
    const reply = parseRecruiterReplyFallback(
      "Backend Engineer for 120 students. We prefer Dec 16 or Dec 17. Rounds: online test, technical interview, HR.",
      "Example Corp",
      NOW,
    );
    const existing = [{ starts_at: "2026-12-16T04:30:00Z", ends_at: "2026-12-16T10:30:00Z", venue: "Auditorium" }];
    const allocation = pickSlot(reply.preferredDates, existing, 6, NOW);
    expect(reply).toMatchObject({ companyName: "Example Corp", role: "backend", capacity: 120, rounds: ["online test", "technical interview", "hr"] });
    expect(new Date(allocation.slot.starts_at).toISOString().slice(0, 10)).toBe("2026-12-17");
    expect(findClashes([...existing, allocation.slot])).toHaveLength(0);
  });

  test("rejects a reply without a student-capacity requirement", () => {
    expect(() => parseRecruiterReplyFallback("Backend Engineer, available Dec 16", "Example Corp", NOW)).toThrow(/capacity/i);
  });
});

describe("mock drive", () => {
  const bank = generateAptitudeBank("t").map((q, i) => ({ ...q, id: i }));
  test("30 questions, stratified, different per student", () => {
    const a = pickAptitudeSet(bank, "student-a"), b = pickAptitudeSet(bank, "student-b");
    expect(a).toHaveLength(30);
    expect(new Set(a.map((q) => q.topic)).size).toBe(10);
    expect(a.map((q) => q.id).join()).not.toBe(b.map((q) => q.id).join());
  });
  test("machine test contains both JavaScript and SQL tasks deterministically", () => {
    const first = pickMachineSet("student-a");
    expect(first).toHaveLength(2);
    expect(first.map((item) => item.language)).toEqual(["javascript", "sql"]);
    expect(pickMachineSet("student-a")).toEqual(first);
  });
  test("SQL grader accepts one read-only query and rejects mutation or statement chaining", () => {
    expect(isReadOnlySelect("select count(*) from applications")).toBe(true);
    expect(isReadOnlySelect("WITH x AS (SELECT 1) SELECT * FROM x;")).toBe(true);
    expect(isReadOnlySelect("DELETE FROM applications")).toBe(false);
    expect(isReadOnlySelect("SELECT 1; DELETE FROM applications")).toBe(false);
    expect(isReadOnlySelect("SELECT 1 -- comment")).toBe(false);
  });
  test("every generated question has its answer among 4 options", () => {
    for (const q of bank) { expect(q.options).toHaveLength(4); expect(q.options).toContain(q.answer); }
  });
  test("interview scoring is explainable", () => {
    const r = scoreAnswer("Add an index and check the EXPLAIN plan", [["index"], ["explain"], ["composite index"], ["select only"]]);
    expect(r.score).toBe(2);
    expect(r.missed).toEqual(["composite index", "select only"]);
  });
  test("report names weak areas once per skill (PS example: weak in SQL + problem solving)", () => {
    const rep = buildReport({
      aptitude: Array.from({ length: 30 }, (_, i) => ({ topic: `T${i % 10}`, correct: i < 21 })),
      coding: [{ title: "A", topic: "x", passed: 4, total: 5 }, { title: "B", topic: "y", passed: 2, total: 5 }],
      interview: [{ topic: "sql", score: 1, missed: ["index"] }, { topic: "dsa", score: 1, missed: ["o(n)"] }, { topic: "rest", score: 4, missed: [] }],
    });
    expect(rep.rounds.map((r) => r.score)).toEqual([21, 12, 6]);
    expect(rep.weak.map((w) => w.skill).sort()).toEqual(["dsa", "sql"]);
  });
});

describe("prediction + gaps", () => {
  test("probability rises with verified readiness, factors are listed", () => {
    const lo = predict({ readiness: 10, mockPct: 30, progressPct: 0, cgpa: 6.5, backlogs: 1, isMinor: false });
    const hi = predict({ readiness: 90, mockPct: 80, progressPct: 80, cgpa: 8.5, backlogs: 0, isMinor: false });
    expect(hi.probability).toBeGreaterThan(lo.probability);
    expect(lo.factors.length).toBe(4);
  });
  test("no behavioural factor for minors", () => {
    expect(predict({ readiness: 50, mockPct: 50, progressPct: 50, cgpa: 8, backlogs: 0, isMinor: true }).factors.map((f) => f.label)).not.toContain("Learning path progress");
  });
  test("only verified skills earn full readiness credit", () => {
    expect(roleGap("data_analyst", { sql: "verified", data_analysis: "verified", statistics: "verified", python: "verified", ml: "verified" }).readiness).toBe(100);
    expect(roleGap("data_analyst", { sql: "claimed", data_analysis: "claimed", statistics: "claimed", python: "claimed", ml: "claimed" }).readiness).toBe(0);
  });
  test("JD skill extraction", () => {
    expect(extractSkills("Must know Docker, SQL (PostgreSQL) and React.js; LLM experience a plus").sort()).toEqual(["docker", "genai", "react", "sql"]);
  });
  test("live JD skill aliases normalize and training proposals respect strict thresholds", () => {
    expect(extractSkills("We need PostgreSQL, containerization with Docker, and Kubernetes").sort()).toEqual(["docker", "kubernetes", "sql"]);
    expect(needsTrainingProposal(31, 14)).toBe(true);
    expect(needsTrainingProposal(30, 14)).toBe(false);
    expect(needsTrainingProposal(45, 15)).toBe(false);
  });
});
