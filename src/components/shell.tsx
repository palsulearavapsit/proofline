import Link from "next/link";
import type { SessionUser } from "@/lib/auth";
import { logout } from "@/app/actions/auth";
import { NavLinks, type NavGroup } from "./nav-links";
import { RoleCopilotDrawer } from "./RoleCopilotDrawer";

const NAV: Record<string, NavGroup[]> = {
  student: [
    { items: [{ href: "/student", label: "Overview" }] },
    { label: "Prove", items: [{ href: "/student/profile", label: "Skill profile" }, { href: "/student/mock", label: "Mock drive" }, { href: "/student/path", label: "Learning path" }] },
    { label: "Get placed", items: [{ href: "/student/targets", label: "Target companies" }, { href: "/student/drives", label: "My drives" }] },
    { label: "You", items: [{ href: "/student/privacy", label: "Privacy & consent" }] },
  ],
  officer: [
    { items: [{ href: "/officer", label: "Dashboard" }, { href: "/officer/agents", label: "Approvals" }] },
    { label: "Cohort", items: [{ href: "/officer/students", label: "Students" }, { href: "/officer/market", label: "Industry demand" }, { href: "/officer/mock", label: "Mock drive setup" }] },
    { label: "Drives", items: [{ href: "/officer/drives", label: "Drives & calendar" }, { href: "/officer/rules", label: "Eligibility rules" }, { href: "/officer/mail", label: "Company outreach" }] },
    { label: "Oversight", items: [{ href: "/officer/fairness", label: "Fairness check" }, { href: "/officer/reports", label: "Reports & export" }, { href: "/officer/audit", label: "Audit & access" }] },
  ],
  recruiter: [{ items: [{ href: "/recruiter", label: "Candidate search" }, { href: "/recruiter/drives", label: "My drives" }] }],
  uni_admin: [{ items: [{ href: "/university", label: "University overview" }] }],
};
NAV.dept_head = NAV.officer;

const ROLE_LABEL: Record<string, string> = { student: "Student", officer: "T&P Officer", dept_head: "Department head", recruiter: "Recruiter", uni_admin: "University admin" };

/** The wordmark's mark is the verification ladder at full height: the product's one idea. */
export function Wordmark({ size = "md" }: { size?: "md" | "lg" }) {
  const h = size === "lg" ? [6, 10, 14, 18] : [5, 8, 11, 14];
  return (
    <span className="inline-flex items-end gap-2">
      <span className="flex items-end gap-[2px] pb-[3px]" aria-hidden>
        {h.map((x, i) => <span key={i} className="w-[5px] rounded-[1.5px]" style={{ height: x, background: i === 3 ? "var(--color-brand)" : "var(--color-ink)" }} />)}
      </span>
      <span className={`font-display font-extrabold leading-none tracking-[-0.02em] ${size === "lg" ? "text-2xl" : "text-xl"}`}>Proofline</span>
    </span>
  );
}

export function Shell({ user, children }: { user: SessionUser; children: React.ReactNode }) {
  const scope = user.tenant_name ?? "Western State Technical University";
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="no-print flex shrink-0 flex-col border-b border-line bg-wash md:sticky md:top-0 md:h-screen md:w-60 md:border-b-0 md:border-r">
        <Link href="/" className="px-5 pb-5 pt-6 focus-visible:outline-2 focus-visible:outline-ink" aria-label="Proofline home"><Wordmark /></Link>
        <div className="px-5 pb-4">
          <p className="text-sm font-semibold leading-snug">{scope}</p>
          <p className="mt-0.5 text-xs text-ink-2">{user.role === "uni_admin" ? "Aggregates only. No student rows cross colleges." : "Separate tenant. Isolated by row-level security."}</p>
        </div>
        <NavLinks groups={NAV[user.role] ?? []} />
        <div className="mt-auto hidden border-t border-line px-5 py-4 md:block">
          <p className="text-sm font-semibold">{user.name}</p>
          <p className="text-xs text-ink-2">{ROLE_LABEL[user.role]}{user.branch ? ` · ${user.branch}` : ""}</p>
          <form action={logout} className="mt-2">
            <button className="text-xs font-medium text-ink-2 underline decoration-line underline-offset-4 hover:text-ink hover:decoration-ink">Switch user</button>
          </form>
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-5 py-8 md:px-10 lg:px-12">
        <div className="mx-auto max-w-[84rem]">{children}</div>
      </main>
      <RoleCopilotDrawer role={user.role} />
    </div>
  );
}
