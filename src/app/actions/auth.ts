"use server";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/lib/audit";
import { homeFor, SESSION_COOKIE, type Role } from "@/lib/auth";
import { one, withSystem, withTenant } from "@/lib/db";
import { createSupabaseServerClient, isSupabaseAuthConfigured } from "@/lib/supabase/server";

export async function login(form: FormData): Promise<void> {
  const userId = String(form.get("userId") ?? "");
  if (userId && process.env.NODE_ENV !== "production") {
    const user = await withSystem((tx) => one<{ id: string; role: Role; tenant_id: string | null }>(tx, "select id, role, tenant_id from users where id = $1", [userId]));
    if (!user) redirect("/?msg=!Unknown demo user");
    const token = randomBytes(32).toString("hex");
    await withSystem((tx) => tx.query("insert into sessions (token, user_id) values ($1, $2)", [token, user.id]));
    if (user.tenant_id) await withTenant(user.tenant_id, (tx) => audit(tx, user.tenant_id!, `${user.role}:${user.id}`, "auth.login", "user", user.id));
    (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: false, path: "/", maxAge: 60 * 60 * 12 });
    redirect(homeFor(user.role));
  }

  if (!isSupabaseAuthConfigured()) redirect("/?msg=!Supabase Auth is not configured.");
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) redirect("/?msg=!Enter your email and password.");

  const supabase = await createSupabaseServerClient();
  const { error: signInError } = await supabase.auth.signInWithPassword({ email, password });
  if (signInError) redirect("/?msg=!Sign-in failed. Check your credentials or contact your administrator.");

  const { data, error } = await supabase.auth.getClaims();
  const authUserId = data?.claims?.sub;
  if (error || typeof authUserId !== "string") {
    await supabase.auth.signOut();
    redirect("/?msg=!Unable to verify your sign-in. Please try again.");
  }

  const user = await withSystem((tx) => one<{ id: string; role: Role; tenant_id: string | null }>(
    tx, "select id, role, tenant_id from users where auth_user_id = $1", [authUserId],
  ));
  if (!user) {
    await supabase.auth.signOut();
    redirect("/?msg=!This account has not been provisioned. Contact your administrator.");
  }
  if (user.tenant_id) await withTenant(user.tenant_id, (tx) => audit(tx, user.tenant_id!, `${user.role}:${user.id}`, "auth.login", "user", user.id));
  redirect(homeFor(user.role));
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await withSystem((tx) => tx.query("delete from sessions where token = $1", [token]));
  jar.delete(SESSION_COOKIE);
  if (isSupabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut();
    if (error) throw new Error(`Could not sign out from Supabase Auth: ${error.message}`);
  }
  redirect("/");
}
