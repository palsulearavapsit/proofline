import "server-only";
import { unstable_rethrow } from "next/navigation";
import { extractSkills, LANGUAGE_SKILLS } from "../taxonomy";
import { scoreCommitCoherence, type CommitIdentity } from "../engine/commit-coherence";

// Read-only, least-privilege ingestion: public endpoints only, no write scopes, no private repos.
const GH_USER = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;
const LC_USER = /^[a-z0-9_-]{1,40}$/i;

const ghCache = new Map<string, { data: unknown; etag: string | null; expiresAt: number }>();
const TTL_MS = 60_000;

export interface NewEvidence {
  type: "repo" | "leetcode";
  source: string;
  title: string;
  url: string;
  observed_at: string;
  details: Record<string, unknown>;
  skills: { skill: string; strength: number }[];
}

async function gh<T>(path: string): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "User-Agent": "placement-iq" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const cached = ghCache.get(path);
  if (cached && cached.expiresAt > Date.now()) return cached.data as T;
  if (cached?.etag) headers["If-None-Match"] = cached.etag;
  let res: Response;
  try {
    res = await fetch(`https://api.github.com${path}`, { headers, cache: "no-store", signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    unstable_rethrow(error);
    throw new Error(error instanceof Error && error.name === "TimeoutError"
      ? "GitHub took too long to respond. Try again later."
      : "Could not connect to GitHub. Try again later.");
  }
  if (res.status === 404) throw new Error("GitHub user not found. Check the username.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit reached. Try again later or set GITHUB_TOKEN.");
  if (res.status === 304 && cached) {
    cached.expiresAt = Date.now() + TTL_MS;
    return cached.data as T;
  }
  if (!res.ok) throw new Error(`GitHub returned ${res.status}`);
  try {
    const data = await res.json() as T;
    ghCache.set(path, { data, etag: res.headers.get("etag"), expiresAt: Date.now() + TTL_MS });
    return data;
  } catch {
    throw new Error("GitHub returned an unreadable response. Try again later.");
  }
}

interface GhRepo {
  name: string; html_url: string; fork: boolean; pushed_at: string; description: string | null; topics?: string[]; size: number;
  default_branch?: string; parent?: { full_name: string; default_branch: string } | null;
}
interface GhCommit {
  sha: string;
  commit: { author: { date: string; email: string; name: string } | null; committer: { date: string } | null };
  author: { login: string } | null;
}
interface GhCommitDetail {
  files?: { filename: string; status: string; additions: number; deletions: number; patch?: string }[];
}

async function commitHistory(username: string, repo: string): Promise<{ commits: GhCommit[]; truncated: boolean }> {
  const pages = await Promise.allSettled(
    Array.from({ length: 6 }, (_, index) => gh<GhCommit[]>(`/repos/${username}/${repo}/commits?per_page=100&page=${index + 1}`)),
  );
  const commits: GhCommit[] = [];
  for (const page of pages) {
    if (page.status === "fulfilled") commits.push(...page.value);
  }
  const first = pages.find((page) => page.status === "fulfilled");
  return { commits, truncated: pages.every((page) => page.status === "fulfilled") && commits.length >= 600 };
}

export async function ingestGithub(username: string, institutionalEmail: string, maxRepos = 6): Promise<NewEvidence[]> {
  if (!GH_USER.test(username)) throw new Error("That is not a valid GitHub username.");
  const repos = (await gh<GhRepo[]>(`/users/${username}/repos?per_page=50&sort=pushed`)).filter((r) => r.size > 0).slice(0, maxRepos);
  const out: NewEvidence[] = [];
  for (let start = 0; start < repos.length; start += 6) {
    const batch = repos.slice(start, start + 6);
    const settled = await Promise.allSettled(batch.map(async (repo) => {
      const [langsResult, historyResult, forkResult] = await Promise.allSettled([
        gh<Record<string, number>>(`/repos/${username}/${repo.name}/languages`),
        commitHistory(username, repo.name),
        repo.fork && repo.parent?.default_branch && repo.default_branch
          ? gh<{ ahead_by: number }>(`/repos/${repo.parent.full_name}/compare/${encodeURIComponent(repo.parent.default_branch)}...${encodeURIComponent(`${username}:${repo.default_branch}`)}`).then((comparison) => comparison.ahead_by)
          : Promise.resolve(null),
      ]);
      if (langsResult.status !== "fulfilled" || historyResult.status !== "fulfilled") throw langsResult.status === "rejected" ? langsResult.reason : historyResult.reason;
      const langs = langsResult.value;
      const history = historyResult.value;
      const forkAheadBy = forkResult.status === "fulfilled" ? forkResult.value : null;
      const { commits } = history;
      const commitIdentities: CommitIdentity[] = commits.map((commit) => ({
        date: commit.commit.author?.date ?? commit.commit.committer?.date ?? "",
        email: commit.commit.author?.email ?? null,
        login: commit.author?.login ?? null,
      }));
      const coherence = scoreCommitCoherence(commitIdentities, { username, email: institutionalEmail, fork: repo.fork, forkAheadBy });
      const latest = commits[0];
      const diff = latest ? await gh<GhCommitDetail>(`/repos/${username}/${repo.name}/commits/${latest.sha}`) : { files: [] };
      const changedFiles = (diff.files ?? []).map((file) => ({
        path: file.filename, status: file.status, additions: file.additions, deletions: file.deletions,
        patchExcerpt: file.patch?.slice(0, 500) ?? "",
      }));
      const codeFile = (diff.files ?? []).find((file) => /\.(?:[cm]?[jt]sx?)$/i.test(file.filename) && file.patch);
      const sourceSnippet = codeFile?.patch?.split("\n").filter((line) => !line.startsWith("@@") && !line.startsWith("\\"))
        .map((line) => line.startsWith("+") || line.startsWith(" ") ? line.slice(1) : "").filter(Boolean).join("\n").slice(0, 3000) ?? "";
      const total = Object.values(langs).reduce((a, b) => a + b, 0) || 1;
      const skills = new Map<string, number>();
      for (const [lang, bytes] of Object.entries(langs)) {
        const strength = Math.min(1, 0.3 * (bytes / total) + 0.7 * Math.min(1, bytes / 30_000));
        for (const sk of LANGUAGE_SKILLS[lang] ?? []) skills.set(sk, Math.max(skills.get(sk) ?? 0, Math.round(strength * 100) / 100));
      }
      for (const sk of extractSkills(`${repo.name.replace(/[-_]/g, " ")} ${repo.description ?? ""} ${(repo.topics ?? []).join(" ")}`)) skills.set(sk, Math.max(skills.get(sk) ?? 0, 0.5));
      if (commits.length) skills.set("git", Math.max(skills.get("git") ?? 0, Math.min(1, coherence.commitCount / 30)));
      return {
        type: "repo" as const, source: "GitHub", title: repo.name, url: repo.html_url, observed_at: repo.pushed_at,
        details: {
          languages: langs, commits: coherence.commitCount, historyTruncated: history.truncated,
          activeDays: coherence.activeDays, authoredPct: coherence.authoredPct, coherence, fork: repo.fork, forkAheadBy,
          diffSummary: {
            commit: latest?.sha ?? null, filesChanged: changedFiles.length,
            additions: changedFiles.reduce((sum, file) => sum + file.additions, 0),
            deletions: changedFiles.reduce((sum, file) => sum + file.deletions, 0),
            files: changedFiles.slice(0, 20),
          },
          sourcePath: codeFile?.filename ?? "", sourceSnippet, description: repo.description,
        },
        skills: [...skills].map(([skill, strength]) => ({ skill, strength })),
      } satisfies NewEvidence;
    }));
    for (const result of settled) if (result.status === "fulfilled") out.push(result.value);
  }
  return out;
}

export async function ingestLeetcode(username: string): Promise<NewEvidence> {
  if (!LC_USER.test(username)) throw new Error("That is not a valid LeetCode username.");
  const query = `query($u: String!) { matchedUser(username: $u) { submitStatsGlobal { acSubmissionNum { difficulty count } }
    tagProblemCounts { advanced { tagName problemsSolved } intermediate { tagName problemsSolved } fundamental { tagName problemsSolved } } } }`;
  let res: Response;
  try {
    res = await fetch("https://leetcode.com/graphql", {
      method: "POST", headers: { "Content-Type": "application/json", Referer: "https://leetcode.com" },
      body: JSON.stringify({ query, variables: { u: username } }), cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    unstable_rethrow(error);
    throw new Error(error instanceof Error && error.name === "TimeoutError"
      ? "LeetCode took too long to respond. Try again later."
      : "Could not connect to LeetCode. Try again later.");
  }
  if (!res.ok) throw new Error(`LeetCode returned ${res.status}. Their public API sometimes blocks servers; try again later.`);
  let json: { data?: { matchedUser?: { submitStatsGlobal: { acSubmissionNum: { difficulty: string; count: number }[] }; tagProblemCounts: Record<string, { tagName: string; problemsSolved: number }[]> } | null } };
  try {
    json = await res.json();
  } catch {
    throw new Error("LeetCode returned an unreadable response. Try again later.");
  }
  const u = json.data?.matchedUser;
  if (!u) throw new Error("LeetCode user not found.");
  const n = (d: string) => u.submitStatsGlobal.acSubmissionNum.find((x) => x.difficulty === d)?.count ?? 0;
  const solved = n("All");
  const tags = Object.values(u.tagProblemCounts).flat();
  const database = tags.filter((t) => /database/i.test(t.tagName)).reduce((a, t) => a + t.problemsSolved, 0);
  return {
    type: "leetcode", source: "LeetCode", title: `LeetCode: ${solved} problems solved`, url: `https://leetcode.com/u/${username}/`, observed_at: new Date().toISOString(),
    details: { solved, easy: n("Easy"), medium: n("Medium"), hard: n("Hard"), database },
    skills: [{ skill: "dsa", strength: Math.min(1, solved / 200) }, ...(database >= 8 ? [{ skill: "sql", strength: Math.min(1, database / 20) }] : [])],
  };
}
