export interface DemoPersona {
  id: string;
  name: string;
  label: string;
  description: string;
  institution: string;
}

export const DEMO_PERSONAS = [
  {
    id: "nit-student",
    name: "Rahul Sharma",
    label: "Student",
    description: "Build a verified skill passport",
    institution: "Northfield Institute of Technology",
    role: "student",
    title: "CSE, Batch 2027",
    email: "rahul.sharma@nit.example",
    tenantId: "nit",
    universityId: "wstu",
    studentId: "nit-s001",
    branch: "CSE",
  },
  {
    id: "nit-minor",
    name: "Sneha Patil",
    label: "Under-18 Student",
    description: "Privacy and guardian-consent flow",
    institution: "Northfield Institute of Technology",
    role: "student",
    title: "CSE, First year (under 18)",
    email: "sneha.patil@nit.example",
    tenantId: "nit",
    universityId: "wstu",
    studentId: "nit-s900",
    branch: "CSE",
  },
  {
    id: "nit-officer",
    name: "Priya Kulkarni",
    label: "Placement Officer",
    description: "Cohort readiness and placement tools",
    institution: "Northfield Institute of Technology",
    role: "officer",
    title: "Training & Placement Officer",
    email: "tpo@nit.example",
    tenantId: "nit",
    universityId: "wstu",
  },
  {
    id: "nit-hod",
    name: "Dr. Anil Deshmukh",
    label: "Department Head",
    description: "Branch-level oversight and approvals",
    institution: "Northfield Institute of Technology",
    role: "dept_head",
    title: "Head of Department, CSE",
    email: "hod.cse@nit.example",
    tenantId: "nit",
    universityId: "wstu",
    branch: "CSE",
  },
  {
    id: "nit-recruiter",
    name: "Kavya Iyer",
    label: "Recruiter",
    description: "Verified candidates and campus drives",
    institution: "Northfield Institute of Technology",
    role: "recruiter",
    title: "Campus Recruiter, Nimbus Cloudworks",
    email: "kavya@nimbuscloudworks.example",
    tenantId: "nit",
    universityId: "wstu",
    companyId: "nit-c01",
  },
  {
    id: "u-uni",
    name: "Dr. S. Venkatesh",
    label: "University Admin",
    description: "Cross-college aggregate outcomes",
    institution: "University-wide",
    role: "uni_admin",
    title: "University Placement Director",
    email: "director.placements@wstu.example",
    tenantId: null,
    universityId: "wstu",
  },
] as const;

export const DEMO_PERSONA_IDS: string[] = DEMO_PERSONAS.map(({ id }) => id);
export const DEMO_SESSION_COOKIE = "piq_session";

export function demoModeEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.PROOFLINE_DEMO_MODE === "true";
}
