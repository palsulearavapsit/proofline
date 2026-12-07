import { requireRole } from "@/lib/auth";
import { rows, withTenant } from "@/lib/db";
import { decideAction } from "@/app/actions/officer";
import { Card, Empty, Flash, PageHeader, Pill, fmtDateTime } from "@/components/ui";

interface Action { id: number; agent: string; kind: string; summary: string; explanation: string[]; affects_candidacy: boolean; status: string; reviewed_by: string | null; review_note: string | null; created_at: string; payload: Record<string, unknown> }

export default async function Agents({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  const u = await requireRole("officer", "dept_head");
  const all = await withTenant(u.tenant_id, (tx) => rows<Action>(tx, "select * from agent_actions order by created_at desc limit 80"));
  const pending = all.filter((a) => a.status === "proposed");
  const log = all.filter((a) => a.status !== "proposed");

  return (
    <>
      <PageHeader eyebrow="AI helps, human decides" title="Approvals">
        Agents propose. Anything that touches a student&rsquo;s chances waits for you.
      </PageHeader>
      <Flash msg={msg} />
      <div className="divide-y divide-line border-b border-line">
        {pending.length ? pending.map((a) => (
          <Card key={a.id} className="py-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="max-w-3xl">
                <p className="eyebrow">{a.agent} · {a.kind} · {fmtDateTime(a.created_at)}</p>
                <p className="mt-1 font-display text-lg font-bold leading-snug">{a.summary}</p>
                {a.affects_candidacy && <Pill tone="warn">Affects candidacy: T&amp;P officer only</Pill>}
                {a.kind === "drive.allocate" && (
                  <p className="mt-2 text-sm text-ink-2">
                    Requested capacity: <strong>{String(a.payload.capacity ?? "—")}</strong>
                    {Array.isArray(a.payload.round_structure) && a.payload.round_structure.length > 0 && <> · rounds: <strong>{(a.payload.round_structure as string[]).join(" → ")}</strong></>}
                    {" · "}Proposed: {new Date(String(a.payload.starts_at)).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}
                  </p>
                )}
                <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-ink-2">{a.explanation.map((e, i) => <li key={i}>{e}</li>)}</ul>
              </div>
              <form action={decideAction} className="flex w-full flex-col gap-2 sm:w-64">
                <input type="hidden" name="action" value={a.id} />
                <input name="note" className="input" placeholder="Note (optional)" aria-label="Review note" />
                <div className="flex gap-2">
                  <button name="decision" value="approve" className="btn btn-ok flex-1">Approve</button>
                  <button name="decision" value="reject" className="btn btn-danger flex-1">Reject</button>
                </div>
              </form>
            </div>
          </Card>
        )) : <Empty>No proposals waiting. Run an agent from Industry demand, Students, Drives or Company outreach.</Empty>}
      </div>

      <Card className="mt-6" eyebrow="Every agent action is logged" title="Agent activity log">
        <table className="tbl">
          <thead><tr><th>When</th><th>Agent</th><th>Action</th><th>Outcome</th></tr></thead>
          <tbody>
            {log.map((a) => (
              <tr key={a.id}>
                <td className="whitespace-nowrap font-mono text-xs">{fmtDateTime(a.created_at)}</td>
                <td className="font-mono text-xs">{a.agent}</td>
                <td>{a.summary}</td>
                <td><Pill tone={a.status === "approved" ? "good" : a.status === "rejected" ? "bad" : "neutral"}>{a.status.replace("_", " ")}</Pill>{a.reviewed_by && <span className="block text-xs text-ink-2">by {a.reviewed_by}{a.review_note ? `: ${a.review_note}` : ""}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
