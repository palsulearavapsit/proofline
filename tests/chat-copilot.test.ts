import { beforeAll, describe, expect, test } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { SCHEMA, rlsSql } from "@/lib/schema";
import { seed } from "@/lib/seed";
import type { Tx } from "@/lib/db";
import {
  buildFallbackResponse,
  executeRoleTool,
  toolsForRole,
  type CopilotDbRunner,
  type CopilotIdentity,
} from "@/lib/chat-tools";
import { runGeminiCopilot } from "@/lib/gemini";

let db: PGlite;

const dbRunner: CopilotDbRunner = {
  withTenant: async <T>(tid: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.query("set local role app_user");
      await tx.query("select set_config('app.tenant_id', $1, true)", [tid]);
      return fn(tx as unknown as Tx);
    }),
  withSystem: async <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.query("set local role app_user");
      await tx.query("select set_config('app.system', 'true', true)");
      return fn(tx as unknown as Tx);
    }),
};

let studentIdentity: CopilotIdentity;
let minorStudentIdentity: CopilotIdentity;
let approvedRecruiterIdentity: CopilotIdentity;
let unapprovedRecruiterIdentity: CopilotIdentity;
let officerIdentity: CopilotIdentity;
let deptHeadIdentity: CopilotIdentity;
let uniAdminIdentity: CopilotIdentity;

beforeAll(async () => {
  db = new PGlite();
  await db.exec("do $$ begin create role app_user nologin; exception when duplicate_object then null; end $$;");
  await db.exec(SCHEMA);
  await db.exec(rlsSql());
  await db.transaction((tx) => seed(tx as unknown as Tx));

  const studentRow = (await db.query<{ id: string; tenant_id: string; student_id: string; name: string; branch: string }>(
    `select u.id, u.tenant_id, u.student_id, u.name, s.branch
     from users u join students s on s.id = u.student_id
     where u.role = 'student' and age(s.dob::date) >= interval '18 years'
     limit 1`,
  )).rows[0];
  studentIdentity = {
    userId: studentRow.id,
    role: "student",
    tenantId: studentRow.tenant_id,
    universityId: "univ-wst",
    studentId: studentRow.student_id,
    department: studentRow.branch,
    name: studentRow.name,
    tenantName: "College A",
  };

  const minorRow = (await db.query<{ id: string; tenant_id: string; student_id: string; name: string; branch: string }>(
    `select u.id, u.tenant_id, u.student_id, u.name, s.branch
     from users u join students s on s.id = u.student_id
     where u.role = 'student' and age(s.dob::date) < interval '18 years'
     limit 1`,
  )).rows[0];
  minorStudentIdentity = {
    userId: minorRow.id,
    role: "student",
    tenantId: minorRow.tenant_id,
    universityId: "univ-wst",
    studentId: minorRow.student_id,
    department: minorRow.branch,
    name: minorRow.name,
    tenantName: "College A",
  };

  const approvedRec = (await db.query<{ id: string; tenant_id: string; name: string }>(
    `select u.id, u.tenant_id, u.name
     from users u join recruiter_access ra on ra.user_id = u.id
     where u.role = 'recruiter' and ra.status = 'approved'
     limit 1`,
  )).rows[0];
  approvedRecruiterIdentity = {
    userId: approvedRec.id,
    role: "recruiter",
    tenantId: approvedRec.tenant_id,
    universityId: null,
    studentId: null,
    department: null,
    name: approvedRec.name,
    tenantName: "College A",
  };

  unapprovedRecruiterIdentity = {
    ...approvedRecruiterIdentity,
    userId: "recruiter-unapproved-test",
  };

  const officerRow = (await db.query<{ id: string; tenant_id: string; name: string }>(
    "select id, tenant_id, name from users where role = 'officer' limit 1",
  )).rows[0];
  officerIdentity = {
    userId: officerRow.id,
    role: "officer",
    tenantId: officerRow.tenant_id,
    universityId: "univ-wst",
    studentId: null,
    department: null,
    name: officerRow.name,
    tenantName: "College A",
  };

  const deptRow = (await db.query<{ id: string; tenant_id: string; name: string; branch: string }>(
    "select id, tenant_id, name, branch from users where role = 'dept_head' limit 1",
  )).rows[0];
  deptHeadIdentity = {
    userId: deptRow.id,
    role: "dept_head",
    tenantId: deptRow.tenant_id,
    universityId: "univ-wst",
    studentId: null,
    department: deptRow.branch,
    name: deptRow.name,
    tenantName: "College A",
  };

  const uniRow = (await db.query<{ id: string; university_id: string; name: string }>(
    "select id, university_id, name from users where role = 'uni_admin' limit 1",
  )).rows[0];
  uniAdminIdentity = {
    userId: uniRow.id,
    role: "uni_admin",
    tenantId: null,
    universityId: uniRow.university_id,
    studentId: null,
    department: null,
    name: uniRow.name,
    tenantName: null,
  };
});

