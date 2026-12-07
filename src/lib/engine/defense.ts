export interface DefenseTransition {
  status: "passed" | "failed";
  passed: number;
  total: number;
  verifiedAt: string | null;
  expiresAt: string | null;
}

export function defenseTransition(passed: number, total: number, now = new Date()): DefenseTransition {
  const allPassed = total > 0 && passed === total;
  if (!allPassed) return { status: "failed", passed, total, verifiedAt: null, expiresAt: null };

  const expiresAt = new Date(now);
  expiresAt.setUTCFullYear(expiresAt.getUTCFullYear() + 1);
  return {
    status: "passed",
    passed,
    total,
    verifiedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

const DEFENSE_TESTS = [
  { input: [[1, 2, 3, 4]], expected: 6 },
  { input: [[]], expected: 0 },
  { input: [[-2, 2, 10]], expected: 10 },
  { input: [[0, 5, 8]], expected: 8 },
  { input: [[2, 2, 3, 7]], expected: 4 },
];

export function createDefenseChallenge(details: Record<string, unknown>, skillName: string) {
  const sourceSnippet = typeof details.sourceSnippet === "string" ? details.sourceSnippet.slice(0, 3000) : "";
  const sourcePath = typeof details.sourcePath === "string" ? details.sourcePath : "";
  const fixture = `function sumEvenFromRepoExample(values) {
  return values.filter((value) => value % 2 === 0).reduce((sum, value) => sum + value, 0);
}`;

  return {
    title: `Edge-case refactor · ${skillName}`,
    prompt: `In two minutes, implement solve(nums) to return the sum of all even numbers. Handle empty arrays, zero, negative values, and repeated values correctly. This is a focused ${skillName} skills check; it is not an AI-code detector.`,
    starter: "function solve(nums) {\n  // Return the sum of even numbers, including zero and negatives.\n}",
    tests: DEFENSE_TESTS,
    sourceSnippet: sourceSnippet || fixture,
    sourcePath: sourceSnippet ? sourcePath : "Proofline deterministic fixture (repository snippet unavailable)",
  };
}
