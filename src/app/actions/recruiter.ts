"use server";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { actorOf, requireRole } from "@/lib/auth";
import { one, withTenant, type Tx } from "@/lib/db";
import { extractSkills, skillName } from "@/lib/taxonomy";

async function recruiter() {
  const u = await requireRole("recruiter");
  const ok = await withTenant(u.tenant_id, (tx) => one(tx, "select 1 from recruiter_access where user_id=$1 and status='approved'", [u.id]));
  if (!ok) redirect("/recruiter");
  return { u, tid: u.tenant_id, actor: actorOf(u) };
}
const back = (path: string, msg: string): never => redirect(`${path}?msg=${encodeURIComponent(msg)}`);
const validId = (id: number) => Number.isSafeInteger(id) && id > 0;

async function ownDrive(tx: Tx, driveId: number, companyId: string | null) {
  return one<{ id: number; status: string }>(tx, "select id, status from drives where id=$1 and company_id=$2", [driveId, companyId]);
}

export async function proposeShortlist(form: FormData) {
  const { u, tid, actor } = await recruiter();
  const driveId = Number(form.get("drive"));
  if (!validId(driveId)) back("/recruiter/drives", "!Choose a valid drive.");
  const ids = form.getAll("pick").map(String);
  const msg = await withTenant(tid, async (tx) => {
    const d = await ownDrive(tx, driveId, u.company_id);
    if (!d) return "!Drive not found for your company";
    if (!ids.length) return "!Select at least one candidate";
    await tx.query("update applications set stage='proposed_shortlist', updated_at=now() where drive_id=$1 and student_id = any($2) and stage='applied'", [driveId, ids]);
    await tx.query("update drives set status='shortlisting' where id=$1 and status in ('scheduled','open')", [driveId]);
    await audit(tx, tid, actor, "shortlist.proposed", "drive", driveId, { candidates: ids.length });
    await tx.query("update companies set engagement = least(100, engagement + 3) where id=$1", [u.company_id]);
    return `Proposed ${ids.length} candidate(s). The T&P officer will review and approve the shortlist.`;
  });
  back("/recruiter/drives", msg);
}

export async function giveFeedback(form: FormData) {
  const { u, tid, actor } = await recruiter();
  const appId = Number(form.get("app"));
  if (!validId(appId)) back("/recruiter/drives", "!Choose a valid application.");
  const note = String(form.get("note") ?? "").trim().slice(0, 500);
  if (note.length < 3) back("/recruiter/drives", "!Write a short note");
  await withTenant(tid, async (tx) => {
    const r = await one(tx, "update applications a set recruiter_note=$2 from drives d where a.id=$1 and d.id=a.drive_id and d.company_id=$3 returning a.id", [appId, note, u.company_id]);
    if (r) await audit(tx, tid, actor, "feedback.recorded", "application", appId);
  });
  back("/recruiter/drives", "Feedback saved and shared with the T&P office.");
}

export async function postRequirement(form: FormData) {
  const { u, tid, actor } = await recruiter();
  const title = String(form.get("title") ?? "").trim().slice(0, 120);
  const text = String(form.get("text") ?? "").trim().slice(0, 8000);
  if (!title || text.length < 30) back("/recruiter/drives", "!Add a title and the full requirement");
  const skills = extractSkills(text);
  await withTenant(tid, async (tx) => {
    await tx.query("insert into job_descriptions (tenant_id, company_id, title, text, skills) values ($1,$2,$3,$4,$5)", [tid, u.company_id, title, text, JSON.stringify(skills)]);
    await audit(tx, tid, actor, "jd.submitted", "job_description", null, { title, skills });
  });
  back("/recruiter/drives", `Requirement shared. Skills detected: ${skills.map(skillName).join(", ") || "none"}.`);
}
