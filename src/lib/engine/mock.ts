import { int, pick, rng, shuffle } from "../rand";
import { skillName } from "../taxonomy";
import type { MachineTestRef } from "./sql";

// ---------- Aptitude: parametric generators, so the bank is large and every student's 30-question set differs ----------
export interface AptQ {
  topic: string;
  prompt: string;
  options: string[];
  answer: string;
}

type Gen = (r: () => number) => { prompt: string; answer: number | string; distract: (number | string)[] };

const near = (r: () => number, x: number, step = 1): number[] => shuffle(r, [x + step, x - step, x + 2 * step, x * 2, x + 3 * step]).filter((v) => v !== x && v > 0).slice(0, 3);

const GENS: Record<string, Gen> = {
  Percentages: (r) => { const p = pick(r, [5, 10, 12, 15, 20, 25, 30, 40]); const n = int(r, 4, 40) * 20; const a = (p * n) / 100; return { prompt: `What is ${p}% of ${n}?`, answer: a, distract: near(r, a, Math.max(1, Math.round(a / 10))) }; },
  "Profit & loss": (r) => { const cp = int(r, 4, 30) * 50; const p = pick(r, [10, 20, 25, 30, 40]); const a = cp + (cp * p) / 100; return { prompt: `An item bought for ₹${cp} is sold at a ${p}% profit. What is the selling price (₹)?`, answer: a, distract: near(r, a, cp / 10) }; },
  "Time & work": (r) => { const [x, y, a] = pick(r, [[6, 12, 4], [10, 15, 6], [12, 24, 8], [20, 30, 12], [4, 12, 3], [15, 30, 10], [12, 36, 9], [24, 40, 15]] as const); return { prompt: `A finishes a job in ${x} days and B in ${y} days. How many days do they take working together?`, answer: a, distract: near(r, a, 1) }; },
  "Speed & distance": (r) => { const v = pick(r, [36, 54, 72, 90, 108]); const tt = int(r, 6, 20); const L = (tt * v * 5) / 18; return { prompt: `A train ${L} m long runs at ${v} km/h. How many seconds does it take to cross a pole?`, answer: tt, distract: near(r, tt, 2) }; },
  Ratios: (r) => { const a = int(r, 2, 7), b = int(r, 1, a - 1 || 1) || 1; const k = int(r, 10, 60) * 10; const total = (a + b) * k; return { prompt: `₹${total} is divided between P and Q in the ratio ${a}:${b}. What is P's share (₹)?`, answer: a * k, distract: near(r, a * k, k) }; },
  "Number series": (r) => {
    if (r() < 0.5) { const s = int(r, 2, 20), d = int(r, 3, 12); const xs = [0, 1, 2, 3, 4].map((i) => s + i * d); return { prompt: `Find the next number: ${xs.join(", ")}, ?`, answer: s + 5 * d, distract: near(r, s + 5 * d, d) }; }
    const s = int(r, 2, 5), q = int(r, 2, 3); const xs = [0, 1, 2, 3].map((i) => s * q ** i); return { prompt: `Find the next number: ${xs.join(", ")}, ?`, answer: s * q ** 4, distract: near(r, s * q ** 4, s * q) };
  },
  Averages: (r) => { const avg = int(r, 20, 60), y = int(r, 10, 40); const tot = 5 * avg - y; const a = tot % 4 === 0 ? tot / 4 : null; const yy = a == null ? y + (tot % 4) : y; const ans = (5 * avg - yy) / 4; return { prompt: `The average of 5 numbers is ${avg}. If ${yy} is removed, what is the average of the remaining 4?`, answer: ans, distract: near(r, ans, 2) }; },
  "Simple interest": (r) => { const p = int(r, 2, 20) * 1000, rt = pick(r, [5, 6, 8, 10, 12]), t = int(r, 2, 5); const a = (p * rt * t) / 100; return { prompt: `What is the simple interest on ₹${p} at ${rt}% per year for ${t} years (₹)?`, answer: a, distract: near(r, a, p / 100) }; },
  "Coding-decoding": (r) => {
    const k = int(r, 1, 3); const words = ["CAT", "DOG", "SUN", "PEN", "BOX", "MAP", "KEY", "JAR"]; const [w1, w2] = shuffle(r, words);
    const enc = (w: string, s: number) => w.split("").map((c) => String.fromCharCode(((c.charCodeAt(0) - 65 + s + 26) % 26) + 65)).join("");
    return { prompt: `If ${w1} is coded as ${enc(w1, k)}, how is ${w2} coded?`, answer: enc(w2, k), distract: [enc(w2, k + 1), enc(w2, -k), enc(w2.split("").reverse().join(""), k)] };
  },
  Probability: (r) => { const s = int(r, 4, 10); const ways = 6 - Math.abs(7 - s); return { prompt: `Two fair dice are rolled. What is the probability that the sum is ${s}?`, answer: `${ways}/36`, distract: [`${ways + 1}/36`, `${Math.max(1, ways - 1)}/36`, `${ways}/12`] }; },
};

