import { createHash } from "node:crypto";

export interface AuditQuery {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** JSON with sorted keys, so the hash survives jsonb's key reordering. */
export function canonical(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

export interface AuditEntry {
  seq: number;
  ts: string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  data: unknown;
}

export function hashEntry(prev: string, e: AuditEntry): string {
  return createHash("sha256").update(prev + canonical(e)).digest("hex");
}

export const GENESIS = "0".repeat(64);

/** Append one entry to the tenant's hash chain. Each hash covers the previous hash, so editing any row breaks every later link. */
export async function audit(
  tx: AuditQuery, tenantId: string, actor: string, action: string, entity: string, entityId: string | number | null, data: unknown = {},
): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(hashtext($1))", [`proofline:audit:${tenantId}`]);
  const last = (await tx.query<{ seq: string; hash: string }>(
    "select seq, hash from audit_log where tenant_id = $1 order by seq desc limit 1", [tenantId],
  )).rows[0];
  const entry: AuditEntry = {
    seq: last ? Number(last.seq) + 1 : 1,
    ts: new Date().toISOString(),
    actor, action, entity,
    entity_id: entityId == null ? null : String(entityId),
    data: JSON.parse(JSON.stringify(data ?? {})),
  };
  const prev = last?.hash ?? GENESIS;
  await tx.query(
    "insert into audit_log (seq, tenant_id, ts, actor, action, entity, entity_id, data, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (tenant_id, seq) do nothing",
    [entry.seq, tenantId, entry.ts, actor, action, entity, entry.entity_id, JSON.stringify(entry.data), prev, hashEntry(prev, entry)],
  );
}

export interface ChainRow {
  seq: string | number;
  ts: Date | string;
  actor: string;
  action: string;
  entity: string;
  entity_id: string | null;
  data: unknown;
  prev_hash: string;
  hash: string;
}

export function verifyChain(rowsAsc: ChainRow[]): { ok: boolean; checked: number; brokenAt?: number } {
  let prev = GENESIS;
  for (const r of rowsAsc) {
    const e: AuditEntry = {
      seq: Number(r.seq), ts: new Date(r.ts).toISOString(), actor: r.actor, action: r.action,
      entity: r.entity, entity_id: r.entity_id, data: r.data,
    };
    if (r.prev_hash !== prev || hashEntry(prev, e) !== r.hash) return { ok: false, checked: rowsAsc.length, brokenAt: e.seq };
    prev = r.hash;
  }
  return { ok: true, checked: rowsAsc.length };
}
