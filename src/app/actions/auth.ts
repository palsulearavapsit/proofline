"use server";
import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { audit } from "@/lib/audit";
import { homeFor, SESSION_COOKIE, type Role } from "@/lib/auth";
import { ensureDemoSeeded, one, withSystem, withTenant } from "@/lib/db";
import { DEMO_PERSONA_IDS, demoModeEnabled } from "@/lib/demo-personas";
import { createSupabaseServerClient, isSupabaseAuthConfigured } from "@/lib/supabase/server";

function authStatus(form: FormData, message: string): never {
  const destination = form.get("returnTo") === "/login" ? "/login" : "/";
  redirect(`${destination}?msg=${encodeURIComponent(`!${message}`)}`);
}

export async function login(form: FormData): Promise<void> {
  if (!isSupabaseAuthConfigured()) authStatus(form, "Supabase Auth is not configured.");
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!email || !password) authStatus(form, "Enter your email and password.");

  const supabase = await createSupabaseServerClient();
  let signInError: Error | null;
  try {
    ({ error: signInError } = await supabase.auth.signInWithPassword({ email, password }));
  } catch (error) {
    unstable_rethrow(error);
    authStatus(form, "Sign-in is temporarily unavailable. Please try again.");
  }
  if (signInError) authStatus(form, "Sign-in failed. Check your credentials or contact your administrator.");

  let data: Awaited<ReturnType<typeof supabase.auth.getClaims>>["data"];
  let error: Awaited<ReturnType<typeof supabase.auth.getClaims>>["error"];
  try {
    ({ data, error } = await supabase.auth.getClaims());
  } catch (claimError) {
    unstable_rethrow(claimError);
    await supabase.auth.signOut();
    authStatus(form, "Unable to verify your sign-in. Please try again.");
  }
  const authUserId = data?.claims?.sub;
  if (error || typeof authUserId !== "string") {
    await supabase.auth.signOut();
    authStatus(form, "Unable to verify your sign-in. Please try again.");
  }

  const user = await withSystem((tx) => one<{ id: string; role: Role; tenant_id: string | null }>(
    tx, "select id, role, tenant_id from users where auth_user_id = $1", [authUserId],
  ));
  if (!user) {
    await supabase.auth.signOut();
    authStatus(form, "This account has not been provisioned. Contact your administrator.");
  }
  try {
    if (user.tenant_id) await withTenant(user.tenant_id, (tx) => audit(tx, user.tenant_id!, `${user.role}:${user.id}`, "auth.login", "user", user.id));
  } catch (auditError) {
    unstable_rethrow(auditError);
    await supabase.auth.signOut();
    authStatus(form, "We could not complete sign-in. Please try again.");
  }
  redirect(homeFor(user.role));
}

export async function demoSignIn(form: FormData): Promise<void> {
  const userId = String(form.get("userId") ?? "");
  if (!demoModeEnabled()) authStatus(form, "Demo sign-in is disabled.");
  if (!DEMO_PERSONA_IDS.includes(userId)) authStatus(form, "Unknown demo persona.");

  let user: { id: string; role: Role; tenant_id: string | null } | undefined;
  try {
    await ensureDemoSeeded();
    user = await withSystem((tx) => one<{ id: string; role: Role; tenant_id: string | null }>(
      tx, "select id, role, tenant_id from users where id = $1", [userId],
    ));
  } catch (error) {
    unstable_rethrow(error);
    authStatus(form, "The demo workspace is temporarily unavailable. Please try again.");
  }
  if (!user) authStatus(form, "Demo persona could not be provisioned.");

  const token = randomBytes(32).toString("hex");
  try {
    await withSystem((tx) => tx.query("insert into sessions (token, user_id) values ($1, $2)", [token, user.id]));
    if (user.tenant_id) await withTenant(user.tenant_id, (tx) => audit(tx, user.tenant_id!, `${user.role}:${user.id}`, "auth.login", "user", user.id));
    (await cookies()).set(SESSION_COOKIE, token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 12 });
  } catch (error) {
    unstable_rethrow(error);
    authStatus(form, "We could not start the demo session. Please try again.");
  }
  redirect(homeFor(user.role));
}

export async function requestAccount(form: FormData): Promise<void> {
  const email = String(form.get("email") ?? "").trim();
  const password = String(form.get("password") ?? "");
  const name = String(form.get("name") ?? "").trim();
  const institution = String(form.get("institution") ?? "").trim();
  const requestedRole = String(form.get("role") ?? "");

  if (!email || !password || !name || !institution) authStatus(form, "Complete all fields to submit your account request.");
  if (password.length < 8) authStatus(form, "Use a password with at least 8 characters.");
  if (!["student", "officer", "recruiter"].includes(requestedRole)) authStatus(form, "Choose a valid account role.");
  if (!isSupabaseAuthConfigured()) authStatus(form, "Account creation is not configured here. Contact your institution administrator.");

  const supabase = await createSupabaseServerClient();
  let error: Error | null;
  try {
    ({ error } = await supabase.auth.signUp({
      email,
      password,
      options: { data: { name, requested_role: requestedRole, institution } },
    }));
  } catch (signupError) {
    unstable_rethrow(signupError);
    authStatus(form, "Account requests are temporarily unavailable. Please try again.");
  }
  if (error) {
    authStatus(form, "We could not submit your request. Public sign-up may be restricted; contact your institution administrator.");
  }

  authStatus(
    form,
    "If registration is enabled, check your email. Workspace access still requires your institution to provision your account.",
  );
}

export async function logout(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    try {
      await withSystem((tx) => tx.query("delete from sessions where token = $1", [token]));
    } catch (error) {
      unstable_rethrow(error);
      redirect("/?msg=!We could not end your session. Please try again.");
    }
  }
  jar.delete(SESSION_COOKIE);
  if (isSupabaseAuthConfigured()) {
    const supabase = await createSupabaseServerClient();
    try {
      const { error } = await supabase.auth.signOut();
      if (error) redirect("/?msg=!We could not end your session. Please try again.");
    } catch (error) {
      unstable_rethrow(error);
      redirect("/?msg=!We could not end your session. Please try again.");
    }
  }
  redirect("/");
}
