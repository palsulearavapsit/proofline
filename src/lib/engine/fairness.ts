// Adverse-impact analysis: four-fifths rule (as in NYC Local Law 144 bias audits) paired with a two-proportion
// z-test, so small-sample noise is shown as "watch" rather than flagged as a disparity.
export interface GroupStat {
  group: string;
  n: number;
  selected: number;
  rate: number; // 0-1
  impactRatio: number; // rate / reference group's rate
  significant: boolean; // reference vs this group, |z| >= 1.96 (p < 0.05)
  flagged: boolean; // ratio < threshold AND significant AND enough people
  watch: boolean; // ratio < threshold but not (yet) significant
  lowSample: boolean;
}

export const MIN_GROUP = 5;
const Z_95 = 1.96;

export function impactRatiosFromCounts(
  groups: { group: string; n: number; selected: number }[],
  threshold = 0.8,
): GroupStat[] {
  const stats = groups.map(({ group, n, selected }) => ({ group, n, selected, rate: n ? selected / n : 0 }));
  // Reference = highest-rate group with enough people to be meaningful.
  const ref = stats.filter((s) => s.n >= MIN_GROUP).sort((a, b) => b.rate - a.rate)[0];
  return stats
    .map((s) => {
      const impactRatio = ref && ref.rate > 0 ? s.rate / ref.rate : 1;
      const lowSample = s.n < MIN_GROUP;
      let significant = false;
      if (ref && ref !== s) {
        const pool = (ref.selected + s.selected) / (ref.n + s.n);
        const se = Math.sqrt(pool * (1 - pool) * (1 / ref.n + 1 / s.n));
        significant = se > 0 && (ref.rate - s.rate) / se >= Z_95;
      }
      const below = !lowSample && impactRatio < threshold;
      return { ...s, impactRatio: Math.round(impactRatio * 100) / 100, significant, lowSample, flagged: below && significant, watch: below && !significant };
    })
    .sort((a, b) => a.impactRatio - b.impactRatio);
}

export function impactRatios(records: { group: string; selected: boolean }[], threshold = 0.8): GroupStat[] {
  const m = new Map<string, { n: number; s: number }>();
  for (const r of records) {
    const g = m.get(r.group) ?? { n: 0, s: 0 };
    g.n++;
    if (r.selected) g.s++;
    m.set(r.group, g);
  }
  return impactRatiosFromCounts(
    [...m].map(([group, { n, s }]) => ({ group, n, selected: s })),
    threshold,
  );
}
