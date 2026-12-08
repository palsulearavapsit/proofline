import { requireRole } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { impactRatiosFromCounts, MIN_GROUP, type GroupStat } from "@/lib/engine/fairness";
import { fairnessGroups } from "@/lib/services/metrics";
import { Card, PageHeader, Pill } from "@/components/ui";

const DIMS = [["gender", "Gender"], ["category", "Category"], ["branch", "Branch"]] as const;

function Table({ stats }: { stats: GroupStat[] }) {
  return (
    <table className="tbl">
      <thead><tr><th>Group</th><th>n</th><th>Selected</th><th>Rate</th><th>Impact ratio</th></tr></thead>
      <tbody>
        {stats.map((s) => (
          <tr key={s.group}>
            <td className="font-medium">{s.group}</td>
            <td className="font-mono text-xs">{s.n}</td>
            <td className="font-mono text-xs">{s.selected}</td>
            <td className="font-mono text-xs">{Math.round(s.rate * 100)}%</td>
            <td>
              <span className="flex items-center gap-2">
                <span className="relative h-2 w-24 rounded-full bg-line"><span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${Math.min(100, s.impactRatio * 100)}%`, background: s.flagged ? "var(--color-expired)" : s.watch ? "var(--color-observed)" : "var(--color-verified)" }} /><span className="absolute inset-y-[-3px] w-px bg-ink" style={{ left: "80%" }} title="0.8 threshold" /></span>
                <span className="font-mono text-xs">{s.impactRatio.toFixed(2)}</span>
                {s.flagged && <Pill tone="bad">review</Pill>}
                {s.watch && <Pill tone="warn">watch</Pill>}
                {s.lowSample && <Pill>n&lt;{MIN_GROUP}</Pill>}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function Fairness() {
  const u = await requireRole("officer", "dept_head");
  const sections = [
    { title: "Shortlisting (completed drives)", pending: false, key: "shortlisted" as const },
    { title: "Offers (completed drives)", pending: false, key: "offered" as const },
    { title: "Proposed shortlist awaiting approval", pending: true, key: "shortlisted" as const },
  ];
  const all = await withTenant(u.tenant_id, async (tx) => {
    const out: { title: string; dim: (typeof DIMS)[number][0]; stats: GroupStat[] }[] = [];
    for (const s of sections) {
      for (const [k] of DIMS) {
        const records = await fairnessGroups(tx, k, s.key, s.pending);
        out.push({ title: s.title, dim: k, stats: impactRatiosFromCounts(records) });
      }
    }
    return out;
  });
  const flattened = all.flatMap((s) => s.stats.map((g) => ({ ...g, where: s.title, dim: s.dim })));
  const flags = flattened.filter((g) => g.flagged).map((g) => `${g.where}: ${g.dim} ${g.group} (impact ratio ${g.impactRatio.toFixed(2)}, ${g.selected}/${g.n} selected)`);
  const watching = flattened.filter((g) => g.watch).length;

  return (
    <>
      <PageHeader eyebrow="Four-fifths rule · NYC LL 144 / EU AI Act direction" title="Fairness check">
        Groups below 0.8 of the best selection rate, with a statistically significant gap, are flagged for review. Others below 0.8 are on watch.
      </PageHeader>
      {flags.length > 0 ? (
        <div className="mb-5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-expired">
          <p className="font-medium">{flags.length} significant disparity flag(s) need review{watching ? ` · ${watching} more on watch (below 0.8, not yet significant)` : ""}</p>
          <ul className="mt-1 list-disc pl-5">{flags.map((f) => <li key={f}>{f}</li>)}</ul>
        </div>
      ) : <p className="mb-5 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-verified">No group falls below the four-fifths threshold.</p>}
      {sections.map((s) => (
        <section key={s.title} className="mb-6">
          <h2 className="mb-2 font-display text-xl font-bold">{s.title}</h2>
          <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
            {DIMS.map(([k, label]) => (
              <Card key={k} eyebrow={label}><Table stats={all.find((item) => item.title === s.title && item.dim === k)?.stats ?? []} /></Card>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
