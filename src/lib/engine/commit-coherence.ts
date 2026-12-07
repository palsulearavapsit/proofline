import { DEFAULT_CONFIG, type EngineConfig } from "./skills";

export interface CommitIdentity {
  date: string;
  email: string | null;
  login: string | null;
}

export interface CommitCoherence {
  commitCount: number;
  activeDays: number;
  authoredCommits: number;
  authoredPct: number;
  authorVerified: boolean;
  singleCommitDump: boolean;
  zeroHistoryFork: boolean;
  coherent: boolean;
  cadence: "incremental" | "single_commit" | "zero_history_fork" | "sparse";
}

export function scoreCommitCoherence(
  commits: CommitIdentity[],
  identity: { username: string; email: string; fork: boolean; forkAheadBy?: number | null },
  cfg: EngineConfig = DEFAULT_CONFIG,
): CommitCoherence {
  const username = identity.username.trim().toLowerCase();
  const email = identity.email.trim().toLowerCase();
  const authoredCommits = commits.filter((commit) =>
    Boolean(username && commit.login?.trim().toLowerCase() === username) ||
    Boolean(email && commit.email?.trim().toLowerCase() === email),
  ).length;
  const activeDays = new Set(
    commits.map((commit) => {
      const timestamp = Date.parse(commit.date);
      return Number.isNaN(timestamp) ? "" : new Date(timestamp).toISOString().slice(0, 10);
    }).filter(Boolean),
  ).size;
  const authoredPct = commits.length ? Math.round((authoredCommits / commits.length) * 100) : 0;
  const authorVerified = commits.length > 0 && authoredPct >= cfg.repoCoherence.minAuthoredPct;
  const singleCommitDump = commits.length === 1;
  const zeroHistoryFork = identity.fork && identity.forkAheadBy === 0;
  const coherent = commits.length >= cfg.repoCoherence.minCommits &&
    activeDays >= cfg.repoCoherence.minActiveDays &&
    authoredPct >= cfg.repoCoherence.minAuthoredPct &&
    !zeroHistoryFork;

  return {
    commitCount: commits.length,
    activeDays,
    authoredCommits,
    authoredPct,
    authorVerified,
    singleCommitDump,
    zeroHistoryFork,
    coherent,
    cadence: zeroHistoryFork ? "zero_history_fork" : singleCommitDump ? "single_commit" : coherent ? "incremental" : "sparse",
  };
}
