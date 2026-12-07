"use server";

import { redirect, unstable_rethrow } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actorOf, requireRole } from "@/lib/auth";
import { withTenant } from "@/lib/db";
import { persistLiveJD } from "@/lib/services/market";

export async function ingestLiveJD(form: FormData) {
  const user = await requireRole("officer", "dept_head", "student");
  if (!user.tenant_id) redirect("/");
  const title = String(form.get("title") ?? "").trim().slice(0, 120);
  const text = String(form.get("text") ?? "").trim().slice(0, 8000);
  const companyId = String(form.get("company") ?? "").trim() || null;
  const back = user.role === "student" ? "/student/targets" : "/officer/market";
  if (title.length < 3 || text.length < 30) redirect(`${back}?msg=${encodeURIComponent("!Enter a role title and a full job description (at least 30 characters).")}`);

  let result: Awaited<ReturnType<typeof persistLiveJD>>;
  try {
    result = await withTenant(user.tenant_id, (tx) =>
      persistLiveJD(tx, user.tenant_id!, actorOf(user), companyId, title, text),
    );
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof Error && error.message === "Company not found in this tenant.") {
      redirect(`${back}?msg=${encodeURIComponent("!Selected company is not available in this tenant.")}`);
    }
    redirect(`${back}?msg=${encodeURIComponent("!We could not process that job description. Check the details and try again.")}`);
  }
  revalidatePath("/officer");
  revalidatePath("/officer/market");
  revalidatePath("/student/targets");
  redirect(`${back}?msg=${encodeURIComponent(`Ingested ${result.skills.length} normalized skill(s). ${result.proposals ? `${result.proposals} workshop recommendation(s) added to Approvals.` : ""}`)}`);
}