export const APT_TOPICS = Object.keys(GENS);

export function generateAptitudeBank(seed: string, perTopic = 12): AptQ[] {
  const r = rng(seed);
  const out: AptQ[] = [];
  for (const topic of APT_TOPICS) {
    const seen = new Set<string>();
    for (let tries = 0; out.filter((q) => q.topic === topic).length < perTopic && tries < perTopic * 6; tries++) {
      const g = GENS[topic](r);
      if (seen.has(g.prompt)) continue;
      seen.add(g.prompt);
      const ans = String(g.answer);
      const pool = [...new Set(g.distract.map(String))].filter((d) => d !== ans).slice(0, 3);
      // Distractors can collide with the answer; pad with nearby values so there are always 4 distinct options.
      const isNum = /^-?\d+(\.\d+)?$/.test(ans);
      for (let k = 1; pool.length < 3 && k < 50; k++) {
        const step = Math.max(1, Math.round(Math.abs(Number(ans)) / 10));
        const cand = isNum ? String(Number(ans) + k * step) : /\d/.test(ans) ? ans.replace(/\d+/, (m) => String(Number(m) + k)) : `${ans}${String.fromCharCode(64 + k)}`;
        if (cand !== ans && !pool.includes(cand)) pool.push(cand);
      }
      const opts = shuffle(r, [ans, ...pool]);
      out.push({ topic, prompt: g.prompt, options: opts, answer: ans });
    }
  }
  return out;
}

/** 30 questions, stratified across topics, in an order unique to this student + attempt. */
export function pickAptitudeSet<T extends { id: number; topic: string }>(bank: T[], seed: string, n = 30): T[] {
  const r = rng(seed);
  const byTopic = new Map<string, T[]>();
  for (const q of shuffle(r, bank)) byTopic.set(q.topic, [...(byTopic.get(q.topic) ?? []), q]);
  const out: T[] = [];
  while (out.length < n && [...byTopic.values()].some((v) => v.length)) {
    for (const v of byTopic.values()) if (v.length && out.length < n) out.push(v.shift()!);
  }
  return shuffle(r, out);
}

// ---------- Machine test: JavaScript problems graded in a QuickJS sandbox ----------
export interface CodingProblem {
  topic: string;
  title: string;
  prompt: string;
  starter: string;
  difficulty: "easy" | "medium";
  tests: { input: unknown[]; expected: unknown }[];
}

