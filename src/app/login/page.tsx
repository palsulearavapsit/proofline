import type { Metadata } from "next";
import { getDemoPersonas } from "@/lib/auth";
import { isSupabaseAuthConfigured } from "@/lib/supabase/server";
import { demoModeEnabled } from "@/lib/demo-personas";
import { AuthExperience } from "./auth-experience";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Sign in · Proofline",
  description: "Sign in to your Proofline workspace or request an institution-linked account.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ msg?: string | string[] }> }) {
  const { msg } = await searchParams;
  const showDemo = demoModeEnabled();
  const personas = showDemo ? await getDemoPersonas() : [];

  return <AuthExperience personas={personas} showDemo={showDemo} authConfigured={isSupabaseAuthConfigured()} message={msg} />;
}