describe("Role-Aware Gemini Copilot", () => {
  test("enforces strict role-to-tool isolation", async () => {
    expect(toolsForRole("student")).toEqual([
      "get_my_skill_graph",
      "get_my_role_gap_and_path",
      "get_my_drive_eligibility",
      "get_latest_mock_report",
    ]);
    expect(toolsForRole("uni_admin")).toEqual(["get_university_cross_college_summary"]);

    const studentCross = await executeRoleTool(studentIdentity, "search_verified_candidates", { skills: ["python"] }, dbRunner);
    expect(String(studentCross.error)).toMatch(/Unauthorized tool/);

    const studentOfficer = await executeRoleTool(studentIdentity, "get_cohort_overview", {}, dbRunner);
    expect(String(studentOfficer.error)).toMatch(/Unauthorized tool/);

    const uniStudent = await executeRoleTool(uniAdminIdentity, "get_my_skill_graph", {}, dbRunner);
    expect(String(uniStudent.error)).toMatch(/Unauthorized tool/);

    const recruiterOfficer = await executeRoleTool(approvedRecruiterIdentity, "get_pending_governance_items", {}, dbRunner);
    expect(String(recruiterOfficer.error)).toMatch(/Unauthorized tool/);
  });

  test("recruiter tool enforces approval, verified-only skills, consent, alphabetical order, and zero gender/category", async () => {
    const blocked = await executeRoleTool(unapprovedRecruiterIdentity, "search_verified_candidates", { skills: ["python"] }, dbRunner);
    expect(String(blocked.error)).toMatch(/not approved/i);

    const res = await executeRoleTool(approvedRecruiterIdentity, "search_verified_candidates", { skills: ["sql"] }, dbRunner);
    expect(res.error).toBeUndefined();
    const candidates = res.candidates as {
      id: string;
      name: string;
      branch: string;
      cgpa: number;
      verifiedSkills: { skill: string; state: string; evidenceReasons: string[] }[];
    }[];
    expect(candidates.length).toBeGreaterThan(0);

    // Alphabetical ordering
    const names = candidates.map((c) => c.name);
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(sorted);

    // Verified-only skills, zero gender/category
    for (const c of candidates) {
      expect("gender" in c).toBe(false);
      expect("category" in c).toBe(false);
      expect(c.verifiedSkills.some((s) => s.skill === "sql")).toBe(true);
      expect(c.verifiedSkills.every((s) => s.state === "verified")).toBe(true);
    }

    // Confirm every returned candidate has active recruiter_visibility consent
    const consentCheck = await db.query<{ student_id: string; granted: boolean }>(
      "select student_id, granted from consents where purpose = 'recruiter_visibility' and student_id = any($1)",
      [candidates.map((c) => c.id)],
    );
    expect(consentCheck.rows.length).toBe(candidates.length);
    expect(consentCheck.rows.every((r) => r.granted)).toBe(true);

    // Audit entry written
    const auditRows = await db.query<{ action: string }>(
      "select action from audit_log where tenant_id = $1 and action = 'copilot.recruiter_search'",
      [approvedRecruiterIdentity.tenantId],
    );
    expect(auditRows.rows.length).toBeGreaterThan(0);
  });

  test("under-18 student tool marks isMinor and omits behavioral tracking details", async () => {
    const graph = await executeRoleTool(minorStudentIdentity, "get_my_skill_graph", {}, dbRunner);
    expect((graph.student as { isMinor: boolean }).isMinor).toBe(true);

    const gap = await executeRoleTool(minorStudentIdentity, "get_my_role_gap_and_path", {}, dbRunner);
    expect(gap.isMinor).toBe(true);
    const path = gap.learningPath as { items: Record<string, unknown>[] } | null;
    if (path) {
      for (const item of path.items) {
        expect("detail" in item).toBe(false);
      }
    }
  });

  test("uni_admin tool returns aggregate college metrics only without student PII", async () => {
    const summary = await executeRoleTool(uniAdminIdentity, "get_university_cross_college_summary", {}, dbRunner);
    const serialized = JSON.stringify(summary);
    expect((summary.colleges as unknown[]).length).toBeGreaterThan(0);
    expect(serialized).not.toContain(studentIdentity.name);
    expect(serialized).not.toContain(studentIdentity.studentId!);
  });

  test("gracefully falls back to deterministic DB-backed responses when GEMINI_API_KEY is unset", async () => {
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const result = await runGeminiCopilot({
        messages: [{ role: "user", content: "Summarize top cohort skill gaps" }],
        systemInstruction: "test",
        declarations: [],
        executeTool: async () => ({}),
        fallback: () => buildFallbackResponse(officerIdentity, "Summarize top cohort skill gaps", dbRunner),
      });
      expect(result.mode).toBe("fallback");
      expect(result.toolsUsed).toContain("get_cohort_overview");
      expect(result.reply).toContain("Cohort overview");

      const deptFallback = await buildFallbackResponse(deptHeadIdentity, "Which skill is hurting readiness?", dbRunner);
      expect(deptFallback.toolsUsed).toContain("get_department_readiness");
      expect(deptFallback.reply).toContain(deptHeadIdentity.department!);
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }
  });
});