export const CODING_BANK: CodingProblem[] = [
  { topic: "Arrays", title: "Sum of evens", difficulty: "easy", prompt: "Return the sum of all even numbers in the array `nums`.", starter: "function solve(nums) {\n  \n}", tests: [{ input: [[1, 2, 3, 4]], expected: 6 }, { input: [[]], expected: 0 }, { input: [[7, 9]], expected: 0 }, { input: [[-2, 2, 10]], expected: 10 }, { input: [[0, 5, 8]], expected: 8 }] },
  { topic: "Strings", title: "Reverse words", difficulty: "easy", prompt: "Given a sentence `s`, return the words in reverse order separated by single spaces. Ignore extra spaces.", starter: "function solve(s) {\n  \n}", tests: [{ input: ["hello world"], expected: "world hello" }, { input: ["  a  b c "], expected: "c b a" }, { input: ["one"], expected: "one" }, { input: ["the sky is blue"], expected: "blue is sky the" }, { input: [""], expected: "" }] },
  { topic: "Searching", title: "Insert position", difficulty: "easy", prompt: "Given a sorted array `nums` and a `target`, return the index of target, or the index where it would be inserted.", starter: "function solve(nums, target) {\n  \n}", tests: [{ input: [[1, 3, 5, 6], 5], expected: 2 }, { input: [[1, 3, 5, 6], 2], expected: 1 }, { input: [[1, 3, 5, 6], 7], expected: 4 }, { input: [[], 3], expected: 0 }, { input: [[1, 3], 0], expected: 0 }] },
  { topic: "Hashing", title: "First unique character", difficulty: "easy", prompt: "Return the index of the first non-repeating character in `s`, or -1 if none exists.", starter: "function solve(s) {\n  \n}", tests: [{ input: ["leetcode"], expected: 0 }, { input: ["loveleetcode"], expected: 2 }, { input: ["aabb"], expected: -1 }, { input: ["z"], expected: 0 }, { input: ["abcab"], expected: 2 }] },
  { topic: "Hashing", title: "Two sum", difficulty: "medium", prompt: "Return the indices [i, j] (i < j) of the two numbers in `nums` that add up to `target`. Exactly one answer exists.", starter: "function solve(nums, target) {\n  \n}", tests: [{ input: [[2, 7, 11, 15], 9], expected: [0, 1] }, { input: [[3, 2, 4], 6], expected: [1, 2] }, { input: [[3, 3], 6], expected: [0, 1] }, { input: [[1, 5, 9, 4], 13], expected: [2, 3] }, { input: [[-1, 8, 2], 1], expected: [0, 2] }] },
  { topic: "Stacks", title: "Balanced brackets", difficulty: "medium", prompt: "Return true if the brackets ()[]{} in `s` are balanced and correctly nested.", starter: "function solve(s) {\n  \n}", tests: [{ input: ["()[]{}"], expected: true }, { input: ["(]"], expected: false }, { input: ["{[()]}"], expected: true }, { input: ["(("], expected: false }, { input: [""], expected: true }] },
  { topic: "Sliding window", title: "Longest unique substring", difficulty: "medium", prompt: "Return the length of the longest substring of `s` without repeating characters.", starter: "function solve(s) {\n  \n}", tests: [{ input: ["abcabcbb"], expected: 3 }, { input: ["bbbbb"], expected: 1 }, { input: ["pwwkew"], expected: 3 }, { input: [""], expected: 0 }, { input: ["dvdf"], expected: 3 }] },
  { topic: "Sorting", title: "Merge intervals", difficulty: "medium", prompt: "Merge all overlapping intervals in `intervals` (each [start, end]) and return them sorted by start.", starter: "function solve(intervals) {\n  \n}", tests: [{ input: [[[1, 3], [2, 6], [8, 10]]], expected: [[1, 6], [8, 10]] }, { input: [[[1, 4], [4, 5]]], expected: [[1, 5]] }, { input: [[]], expected: [] }, { input: [[[5, 6], [1, 2]]], expected: [[1, 2], [5, 6]] }, { input: [[[1, 10], [2, 3]]], expected: [[1, 10]] }] },
];

export function pickCodingSet(seed: string): number[] {
  const r = rng(seed);
  const easy = CODING_BANK.map((p, i) => [p, i] as const).filter(([p]) => p.difficulty === "easy");
  const med = CODING_BANK.map((p, i) => [p, i] as const).filter(([p]) => p.difficulty === "medium");
  return [pick(r, easy)[1], pick(r, med)[1]];
}

