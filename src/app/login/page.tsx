import type { Metadata } from "next";
import { rows, withSystem } from "@/lib/db";
import { isSupabaseAuthConfigured } from "@/lib/supabase/server";
import { AuthExperience, type DemoPersona } from "./auth-experience";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Sign in · Proofline",
  description: "Sign in to your Proofline workspace or request an institution-linked account.",
};

interface Persona {
  id: string;
  name: string;
  role: string;
  title: string | null;
  tenant: string | null;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ msg?: string | string[] }> }) {
  const { msg } = await searchParams;
  const showDemo = process.env.NODE_ENV !== "production" || process.env.PROOFLINE_DEMO_MODE === "true";
  const users = showDemo
    ? await withSystem((tx) => rows<Persona>(
      tx,
      "select u.id, u.name, u.role, u.title, t.name tenant from users u left join tenants t on t.id = u.tenant_id",
    ))
    : [];
  const standardStudent = users.find((user) => user.role === "student" && !user.title?.toLowerCase().includes("under 18"));
  const under18Student = users.find((user) => user.role === "student" && user.title?.toLowerCase().includes("under 18"));
  const personaChoices: { user: Persona | undefined; label: string; description: string }[] = [
    { user: standardStudent, label: "Student", description: "Build a verified skill passport" },
    { user: under18Student, label: "Under-18 Student", description: "Privacy and guardian-consent flow" },
    { user: users.find((user) => user.role === "officer"), label: "Placement Officer", description: "Cohort readiness and placement tools" },
    { user: users.find((user) => user.role === "dept_head"), label: "Department Head", description: "Branch-level oversight and approvals" },
    { user: users.find((user) => user.role === "recruiter"), label: "Recruiter", description: "Verified candidates and campus drives" },
    { user: users.find((user) => user.role === "uni_admin"), label: "University Admin", description: "Cross-college aggregate outcomes" },
  ];
  const personas: DemoPersona[] = personaChoices.flatMap(({ user, label, description }) => user
    ? [{ id: user.id, name: user.name, label, description, institution: user.tenant ?? "University-wide" }]
    : []);

  return <AuthExperience personas={personas} showDemo={showDemo} authConfigured={isSupabaseAuthConfigured()} message={msg} />;
}
