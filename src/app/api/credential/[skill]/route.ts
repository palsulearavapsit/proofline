import { NextResponse } from "next/server";
import { audit } from "@/lib/audit";
import { currentUser } from "@/lib/auth";
import { signCredential } from "@/lib/credentials";
import { one, withSystem, withTenant } from "@/lib/db";
import { SKILL_BY_ID } from "@/lib/taxonomy";

export async function GET(_req: Request, { params }: { params: Promise<{ skill: string }> }) {
  const { skill } = await params;
  const u = await currentUser();
  if (!u || u.role !== "student" || !u.tenant_id || !u.student_id) return NextResponse.json({ error: "Sign in as a student" }, { status: 401 });
  if (!SKILL_BY_ID[skill]) return NextResponse.json({ error: "Unknown skill" }, { status: 404 });
  const tid = u.tenant_id;
  const row = await withTenant(tid, async (tx) => {
    const r = await one<{ verified_at: string; expires_at: string; n: number; name: string }>(tx,
      "select k.verified_at, k.expires_at, jsonb_array_length(k.evidence_ids) n, s.name from student_skills k join students s on s.id=k.student_id where k.student_id=$1 and k.skill=$2 and k.state='verified'", [u.student_id, skill]);
    if (!r) return null;
    const attestations = await one<{ items: { title: string; attesterId: string | null; attestedAt: string | null; note: string | null }[] }>(tx,
      `select coalesce(jsonb_agg(jsonb_build_object(
        'title', e.title, 'attesterId', e.details->>'attesterUserId',
        'attestedAt', e.details->>'attestedAt', 'note', e.details->>'verificationNote'
      ) order by e.created_at), '[]'::jsonb) items
      from evidence e
      where e.student_id=$1 and e.type='mentor_attestation'
        and exists (select 1 from jsonb_array_elements(e.skills) skill where skill->>'skill'=$2)`,
      [u.student_id, skill]);
    await audit(tx, tid, `student:${u.id}`, "credential.issued", "student", u.student_id, { skill });
    return { ...r, attestations: attestations?.items ?? [] };
  });
  // Evidence-gated: no credential for a skill that is not currently verified.
  if (!row) return NextResponse.json({ error: "This skill is not verified, so no credential can be issued." }, { status: 403 });
  const key = await withSystem((tx) => one<{ sign_private_key: string; name: string }>(tx, "select get_tenant_signing_private_key($1) as sign_private_key, name from tenants where id=$1", [tid]));
  const s = SKILL_BY_ID[skill];
  const vc = signCredential({
    "@context": ["https://www.w3.org/ns/credentials/v2", "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json"],
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    issuer: { id: `urn:proofline:tenant:${tid}`, type: "Profile", name: key!.name },
    validFrom: new Date(row.verified_at).toISOString(),
    validUntil: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    credentialSubject: {
      type: "AchievementSubject", name: row.name, evidenceCount: Number(row.n),
      attestations: row.attestations,
      achievement: { type: "Achievement", name: `Verified skill: ${s.name}`, criteria: { narrative: "Backed by coherent code, an assessment at or above the pass mark, or a mentor sign-off, within the last year." }, alignment: [{ targetName: s.esco, targetFramework: "ESCO" }] },
    },
  }, key!.sign_private_key, `urn:proofline:tenant:${tid}#key-1`);
  return new NextResponse(JSON.stringify(vc, null, 2), { headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="credential-${skill}.json"` } });
}