export function pickMachineSet(seed: string): MachineTestRef[] {
  const r = rng(`${seed}:machine`);
  const javascript = pickCodingSet(seed);
  return [
    { language: "javascript", problemIndex: pick(r, javascript) },
    { language: "sql", problemIndex: 0 },
  ];
}

// ---------- Interview: role questions scored against a concept rubric ----------
export interface InterviewTemplate {
  topic: string;
  prompt: string;
  rubric: string[][]; // concept groups; any synonym in a group counts. First item is the concept's display name.
}

export const INTERVIEW_TEMPLATES: InterviewTemplate[] = [
  { topic: "sql", prompt: "How would you speed up a slow SQL query that filters a large orders table by customer and date?", rubric: [["index", "indexes", "indexing"], ["execution plan", "explain", "query plan"], ["composite index", "multi-column"], ["avoid select *", "select only", "columns needed"]] },
  { topic: "sql", prompt: "Explain normalization and when you might deliberately denormalize.", rubric: [["redundancy", "duplicate data"], ["normal form", "1nf", "2nf", "3nf"], ["anomal", "update anomaly"], ["read performance", "reporting", "joins are expensive", "faster reads"]] },
  { topic: "sql", prompt: "What are ACID transactions and why do they matter for a payments table?", rubric: [["atomic", "all or nothing"], ["consisten"], ["isolation", "concurrent"], ["durab", "survives crash", "persist"]] },
  { topic: "rest", prompt: "Design the REST endpoints for a library system's books and loans.", rubric: [["get", "post", "put", "patch", "delete"], ["resource", "nouns", "/books"], ["status code", "201", "404", "400"], ["pagination", "limit", "page"]] },
  { topic: "rest", prompt: "How would you make an API endpoint idempotent and safe to retry?", rubric: [["idempoten"], ["idempotency key", "request id", "unique key"], ["retry", "retries"], ["put", "same result"]] },
  { topic: "system_design", prompt: "How would you design a URL shortener that handles a million redirects a day?", rubric: [["hash", "base62", "short code", "encode"], ["cache", "redis"], ["database", "key-value", "store"], ["scale", "load balancer", "replica", "shard"]] },
  { topic: "system_design", prompt: "When would you add a cache, and what can go wrong with it?", rubric: [["read-heavy", "frequent reads", "latency"], ["invalidation", "stale"], ["ttl", "expiry", "expire"], ["eviction", "lru", "memory"]] },
  { topic: "oop", prompt: "Explain the four pillars of OOP with a short example.", rubric: [["encapsulation"], ["inheritance"], ["polymorphism"], ["abstraction"]] },
  { topic: "dsa", prompt: "When would you choose a hash map over a sorted array, and what are the costs?", rubric: [["o(1)", "constant time"], ["o(log n)", "binary search"], ["order", "sorted", "range"], ["memory", "space", "collision"]] },
  { topic: "dsa", prompt: "Walk through how you would detect a cycle in a linked list.", rubric: [["two pointer", "slow and fast", "floyd", "tortoise"], ["o(n)"], ["o(1) space", "constant space", "no extra"], ["hash set", "visited"]] },
  { topic: "javascript", prompt: "Explain the event loop and how promises are scheduled.", rubric: [["call stack", "stack"], ["microtask"], ["macrotask", "task queue", "settimeout"], ["non-blocking", "single thread", "single-threaded"]] },
  { topic: "javascript", prompt: "What is a closure, and where have you used one?", rubric: [["lexical", "scope"], ["function returns", "inner function", "returns a function"], ["remember", "retain", "captures"], ["private", "counter", "memoiz", "callback"]] },
  { topic: "react", prompt: "Why does React need keys in lists, and what goes wrong without them?", rubric: [["reconcil", "diff"], ["identity", "identify", "unique"], ["state", "re-render", "rerender"], ["index", "array index"]] },
  { topic: "react", prompt: "When would you use useEffect versus deriving a value during render?", rubric: [["side effect", "fetch", "subscription"], ["derive", "computed", "during render"], ["dependency", "dependencies"], ["cleanup", "unmount"]] },
  { topic: "html_css", prompt: "How do you make a page layout responsive and accessible?", rubric: [["media quer", "breakpoint"], ["flexbox", "grid"], ["semantic", "aria", "alt text", "label"], ["contrast", "keyboard", "focus"]] },
  { topic: "testing", prompt: "How do you decide what to unit test versus integration test?", rubric: [["unit", "isolated", "single function"], ["integration", "together", "database", "api"], ["mock", "stub"], ["edge case", "boundary", "error"]] },
  { topic: "python", prompt: "What's the difference between a list and a tuple, and when does it matter?", rubric: [["mutable"], ["immutable"], ["hashable", "dictionary key", "dict key"], ["performance", "memory", "faster"]] },
  { topic: "statistics", prompt: "Explain a p-value to a product manager.", rubric: [["null hypothesis"], ["probability"], ["chance", "random"], ["significan", "0.05", "threshold"]] },
  { topic: "statistics", prompt: "Mean versus median: when is each misleading?", rubric: [["outlier", "skew"], ["average", "mean"], ["middle", "median"], ["salary", "income", "distribution"]] },
  { topic: "data_analysis", prompt: "You get a messy sales CSV. How do you clean it before analysis?", rubric: [["missing", "null", "nan"], ["duplicate"], ["data type", "format", "dates", "parse"], ["outlier", "validate", "sanity"]] },
  { topic: "ml", prompt: "How do you detect and fix overfitting?", rubric: [["train", "validation", "test set"], ["regulariz", "l1", "l2", "dropout"], ["cross-validation", "cross validation", "k-fold"], ["more data", "simpler model", "early stopping"]] },
  { topic: "ml", prompt: "Precision vs recall: which would you optimise for fraud detection and why?", rubric: [["precision"], ["recall"], ["false positive"], ["false negative", "miss fraud"]] },
  { topic: "dl", prompt: "Why do we use activation functions, and why is ReLU popular?", rubric: [["non-linear", "nonlinear"], ["relu"], ["vanishing gradient"], ["sigmoid", "tanh"]] },
  { topic: "genai", prompt: "How does retrieval-augmented generation (RAG) reduce hallucinations?", rubric: [["retriev", "search"], ["embedding", "vector"], ["context", "prompt", "grounding"], ["citation", "source", "evaluate"]] },
  { topic: "linux", prompt: "A server is slow. Which Linux commands do you reach for first?", rubric: [["top", "htop"], ["df", "disk"], ["free", "memory"], ["logs", "journalctl", "tail", "/var/log"]] },
  { topic: "docker", prompt: "What's the difference between a Docker image and a container, and how do you keep images small?", rubric: [["image", "template", "blueprint"], ["container", "running instance"], ["multi-stage", "multistage"], ["slim", "alpine", "layers", "cache"]] },
  { topic: "cloud", prompt: "How would you deploy a web app on AWS so it survives one server failing?", rubric: [["load balancer", "elb", "alb"], ["auto scaling", "autoscaling"], ["multiple", "availability zone", "multi-az"], ["health check"]] },
  { topic: "cicd", prompt: "Describe a CI/CD pipeline you'd set up for a team of five.", rubric: [["build"], ["test", "tests"], ["deploy", "release"], ["rollback", "staging", "review", "approval"]] },
  { topic: "os_networks", prompt: "What happens when you type a URL in the browser and press Enter?", rubric: [["dns"], ["tcp", "handshake"], ["tls", "https", "ssl"], ["http request", "response", "render"]] },
];

export function scoreAnswer(answer: string, rubric: string[][]): { score: number; hit: string[]; missed: string[] } {
  const a = answer.toLowerCase();
  const hit: string[] = [], missed: string[] = [];
  for (const g of rubric) (g.some((k) => a.includes(k.toLowerCase())) ? hit : missed).push(g[0]);
  return { score: Math.round((4 * hit.length) / rubric.length), hit, missed };
}

// ---------- Report ----------
export interface MockReport {
  rounds: { name: string; score: number; max: number }[];
  totalPct: number;
  weak: { skill: string; label: string; why: string }[];
  summary: string;
}

export function buildReport(input: {
  aptitude: { topic: string; correct: boolean }[];
  coding: { title: string; topic: string; passed: number; total: number }[];
  interview: { topic: string; score: number; missed: string[] }[];
}): MockReport {
  const aScore = input.aptitude.filter((q) => q.correct).length;
  const cScore = input.coding.reduce((a, c) => a + Math.round((10 * c.passed) / c.total), 0);
  const iScore = input.interview.reduce((a, q) => a + q.score, 0);
  const iMax = input.interview.length * 4;
  const weak: MockReport["weak"] = [];

  const byTopic = new Map<string, { n: number; c: number }>();
  for (const q of input.aptitude) {
    const t = byTopic.get(q.topic) ?? { n: 0, c: 0 };
    byTopic.set(q.topic, { n: t.n + 1, c: t.c + (q.correct ? 1 : 0) });
  }
  const weakApt = [...byTopic].filter(([, v]) => v.n >= 2 && v.c / v.n < 0.5).map(([k, v]) => `${k} (${v.c}/${v.n})`);
  if (aScore < 18 || weakApt.length) weak.push({ skill: "aptitude", label: "Aptitude", why: `Aptitude ${aScore}/30.${weakApt.length ? ` Lost most marks in ${weakApt.join(", ")}.` : ""}` });

  const javascriptRuns = input.coding.filter((result) => result.topic !== "sql");
  const javascriptScore = javascriptRuns.reduce((sum, result) => sum + Math.round((10 * result.passed) / Math.max(1, result.total)), 0);
  const lost = javascriptRuns.filter((c) => c.passed < c.total);
  if (javascriptRuns.length && javascriptScore < javascriptRuns.length * 7) {
    weak.push({ skill: "dsa", label: "Problem solving", why: `JavaScript machine test ${javascriptScore}/${javascriptRuns.length * 10}. ${lost.map((c) => `"${c.title}" passed ${c.passed}/${c.total} tests`).join("; ")}.` });
  }
  const sqlRuns = input.coding.filter((result) => result.topic === "sql");
  if (sqlRuns.length) {
    const passed = sqlRuns.reduce((sum, result) => sum + result.passed, 0);
    const total = sqlRuns.reduce((sum, result) => sum + result.total, 0);
    if (passed / Math.max(1, total) < 0.6) {
      weak.push({ skill: "sql", label: "SQL", why: `SQL machine test passed ${passed}/${total} hidden datasets. Review joins, aggregation and edge cases.` });
    }
  }

  const byITopic = new Map<string, { s: number; m: number; missed: string[] }>();
  for (const q of input.interview) {
    const t = byITopic.get(q.topic) ?? { s: 0, m: 0, missed: [] };
    byITopic.set(q.topic, { s: t.s + q.score, m: t.m + 4, missed: [...t.missed, ...q.missed] });
  }
  for (const [topic, v] of byITopic) {
    if (v.s / v.m >= 0.5) continue;
    const why = `Interview: ${v.s}/${v.m} on ${skillName(topic)}. Didn't cover: ${[...new Set(v.missed)].join(", ")}.`;
    const same = weak.find((w) => w.skill === topic); // e.g. DSA weak in both machine test and interview
    if (same) same.why += ` ${why}`;
    else weak.push({ skill: topic, label: skillName(topic), why });
  }

  const total = aScore + cScore + iScore, max = 30 + 20 + iMax;
  return {
    rounds: [{ name: "Aptitude", score: aScore, max: 30 }, { name: "Machine test", score: cScore, max: 20 }, { name: "Interview", score: iScore, max: iMax }],
    totalPct: Math.round((total / max) * 100),
    weak,
    summary: weak.length ? `Weak in ${weak.map((w) => w.label).join(" + ")}.` : "No weak areas this round. Strong across all three rounds.",
  };
}
