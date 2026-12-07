// Deterministic demo data: one university, two colleges (tenants), realistic cohorts with evidence trails.
// All names and companies are fictional.
import { generateKeyPairSync } from "node:crypto";
import { audit } from "./audit";
import { computeSkills, type EvidenceItem, type EvidenceType } from "./engine/skills";
import { generateAptitudeBank, CODING_BANK, INTERVIEW_TEMPLATES, buildReport, pickAptitudeSet } from "./engine/mock";
import { buildPath } from "./engine/learning";
import { evaluate } from "./engine/eligibility";
import { roleGap } from "./engine/gap";
import { ROLES, extractSkills, LANGUAGE_SKILLS } from "./taxonomy";
import { int, pick, rng, shuffle } from "./rand";
import { DEMO_PERSONAS } from "./demo-personas";

type Row = Record<string, unknown>;
interface SeedDatabase {
  query<T>(query: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

const DAY = 86_400_000;

async function insertManyOnConflictDoNothing(db: SeedDatabase, table: string, records: Row[]): Promise<void> {
  if (!records.length) return;
  const columns = Object.keys(records[0]);
  const params: unknown[] = [];
  const values = records.map((record) =>
    `(${columns.map((column) => {
      params.push(record[column] ?? null);
      return `$${params.length}`;
    }).join(",")})`,
  );
  await db.query(`insert into ${table} (${columns.join(",")}) values ${values.join(",")} on conflict do nothing`, params);
}

export async function seedDemoPersonas(db: SeedDatabase): Promise<void> {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  await db.query("insert into universities (id, name) values ($1, $2) on conflict (id) do nothing", [
    "wstu", "Western State Technical University",
  ]);
  await db.query(
    `insert into tenants (id, university_id, name, code, city, config, sign_public_key, sign_private_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (id) do nothing`,
    [
      "nit", "wstu", "Northfield Institute of Technology", "NIT", "Pune",
      JSON.stringify({ expiryDays: 365, minAssessmentPct: 60, retentionDays: 730, recruiterRateLimitPerHour: 120, storage: "shared-rls" }),
      publicKey.export({ type: "spki", format: "pem" }).toString(),
      privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    ],
  );
  await db.query(
    `insert into companies (id, tenant_id, name, email, sector, contact, past_ctc, engagement)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (id) do nothing`,
    ["nit-c01", "nit", "Nimbus Cloudworks", "campus@nimbuscloudworks.example", "Cloud & SaaS", null, 12, 0],
  );

  const minorDob = new Date(Date.now() - (17 * 365 + 40) * DAY).toISOString().slice(0, 10);
  const students = [
    ["nit-s001", "nit", "Rahul Sharma", "NIT27001", "rahul.sharma@nit.example", "CSE", 2027, "M", "GEN", "2005-01-01", 7.8, 0, "backend", "Prof. R. Kale", false, null, null, JSON.stringify(["docker", "sql", "system_design"])],
    ["nit-s900", "nit", "Sneha Patil", "NIT30900", "sneha.patil@nit.example", "CSE", 2030, "F", "GEN", minorDob, 8.6, 0, "frontend", "Prof. R. Kale", false, null, null, JSON.stringify(["javascript", "html_css"])],
  ];
  for (const student of students) {
    await db.query(
      `insert into students
       (id, tenant_id, name, roll, email, branch, batch, gender, category, dob, cgpa, backlogs, target_role, mentor, parental_consent, outcome, outcome_ctc, claims)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       on conflict (id) do nothing`,
      student,
    );
  }

  for (const persona of DEMO_PERSONAS) {
    await db.query(
      `insert into users (id, tenant_id, university_id, role, name, email, title, student_id, company_id, branch)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       on conflict (id) do update set tenant_id=excluded.tenant_id, university_id=excluded.university_id,
         role=excluded.role, name=excluded.name, email=excluded.email, title=excluded.title,
         student_id=excluded.student_id, company_id=excluded.company_id, branch=excluded.branch`,
      [
        persona.id,
        persona.tenantId,
        persona.universityId,
        persona.role,
        persona.name,
        persona.email,
        persona.title,
        "studentId" in persona ? persona.studentId : null,
        "companyId" in persona ? persona.companyId : null,
        "branch" in persona ? persona.branch : null,
      ],
    );
  }

  for (const studentId of ["nit-s001", "nit-s900"]) {
    const minor = studentId === "nit-s900";
    for (const purpose of ["github_ingest", "leetcode_ingest", "recruiter_visibility", "analytics"]) {
      await db.query(
        `insert into consents (tenant_id, student_id, purpose, granted)
         values ($1, $2, $3, $4) on conflict (student_id, purpose) do update
         set granted=excluded.granted where consents.purpose='recruiter_visibility'`,
        ["nit", studentId, purpose, !minor || purpose === "analytics"],
      );
    }
  }
  await db.query(
    `insert into recruiter_access (tenant_id, user_id, status, approved_by)
     values ('nit', 'nit-recruiter', 'approved', 'nit-officer')
     on conflict (tenant_id, user_id) do update set status='approved', approved_by='nit-officer'`,
  );
  await seedDemoBaseline(db);
}

async function seedDemoBaseline(db: SeedDatabase): Promise<void> {
  const tenantId = "nit";
  const baseId = 970_000;
  const ruleSet = [
    { kind: "batch", value: 2027 },
    { kind: "min_cgpa", value: 6 },
    { kind: "max_backlogs", value: 0 },
    { kind: "branches", value: ["CSE", "IT", "ENTC"] },
  ];
  await db.query(
    `insert into rule_sets (tenant_id, name, version, rules, created_by, note)
     values ($1, 'Demo standard drive', 1, $2, 'seed', 'Stable demo baseline')
     on conflict (tenant_id, name, version) do nothing`,
    [tenantId, JSON.stringify(ruleSet)],
  );
  const rule = (await db.query<{ id: number }>(
    "select id from rule_sets where tenant_id=$1 and name='Demo standard drive' and version=1",
    [tenantId],
  )).rows[0];
  if (!rule) throw new Error("Could not provision the demo rule set.");

  const evidence = [
    { id: baseId + 1, student: "nit-s001", type: "repo", source: "GitHub (demo seed)", title: "campus-connect", skill: "javascript", strength: 0.8, details: { language: "JavaScript", commits: 24, activeDays: 12, authoredPct: 96 } },
    { id: baseId + 2, student: "nit-s001", type: "assessment", source: "Mock drive", title: "SQL fundamentals assessment", skill: "sql", strength: 0.8, details: { scorePct: 82 } },
    { id: baseId + 3, student: "nit-s900", type: "certificate", source: "Uploaded certificate", title: "Frontend foundations", skill: "javascript", strength: 0.6, details: { issuer: "MOOC platform" } },
  ] as const;
  await insertManyOnConflictDoNothing(db, "evidence", evidence.map((item) => ({
    id: item.id, tenant_id: tenantId, student_id: item.student, type: item.type, source: item.source, title: item.title,
    details: JSON.stringify(item.details), skills: JSON.stringify([{ skill: item.skill, strength: item.strength }]),
    observed_at: new Date(Date.now() - 14 * DAY).toISOString(),
  })));
  await insertManyOnConflictDoNothing(db, "student_skills", evidence.map((item) => ({
    tenant_id: tenantId, student_id: item.student, skill: item.skill, state: "evidence_linked", confidence: 55,
    evidence_ids: JSON.stringify([item.id]), reasons: JSON.stringify(["Demo evidence is linked and ready for review."]),
  })));

  const aptitudeBank = generateAptitudeBank("proofline-demo-baseline");
  const aptitudeRows = aptitudeBank.map((question, index) => ({
    id: baseId + 100 + index,
    topic: question.topic,
    question,
  }));
  const codingRows = CODING_BANK.map((problem, index) => ({
    id: baseId + 250 + index, tenant_id: tenantId, kind: "coding", topic: problem.topic,
    prompt: JSON.stringify({ title: problem.title, prompt: problem.prompt, starter: problem.starter, difficulty: problem.difficulty }),
    tests: JSON.stringify(problem.tests), skill: "dsa",
  }));
  await insertManyOnConflictDoNothing(db, "questions", [
    ...aptitudeRows.map((row) => ({
      id: row.id, tenant_id: tenantId, kind: "aptitude", topic: row.question.topic,
      prompt: row.question.prompt, options: JSON.stringify(row.question.options), answer: row.question.answer, skill: "aptitude",
    })),
    ...codingRows,
  ]);

  const interviewRows = INTERVIEW_TEMPLATES.flatMap((question, index) => {
    const roles = ROLES.filter((role) => role.interviewTopics.includes(question.topic));
    return roles.map((role, roleIndex) => ({
      id: baseId + 1_000 + index * 20 + roleIndex,
      role: role.id,
      question,
    }));
  });
  await insertManyOnConflictDoNothing(db, "interview_questions", interviewRows.map((row) => ({
    id: row.id, tenant_id: tenantId, role: row.role, topic: row.question.topic, prompt: row.question.prompt,
    rubric: JSON.stringify(row.question.rubric), status: "approved", source: "demo-template",
  })));

  const selectedAptitude = pickAptitudeSet(aptitudeRows, "nit-s001-demo");
  if (selectedAptitude.length < 30) throw new Error("The demo aptitude bank must contain at least 30 questions.");
  const aptitude = selectedAptitude.map((question, index) => ({ topic: question.topic, correct: index < 21 }));
  const coding = [{ title: "Sum of evens", topic: "Arrays", passed: 4, total: 5 }];
  const interview = interviewRows.filter((row) => row.role === "backend").slice(0, 5).map(({ question }) => ({
    topic: question.topic,
    score: 3,
    missed: [],
  }));
  const report = buildReport({ aptitude, coding, interview });
  const attemptId = baseId + 2_000;
  await db.query(
    `insert into mock_attempts (id, tenant_id, student_id, role, stage, aptitude, coding, interview, report, created_at, completed_at)
     values ($1,$2,'nit-s001','backend','done',$3,$4,$5,$6,now() - interval '3 days',now() - interval '3 days')
     on conflict do nothing`,
    [
      attemptId, tenantId, JSON.stringify({ ids: selectedAptitude.map((question) => question.id), graded: aptitude, correct: 21 }), JSON.stringify(coding), JSON.stringify({ ids: interviewRows.filter((row) => row.role === "backend").slice(0, 5).map((row) => row.id), answers: interview }),
      JSON.stringify(report),
    ],
  );
  const path = buildPath("Backend Engineer", report.weak, [{ skill: "sql" }, { skill: "system_design" }]);
  await db.query(
    `insert into learning_paths (id, tenant_id, student_id, role, items, basis)
     values ($1,$2,'nit-s001','backend',$3,$4) on conflict do nothing`,
    [baseId + 2_001, tenantId, JSON.stringify(path), JSON.stringify({ report: report.summary, attempt: attemptId })],
  );

  const driveId = baseId + 3_000;
  await db.query(
    `insert into drives (id, tenant_id, company_id, title, role, ctc, status, rule_set_id, jd_skills, batch, student_capacity, round_structure)
     values ($1,$2,'nit-c01','Demo Backend Engineer','backend',12,'scheduled',$3,'["javascript","sql"]',2027,40,'["Assessment","Interview"]')
     on conflict do nothing`,
    [driveId, tenantId, rule.id],
  );
  await db.query(
    `insert into job_descriptions (id, tenant_id, company_id, title, text, skills)
     values ($1,$2,'nit-c01','Demo Backend Engineer','Nimbus Cloudworks is hiring a backend engineer with JavaScript and SQL skills.','["javascript","sql"]')
     on conflict do nothing`,
    [baseId + 3_001, tenantId],
  );
  await db.query(
    `insert into drive_events (id, tenant_id, drive_id, kind, starts_at, ends_at, venue)
     values ($1,$2,$3,'Assessment + interviews',now() + interval '14 days',now() + interval '14 days 4 hours','Main Auditorium')
     on conflict do nothing`,
    [baseId + 3_002, tenantId, driveId],
  );
  await db.query(
    `insert into eligibility_decisions (id, tenant_id, drive_id, student_id, rule_set_id, rule_version, eligible, inputs, results, status, reviewed_by)
     values ($1,$2,$3,'nit-s001',$4,1,true,'{"cgpa":7.8,"batch":2027}','[]','approved','nit-officer')
     on conflict do nothing`,
    [baseId + 3_003, tenantId, driveId, rule.id],
  );
  await db.query(
    `insert into applications (id, tenant_id, drive_id, student_id, stage)
     values ($1,$2,$3,'nit-s001','applied') on conflict do nothing`,
    [baseId + 3_004, tenantId, driveId],
  );

  await db.query(
    `insert into mail_templates (id, tenant_id, subject, body)
     values ($1,$2,'Campus placement invitation – Batch 2027','Dear {{company}}, we invite you to our campus drive.')
     on conflict do nothing`,
    [baseId + 4_000, tenantId],
  );
  await db.query(
    `insert into mail_outbox (id, tenant_id, company_id, subject, body, status, reply, replied_at)
     values ($1,$2,'nit-c01','Campus placement invitation – Batch 2027','Demo invitation','replied',
       'We would like to hire backend engineers. 12 seats. A weekday in two weeks works for us.',now())
     on conflict do nothing`,
    [baseId + 4_001, tenantId],
  );
  await db.query(
    `insert into interventions (id, tenant_id, skill, title, held_on, cohort, before_pct, after_pct)
     values ($1,$2,'sql','SQL readiness workshop',current_date - 14,'CSE 2027',61,42)
     on conflict do nothing`,
    [baseId + 4_002, tenantId],
  );
  await db.query(
    `insert into agent_actions (id, tenant_id, agent, kind, summary, payload, explanation, affects_candidacy, status)
     values
       ($1,$2,'industry-gap-agent','training.recommend','Add SQL practice: recruiter demand exceeds verified student coverage.','{"skill":"sql","demand":68,"coverage":42}','["Demo baseline recommendation; approval remains with the officer."]',false,'proposed'),
       ($3,$2,'scheduling-agent','drive.allocate','Allocate Nimbus Cloudworks for the demo backend drive.',$4,'["A demo recruiter reply suggested the role and capacity.","Officer approval is required before scheduling."]',false,'proposed')
     on conflict do nothing`,
    [baseId + 6_000, tenantId, baseId + 6_001, JSON.stringify({ outbox_id: baseId + 4_001, company_id: "nit-c01", title: "Backend Engineer", role: "backend", ctc: 12, capacity: 12, starts_at: new Date(Date.now() + 14 * DAY).toISOString(), ends_at: new Date(Date.now() + 14 * DAY + 4 * 3_600_000).toISOString(), venue: "Main Auditorium", round_structure: ["Assessment", "Interview"] })],
  );

  const baselineAudits = [
    { action: "demo.baseline_ready", entity: "tenant", id: tenantId, data: { driveId, attemptId, evidenceItems: evidence.length, aptitudeQuestions: aptitudeRows.length } },
    { action: "demo.mock_seeded", entity: "mock_attempt", id: String(attemptId), data: { studentId: "nit-s001", role: "backend" } },
    { action: "demo.reply_seeded", entity: "mail_outbox", id: String(baseId + 4_001), data: { companyId: "nit-c01" } },
  ];
  for (const entry of baselineAudits) {
    const exists = (await db.query(
      "select 1 from audit_log where tenant_id=$1 and action=$2 and entity=$3 and entity_id=$4",
      [tenantId, entry.action, entry.entity, entry.id],
    )).rows[0];
    if (!exists) await audit(db, tenantId, "system", entry.action, entry.entity, entry.id, entry.data);
  }

  const sequenceSync = [
    ["evidence", "evidence_id_seq"], ["questions", "questions_id_seq"], ["interview_questions", "interview_questions_id_seq"],
    ["mock_attempts", "mock_attempts_id_seq"], ["learning_paths", "learning_paths_id_seq"], ["drives", "drives_id_seq"],
    ["job_descriptions", "job_descriptions_id_seq"], ["drive_events", "drive_events_id_seq"],
    ["eligibility_decisions", "eligibility_decisions_id_seq"], ["applications", "applications_id_seq"],
    ["mail_templates", "mail_templates_id_seq"], ["mail_outbox", "mail_outbox_id_seq"],
    ["interventions", "interventions_id_seq"], ["agent_actions", "agent_actions_id_seq"],
  ] as const;
  await db.query(sequenceSync.map(([table, sequence]) =>
    `select setval('${sequence}', greatest((select coalesce(max(id), 1) from ${table}), (select last_value from ${sequence})))`,
  ).join(" union all "));
}

async function insertMany(db: SeedDatabase, table: string, rows: Row[]): Promise<void> {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  for (let i = 0; i < rows.length; i += 150) {
    const chunk = rows.slice(i, i + 150);
    const params: unknown[] = [];
    const values = chunk.map((r) => `(${cols.map((c) => { params.push(r[c] ?? null); return `$${params.length}`; }).join(",")})`);
    await db.query(`insert into ${table} (${cols.join(",")}) values ${values.join(",")}`, params);
  }
}

const FIRST_M = ["Rahul", "Aditya", "Rohan", "Karan", "Vikram", "Siddharth", "Aman", "Pranav", "Nikhil", "Omkar", "Yash", "Tejas", "Harsh", "Kunal", "Saurabh", "Varun", "Arjun", "Ishaan", "Manish", "Gaurav"];
const FIRST_F = ["Ananya", "Sneha", "Priya", "Pooja", "Neha", "Shruti", "Aditi", "Kavya", "Riya", "Isha", "Sakshi", "Tanvi", "Mrunal", "Gauri", "Rutuja", "Diya", "Meera", "Nandini", "Swati", "Ketaki"];
const LAST = ["Sharma", "Patil", "Kulkarni", "Deshmukh", "Joshi", "Pawar", "Shinde", "Iyer", "Reddy", "Nair", "Gupta", "Verma", "Jadhav", "More", "Gaikwad", "Bhosale", "Rao", "Menon", "Chavan", "Kale"];
const COMPANIES = [
  ["Nimbus Cloudworks", "Cloud & SaaS", 12], ["Ferro Analytics", "Data & AI", 9], ["Kestrel Fintech", "Fintech", 14], ["Orbit Retail Tech", "E-commerce", 7],
  ["Tessellate Labs", "Product engineering", 16], ["Banyan Systems", "IT services", 4.5], ["Quanta Health AI", "Healthtech", 11], ["Larkspur Software", "IT services", 5],
  ["Mosaic Data", "Analytics", 8], ["Helio Mobility", "Automotive software", 10], ["Granite Infra", "DevOps services", 9.5], ["Pixelwise Studios", "Consumer apps", 7.5],
] as const;

// Archetypes drive what evidence a seeded student has. Docker is deliberately rare and SQL often weak,
// so the industry-gap agent and cohort heatmap have something real to find.
const ARCH = {
  backend: { langs: ["Java", "Python"], topics: ["rest", "sql", "spring", "django", "git"], role: "backend" },
  frontend: { langs: ["JavaScript", "TypeScript", "HTML", "CSS"], topics: ["react", "html_css", "git", "testing"], role: "frontend" },
  fullstack: { langs: ["JavaScript", "TypeScript"], topics: ["react", "node", "sql", "rest", "git"], role: "fullstack" },
  data: { langs: ["Python", "Jupyter Notebook"], topics: ["data_analysis", "statistics", "sql"], role: "data_analyst" },
  ml: { langs: ["Python", "Jupyter Notebook"], topics: ["ml", "dl", "statistics", "genai"], role: "ml_engineer" },
  devops: { langs: ["Shell", "Python", "Dockerfile"], topics: ["linux", "docker", "cloud", "cicd", "git"], role: "devops" },
} as const;
type ArchKey = keyof typeof ARCH;

interface SeedStudent {
  id: string; tenant_id: string; name: string; roll: string; email: string; branch: string; batch: number; gender: string;
  category: string; dob: string; cgpa: number; backlogs: number; target_role: string; mentor: string; parental_consent: boolean;
  outcome: string | null; outcome_ctc: number | null; claims: string[];
}

function makeEvidence(r: () => number, s: SeedStudent, arch: ArchKey, level: number, now: Date, nextId: () => number): Row[] {
  const out: Row[] = [];
  const a = ARCH[arch];
  const ago = (maxDays: number, minDays = 5) => new Date(now.getTime() - int(r, minDays, maxDays) * DAY).toISOString();
  const nRepos = Math.max(0, Math.round(level * 5 + r() - 0.5));
  for (let i = 0; i < nRepos; i++) {
    const lang = pick(r, a.langs);
    const commits = Math.round(int(r, 2, 80) * (0.4 + level));
    const activeDays = Math.max(1, Math.round(commits / int(r, 2, 6)));
    const skills = new Map<string, number>();
    for (const sk of LANGUAGE_SKILLS[lang] ?? []) skills.set(sk, Math.min(1, 0.3 + level * 0.7));
    for (const t of shuffle(r, a.topics).slice(0, int(r, 1, 3))) {
      if (t === "sql" && r() < 0.55) continue; // SQL commonly missing
      skills.set(t, Math.min(1, 0.25 + level * 0.6 + r() * 0.2));
    }
    if (r() < 0.08 + (arch === "devops" ? 0.6 : 0)) skills.set("docker", 0.7);
    const name = pick(r, ["campus-connect", "expense-tracker", "library-api", "chat-app", "portfolio", "attendance-system", "movie-recs", "weather-dash", "inventory-svc", "quiz-platform", "blog-engine", "url-shortener", "sales-insights", "fraud-detect", "k8s-playground"]);
    out.push({
      id: nextId(), tenant_id: s.tenant_id, student_id: s.id, type: "repo", source: "GitHub (demo seed)", title: `${name}${i ? `-${i}` : ""}`,
      url: null, observed_at: ago(520), skills: JSON.stringify([...skills].map(([skill, strength]) => ({ skill, strength: Math.round(strength * 100) / 100 }))),
      details: JSON.stringify({ language: lang, commits, activeDays, authoredPct: int(r, 70, 100), stars: int(r, 0, 12) }),
    });
  }
  const solved = Math.round(level * level * 320 * (0.6 + r() * 0.8));
  if (solved > 15) {
    const dbSolved = Math.round(solved * (r() * 0.08));
    out.push({
      id: nextId(), tenant_id: s.tenant_id, student_id: s.id, type: "leetcode", source: "LeetCode (demo seed)", title: `LeetCode: ${solved} problems solved`,
      url: null, observed_at: ago(60, 1),
      skills: JSON.stringify([{ skill: "dsa", strength: Math.min(1, solved / 200) }, ...(dbSolved >= 8 ? [{ skill: "sql", strength: Math.min(1, dbSolved / 20) }] : [])]),
      details: JSON.stringify({ solved, easy: Math.round(solved * 0.5), medium: Math.round(solved * 0.4), hard: Math.round(solved * 0.1), database: dbSolved }),
    });
  }
  if (r() < 0.6) {
    const sk = pick(r, [...a.topics, ...(LANGUAGE_SKILLS[a.langs[0]] ?? [])]);
    out.push({ id: nextId(), tenant_id: s.tenant_id, student_id: s.id, type: "certificate", source: "Uploaded certificate", title: `Online certificate: ${sk.toUpperCase()} fundamentals`, url: null, observed_at: ago(600), skills: JSON.stringify([{ skill: sk, strength: 0.6 }]), details: JSON.stringify({ issuer: "MOOC platform" }) });
  }
  if (r() < 0.35) out.push({ id: nextId(), tenant_id: s.tenant_id, student_id: s.id, type: pick(r, ["lab", "competition", "project"] as const), source: "Department record", title: pick(r, ["DBMS lab final project", "Smart India Hackathon: college round", "Mini project: IoT attendance", "Coding club contest, rank 7"]), url: null, observed_at: ago(400), skills: JSON.stringify([{ skill: pick(r, a.topics), strength: 0.5 }]), details: "{}" });
  if (r() < 0.15 * level + 0.03) out.push({ id: nextId(), tenant_id: s.tenant_id, student_id: s.id, type: "mentor_attestation", source: "Mentor", title: `Repo walkthrough + live modification passed`, url: null, observed_at: ago(200), skills: JSON.stringify([{ skill: pick(r, a.topics), strength: 0.9 }]), details: JSON.stringify({ mentor: s.mentor, method: "walkthrough" }) });
  return out;
}

function toItems(rows: Row[]): EvidenceItem[] {
  return rows.map((e) => ({ id: e.id as number, type: e.type as EvidenceType, title: e.title as string, observed_at: e.observed_at as string, details: JSON.parse(e.details as string), skills: JSON.parse(e.skills as string) }));
}

export async function seed(db: SeedDatabase): Promise<void> {
  const now = new Date();
  const iso = (d: number) => new Date(now.getTime() + d * DAY).toISOString();

  await insertMany(db, "universities", [{ id: "wstu", name: "Western State Technical University" }]);
  const tenants = [
    { id: "nit", name: "Northfield Institute of Technology", code: "NIT", city: "Pune", active: 120, grads: 70 },
    { id: "rce", name: "Riverside College of Engineering", code: "RCE", city: "Nashik", active: 50, grads: 30 },
  ];
  for (const t of tenants) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    await insertMany(db, "tenants", [{
      id: t.id, university_id: "wstu", name: t.name, code: t.code, city: t.city,
      config: JSON.stringify({ expiryDays: 365, minAssessmentPct: 60, retentionDays: 730, recruiterRateLimitPerHour: 120, storage: t.id === "nit" ? "shared-rls" : "shared-rls" }),
      sign_public_key: publicKey.export({ type: "spki", format: "pem" }).toString(),
      sign_private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    }]);
  }

  // Global industry demand feed (job postings across tech). Docker, GenAI and Kubernetes rise in the last 90 days.
  const jobs: Row[] = [];
  const jr = rng("market");
  for (let i = 0; i < 160; i++) {
    const role = pick(jr, ROLES);
    const daysAgo = int(jr, 1, 360);
    const recent = daysAgo <= 90;
    const TREND = ["docker", "genai", "kubernetes"];
    const must = role.requires.filter((q) => !TREND.includes(q.skill) && (q.weight >= 0.7 || jr() < 0.5)).map((q) => q.skill);
    if (jr() < (recent ? 0.62 : 0.12)) must.push("docker");
    if (jr() < (recent ? 0.3 : 0.06)) must.push("genai");
    if (jr() < (recent ? 0.2 : 0.07)) must.push("kubernetes");
    if (jr() < 0.35) must.push("git");
    const names = [...new Set(must)].map((k) => ({ docker: "Docker", genai: "LLMs", kubernetes: "Kubernetes", git: "Git", sql: "SQL", rest: "REST APIs", dsa: "data structures", python: "Python", java: "Java", javascript: "JavaScript", react: "React", html_css: "HTML/CSS", typescript: "TypeScript", node: "Node.js", testing: "unit testing", data_analysis: "Power BI", statistics: "statistics", ml: "machine learning", dl: "PyTorch", linux: "Linux", cloud: "AWS", cicd: "CI/CD", system_design: "system design" } as Record<string, string>)[k] ?? k);
    const text = `${pick(jr, COMPANIES)[0]} is hiring a ${role.name} (fresher). Must have: ${names.join(", ")}. Good communication skills.`;
    jobs.push({ company: pick(jr, COMPANIES)[0], title: `${role.name} – Graduate`, role: role.id, text, skills: JSON.stringify(extractSkills(text)), posted_at: new Date(now.getTime() - daysAgo * DAY).toISOString().slice(0, 10) });
  }
  await insertMany(db, "market_jobs", jobs);

  const users: Row[] = [
    { id: "u-uni", tenant_id: null, university_id: "wstu", role: "uni_admin", name: "Dr. S. Venkatesh", email: "director.placements@wstu.example", title: "University Placement Director" },
  ];

  for (const t of tenants) {
    const tr = rng(`tenant-${t.id}`);
    let evId = t.id === "nit" ? 1 : 100000;
    const nextId = () => evId++;
    const students: SeedStudent[] = [];
    const evidence: Row[] = [];
    const mentors = ["Prof. R. Kale", "Prof. S. Nair", "Prof. M. Gupta", "Prof. A. Rao"];
    const branches = ["CSE", "CSE", "CSE", "IT", "IT", "ENTC", "ENTC", "MECH"];

    const mk = (i: number, batch: number, over: Partial<SeedStudent> = {}): SeedStudent => {
      const female = tr() < 0.42;
      const first = pick(tr, female ? FIRST_F : FIRST_M);
      const last = pick(tr, LAST);
      const id = `${t.id}-s${String(i).padStart(3, "0")}`;
      return {
        id, tenant_id: t.id, name: `${first} ${last}`, roll: `${t.code}${batch % 100}${String(i).padStart(3, "0")}`,
        email: `${first.toLowerCase()}.${last.toLowerCase()}${i}@${t.id}.example`, branch: pick(tr, branches), batch,
        gender: female ? "F" : "M", category: pick(tr, ["GEN", "GEN", "OBC", "OBC", "SC", "ST", "EWS"]),
        dob: new Date(Date.UTC(batch - 22, int(tr, 0, 11), int(tr, 1, 28))).toISOString().slice(0, 10),
        cgpa: Math.round((5.6 + tr() * 4) * 100) / 100, backlogs: tr() < 0.82 ? 0 : int(tr, 1, 3),
        target_role: "", mentor: pick(tr, mentors), parental_consent: false, outcome: null, outcome_ctc: null, claims: [], ...over,
      };
    };

    // Active final-year batch.
    for (let i = 1; i <= t.active; i++) {
      const hero = t.id === "nit" && i === 1;
      const s = mk(i, 2027, hero ? { name: "Rahul Sharma", gender: "M", branch: "CSE", cgpa: 7.8, backlogs: 0, category: "GEN", email: "rahul.sharma@nit.example" } : {});
      if (t.id === "rce" && i === 1) Object.assign(s, { name: "Aditya Rao", branch: "IT", gender: "M", cgpa: 8.1, backlogs: 0, email: "aditya.rao@rce.example" });
      let arch = pick(tr, Object.keys(ARCH) as ArchKey[]);
      if (s.branch === "MECH" && tr() < 0.6) arch = "data";
      let level = Math.max(0.05, Math.min(1, tr() * 0.9 + (s.cgpa - 7) * 0.08 + (s.branch === "ENTC" || s.branch === "MECH" ? -0.12 : 0.05)));
      if (hero) { arch = "backend"; level = 0.72; }
      s.target_role = ARCH[arch].role;
      s.claims = shuffle(tr, ["docker", "kubernetes", "ml", "system_design", "cloud", "typescript", "genai"]).slice(0, int(tr, 1, 3));
      students.push(s);
      if (hero) {
        // The problem statement's example: 200 solved problems, 5 projects, a Python certificate.
        const rows: [string, string, Row][] = [
          ["repo", "attendance-system", { language: "Python", commits: 46, activeDays: 21, authoredPct: 96 }],
          ["repo", "library-api", { language: "Java", commits: 31, activeDays: 12, authoredPct: 100 }],
          ["repo", "expense-tracker", { language: "Python", commits: 18, activeDays: 7, authoredPct: 92 }],
          ["repo", "campus-connect", { language: "JavaScript", commits: 6, activeDays: 2, authoredPct: 100 }],
          ["repo", "dsa-notes", { language: "C++", commits: 60, activeDays: 40, authoredPct: 100 }],
        ];
        const skillsFor: Record<string, { skill: string; strength: number }[]> = {
          "attendance-system": [{ skill: "python", strength: 0.9 }, { skill: "django", strength: 0.7 }, { skill: "rest", strength: 0.6 }, { skill: "git", strength: 0.8 }],
          "library-api": [{ skill: "java", strength: 0.8 }, { skill: "spring", strength: 0.6 }, { skill: "rest", strength: 0.7 }, { skill: "oop", strength: 0.6 }, { skill: "sql", strength: 0.3 }],
          "expense-tracker": [{ skill: "python", strength: 0.6 }],
          "campus-connect": [{ skill: "javascript", strength: 0.5 }, { skill: "react", strength: 0.4 }],
          "dsa-notes": [{ skill: "cpp", strength: 0.8 }, { skill: "dsa", strength: 0.9 }],
        };
        for (const [type, title, details] of rows) evidence.push({ id: nextId(), tenant_id: t.id, student_id: s.id, type, source: "GitHub (demo seed)", title, url: null, observed_at: iso(-int(tr, 20, 200)), skills: JSON.stringify(skillsFor[title]), details: JSON.stringify(details) });
        evidence.push({ id: nextId(), tenant_id: t.id, student_id: s.id, type: "leetcode", source: "LeetCode (demo seed)", title: "LeetCode: 200 problems solved", url: null, observed_at: iso(-3), skills: JSON.stringify([{ skill: "dsa", strength: 1 }]), details: JSON.stringify({ solved: 200, easy: 110, medium: 78, hard: 12, database: 3 }) });
        evidence.push({ id: nextId(), tenant_id: t.id, student_id: s.id, type: "certificate", source: "Uploaded certificate", title: "Python Programming certificate", url: null, observed_at: iso(-410), skills: JSON.stringify([{ skill: "python", strength: 0.6 }]), details: JSON.stringify({ issuer: "MOOC platform" }) });
        evidence.push({ id: nextId(), tenant_id: t.id, student_id: s.id, type: "assessment", source: "Class test", title: "Linux lab practical", url: null, observed_at: iso(-420), skills: JSON.stringify([{ skill: "linux", strength: 0.8 }]), details: JSON.stringify({ scorePct: 78 }) });
        s.claims = ["docker", "sql", "system_design"];
      } else {
        evidence.push(...makeEvidence(tr, s, arch, level, now, nextId));
      }
    }
    // A first-year under-18 student, to demonstrate verifiable parental consent and no behavioural profiling.
    if (t.id === "nit") {
      const minor = mk(900, 2030, { name: "Sneha Patil", gender: "F", branch: "CSE", cgpa: 8.6, backlogs: 0, target_role: "frontend", claims: ["javascript", "html_css"] });
      minor.dob = new Date(now.getTime() - (17 * 365 + 40) * DAY).toISOString().slice(0, 10);
      students.push(minor);
    }
    // Graduated batch with known outcomes (for accreditation reporting).
    for (let i = 1; i <= t.grads; i++) {
      const s = mk(500 + i, 2026);
      const x = tr();
      s.outcome = x < 0.74 ? "placed" : x < 0.86 ? "higher_studies" : x < 0.9 ? "entrepreneur" : "not_placed";
      s.outcome_ctc = s.outcome === "placed" ? Math.round((3.2 + tr() * tr() * 15) * 10) / 10 : null;
      s.target_role = pick(tr, ROLES).id;
      students.push(s);
    }

    await insertMany(db, "students", students.map((s) => ({ ...s, claims: JSON.stringify(s.claims) })));
    await insertMany(db, "evidence", evidence);

    const consents: Row[] = [];
    for (const s of students) for (const purpose of ["github_ingest", "leetcode_ingest", "recruiter_visibility", "analytics"]) {
      const minor = s.batch === 2030;
      consents.push({ tenant_id: t.id, student_id: s.id, purpose, granted: minor ? purpose === "analytics" : true, changed_at: iso(-int(tr, 30, 200)) });
    }
    await insertMany(db, "consents", consents);

    // Profiling agent: compute skill states from the evidence trail.
    const evBy = new Map<string, Row[]>();
    for (const e of evidence) evBy.set(e.student_id as string, [...(evBy.get(e.student_id as string) ?? []), e]);
    const skillRows: Row[] = [];
    const statesBy = new Map<string, Record<string, ReturnType<typeof computeSkills>[number]["state"]>>();
    for (const s of students.filter((x) => x.batch !== 2026)) {
      const res = computeSkills(toItems(evBy.get(s.id) ?? []), s.claims, now);
      statesBy.set(s.id, Object.fromEntries(res.map((x) => [x.skill, x.state])));
      for (const x of res) skillRows.push({ tenant_id: t.id, student_id: s.id, skill: x.skill, state: x.state, confidence: x.confidence, evidence_ids: JSON.stringify(x.evidenceIds), reasons: JSON.stringify(x.reasons), verified_at: x.verifiedAt, expires_at: x.expiresAt });
    }
    await insertMany(db, "student_skills", skillRows);

    // Company database.
    const comps = COMPANIES.slice(0, t.id === "nit" ? 12 : 6).map(([name, sector, ctc], i) => ({
      id: `${t.id}-c${String(i + 1).padStart(2, "0")}`, tenant_id: t.id, name, sector, past_ctc: ctc,
      email: `campus@${name.toLowerCase().replace(/[^a-z]/g, "")}.example`, contact: pick(tr, ["HR Lead", "Campus Recruiter", "Talent Partner"]), engagement: int(tr, 20, 95),
    }));
    await insertMany(db, "companies", comps);

    // Versioned eligibility rule sets.
    await insertMany(db, "rule_sets", [
      { tenant_id: t.id, name: "Standard tech drive", version: 1, created_by: "seed", created_at: iso(-160), note: "Initial policy", rules: JSON.stringify([{ kind: "batch", value: 2027 }, { kind: "min_cgpa", value: 6.5 }, { kind: "max_backlogs", value: 0 }, { kind: "branches", value: ["CSE", "IT", "ENTC"] }, { kind: "offer_policy", maxOffers: 1, dreamMultiplier: 1.5 }]) },
      { tenant_id: t.id, name: "Standard tech drive", version: 2, created_by: "seed", created_at: iso(-90), note: "CGPA relaxed to 6.0 per placement committee minutes, Sep 2026", rules: JSON.stringify([{ kind: "batch", value: 2027 }, { kind: "min_cgpa", value: 6.0 }, { kind: "max_backlogs", value: 0 }, { kind: "branches", value: ["CSE", "IT", "ENTC"] }, { kind: "offer_policy", maxOffers: 1, dreamMultiplier: 1.5 }]) },
      { tenant_id: t.id, name: "Data roles", version: 1, created_by: "seed", created_at: iso(-120), note: "Requires verified data skills", rules: JSON.stringify([{ kind: "batch", value: 2027 }, { kind: "min_cgpa", value: 7 }, { kind: "max_backlogs", value: 1 }, { kind: "verified_skills", value: ["sql", "python", "statistics"], min: 1 }, { kind: "offer_policy", maxOffers: 1, dreamMultiplier: 1.5 }]) },
    ]);
    const ruleIds = (await db.query<{ id: number; name: string; version: number }>("select id, name, version from rule_sets where tenant_id=$1", [t.id])).rows;
    const std2 = ruleIds.find((x) => x.name === "Standard tech drive" && x.version === 2)!.id;
    const data1 = ruleIds.find((x) => x.name === "Data roles")!.id;

    // Drives: 4 closed (history for metrics + fairness), 1 shortlisting, 3 upcoming.
    const driveDefs = t.id === "nit"
      ? [
        { c: 5, title: "Graduate Engineer", role: "backend", ctc: 6, status: "closed", day: -95, rule: std2 },
        { c: 7, title: "Associate Software Engineer", role: "fullstack", ctc: 4.5, status: "closed", day: -70, rule: std2 },
        { c: 1, title: "Data Analyst Trainee", role: "data_analyst", ctc: 7, status: "closed", day: -48, rule: data1 },
        { c: 4, title: "Frontend Engineer", role: "frontend", ctc: 9, status: "closed", day: -30, rule: std2 },
        { c: 2, title: "Backend Engineer – Payments", role: "backend", ctc: 14, status: "shortlisting", day: -6, rule: std2 },
        { c: 0, title: "Cloud Engineer", role: "devops", ctc: 12, status: "scheduled", day: 9, rule: std2 },
        { c: 6, title: "ML Engineer – Health AI", role: "ml_engineer", ctc: 11, status: "scheduled", day: 16, rule: data1 },
        { c: 10, title: "Site Reliability Trainee", role: "devops", ctc: 9.5, status: "scheduled", day: 23, rule: std2 },
      ]
      : [
        { c: 5, title: "Graduate Engineer", role: "backend", ctc: 4.5, status: "closed", day: -60, rule: std2 },
        { c: 3, title: "Frontend Engineer", role: "frontend", ctc: 7, status: "closed", day: -25, rule: std2 },
        { c: 0, title: "Cloud Support Engineer", role: "devops", ctc: 8, status: "scheduled", day: 12, rule: std2 },
      ];
    const active = students.filter((s) => s.batch === 2027);
    const ruleRows = Object.fromEntries((await db.query<{ id: number; rules: unknown; version: number }>("select id, rules, version from rule_sets where tenant_id=$1", [t.id])).rows.map((x) => [x.id, x]));
    const offersHeld = new Map<string, number>();

    for (const d of driveDefs) {
      const comp = comps[d.c];
      const roleDef = ROLES.find((x) => x.id === d.role)!;
      const jd = roleDef.requires.filter((q) => q.weight >= 0.7).map((q) => q.skill);
      const ins = await db.query<{ id: number }>("insert into drives (tenant_id, company_id, title, role, ctc, status, rule_set_id, jd_skills, batch, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,2027,$9) returning id",
        [t.id, comp.id, d.title, d.role, d.ctc, d.status, d.rule, JSON.stringify(jd), iso(d.day - 20)]);
      const driveId = ins.rows[0].id;
      await db.query("insert into job_descriptions (tenant_id, company_id, title, text, skills, posted_at) values ($1,$2,$3,$4,$5,$6)",
        [t.id, comp.id, d.title, `${comp.name}: ${d.title}. Required: ${jd.join(", ")}.`, JSON.stringify(jd), iso(d.day - 20).slice(0, 10)]);
      const start = new Date(now.getTime() + d.day * DAY);
      start.setUTCHours(4, 30, 0, 0);
      await insertMany(db, "drive_events", [
        { tenant_id: t.id, drive_id: driveId, kind: "Pre-placement talk + test", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 4 * 3_600_000).toISOString(), venue: "Main Auditorium" },
        { tenant_id: t.id, drive_id: driveId, kind: "Interviews", starts_at: new Date(start.getTime() + DAY).toISOString(), ends_at: new Date(start.getTime() + DAY + 6 * 3_600_000).toISOString(), venue: "Placement Cell, Block B" },
      ]);
      if (d.status === "scheduled") continue;

      const rs = ruleRows[d.rule];
      const decisions: Row[] = [], apps: Row[] = [];
      for (const s of active) {
        const states = statesBy.get(s.id) ?? {};
        const snap = { cgpa: s.cgpa, backlogs: s.backlogs, branch: s.branch, batch: s.batch, verifiedSkills: Object.keys(states).filter((k) => states[k] === "verified"), offers: offersHeld.get(s.id) ?? 0, bestOfferCtc: 0 };
        const ev = evaluate(rs.rules as never, snap, d.ctc);
        decisions.push({ tenant_id: t.id, drive_id: driveId, student_id: s.id, rule_set_id: d.rule, rule_version: rs.version, eligible: ev.eligible, inputs: JSON.stringify(snap), results: JSON.stringify(ev.results), status: "approved", reviewed_by: "seed-officer", decided_at: iso(d.day - 15) });
        if (!ev.eligible || tr() > 0.75) continue;
        const readiness = roleGap(d.role, states).readiness;
        // Branch penalty on ENTC reproduces a real-world pattern the fairness monitor should surface.
        const p = 0.15 + readiness / 140 - (s.branch === "ENTC" ? 0.22 : 0);
        const shortlisted = tr() < p;
        const offered = d.status === "closed" && shortlisted && tr() < 0.45;
        if (offered) offersHeld.set(s.id, (offersHeld.get(s.id) ?? 0) + 1);
        apps.push({
          tenant_id: t.id, drive_id: driveId, student_id: s.id, applied_at: iso(d.day - 10),
          stage: offered ? "offered" : shortlisted ? (d.status === "shortlisting" ? "proposed_shortlist" : "interview") : d.status === "shortlisting" ? "applied" : "rejected",
          shortlisted_at: shortlisted && d.status === "closed" ? iso(d.day - 10 + int(tr, 3, 9)) : null, offer_ctc: offered ? d.ctc : null,
        });
      }
      await insertMany(db, "eligibility_decisions", decisions);
      await insertMany(db, "applications", apps);
    }

    // Mock-drive question banks.
    const bank = generateAptitudeBank(`${t.id}-bank`);
    await insertMany(db, "questions", [
      ...bank.map((q) => ({ tenant_id: t.id, kind: "aptitude", topic: q.topic, prompt: q.prompt, options: JSON.stringify(q.options), answer: q.answer, tests: null, skill: "aptitude" })),
      ...CODING_BANK.map((p) => ({ tenant_id: t.id, kind: "coding", topic: p.topic, prompt: JSON.stringify({ title: p.title, prompt: p.prompt, starter: p.starter, difficulty: p.difficulty }), options: null, answer: null, tests: JSON.stringify(p.tests), skill: "dsa" })),
    ]);
    const roleOfTopic = (topic: string) => ROLES.filter((x) => x.interviewTopics.includes(topic)).map((x) => x.id);
    await insertMany(db, "interview_questions", INTERVIEW_TEMPLATES.flatMap((q, i) => roleOfTopic(q.topic).map((role) => ({
      tenant_id: t.id, role, topic: q.topic, prompt: q.prompt, rubric: JSON.stringify(q.rubric), status: i % 9 === 4 ? "ai_draft" : "approved", source: "template-agent",
    }))));

    // Past mock attempts with reports (feeds predictions, cohort reports and Rahul's story).
    const aptRows = (await db.query<{ id: number; topic: string }>("select id, topic from questions where tenant_id=$1 and kind='aptitude'", [t.id])).rows;
    const attempts: Row[] = [], paths: Row[] = [];
    for (const s of active) {
      const hero = s.name === "Rahul Sharma";
      if (!hero && tr() > 0.6) continue;
      const states = statesBy.get(s.id) ?? {};
      const ready = roleGap(s.target_role, states).readiness / 100;
      const set = pickAptitudeSet(aptRows, `${s.id}-1`);
      const aCorrect = hero ? 21 : Math.round(Math.min(30, Math.max(6, 12 + ready * 14 + (tr() - 0.5) * 10)));
      // Spread correct answers evenly across topics (k-th question of each topic first).
      const seenT = new Map<string, number>();
      const ranked = set.map((q, i) => { const k = seenT.get(q.topic) ?? 0; seenT.set(q.topic, k + 1); return { i, k }; }).sort((x, y) => x.k - y.k || x.i - y.i);
      const correctIdx = new Set(ranked.slice(0, aCorrect).map((x) => x.i));
      const aptitude = set.map((q, i) => ({ topic: q.topic, correct: correctIdx.has(i) }));
      const passed1 = hero ? 4 : Math.min(5, int(tr, 1, 5)), passed2 = hero ? 2 : Math.min(5, Math.round(ready * 5 + tr() * 2));
      const coding = [{ title: "Sum of evens", topic: "Arrays", passed: passed1, total: 5 }, { title: "Two sum", topic: "Hashing", passed: passed2, total: 5 }];
      const topics = ROLES.find((x) => x.id === s.target_role)!.interviewTopics.slice(0, 5);
      const interview = topics.map((topic) => {
        const tpl = INTERVIEW_TEMPLATES.find((q) => q.topic === topic)!;
        const sc = hero ? (topic === "sql" ? 1 : topic === "system_design" ? 2 : 3) : Math.max(0, Math.min(4, Math.round(ready * 4 + (tr() - 0.5) * 2)));
        return { topic, score: sc, missed: tpl.rubric.slice(sc).map((g) => g[0]) };
      });
      const report = buildReport({ aptitude, coding, interview });
      attempts.push({ tenant_id: t.id, student_id: s.id, role: s.target_role, stage: "done", aptitude: JSON.stringify({ correct: aCorrect }), coding: JSON.stringify(coding), interview: JSON.stringify(interview), report: JSON.stringify(report), created_at: iso(-int(tr, 10, 40)), completed_at: iso(-int(tr, 5, 9)) });
      const items = buildPath(ROLES.find((x) => x.id === s.target_role)!.name, report.weak, roleGap(s.target_role, states).gaps.slice(0, 2));
      const progress = hero ? 0 : int(tr, 0, items.length);
      paths.push({ tenant_id: t.id, student_id: s.id, role: s.target_role, items: JSON.stringify(items.map((it, i) => (i < progress ? { ...it, status: "done" } : it))), basis: JSON.stringify({ report: report.summary }), created_at: iso(-5) });
    }
    await insertMany(db, "mock_attempts", attempts);
    await insertMany(db, "learning_paths", paths);

    await insertMany(db, "mail_templates", [{ tenant_id: t.id, subject: `Campus placement invitation – ${t.name}, Batch 2027`, body: `Dear {{company}} team,\n\nWe invite {{company}} to recruit from the 2027 graduating batch at ${t.name}, ${t.city}. ${active.length} final-year students across CSE, IT, ENTC and MECH, each with an evidence-backed skill profile.\n\nPlease reply with your preferred dates for a campus drive and the roles you are hiring for.\n\nRegards,\nTraining & Placement Cell` }]);
    if (t.id === "nit") {
      const sentAt = iso(-4);
      const replies: Record<number, string> = {
        8: "Thanks for the invite! We'd like to visit for a Data Analyst drive. 14 Jan or 15 Jan works for our panel.",
        9: "Happy to participate. Could we come on " + new Date(now.getTime() + 9 * DAY).toUTCString().slice(5, 11) + "? Hiring 2 backend devs.",
        11: "We are interested. Any weekday after 20 Jan 2027 is fine. Roles: frontend.",
      };
      await insertMany(db, "mail_outbox", comps.map((c, i) => ({ tenant_id: t.id, company_id: c.id, subject: "Campus placement invitation – Batch 2027", body: "(template v1)", sent_at: sentAt, status: replies[i] ? "replied" : "sent", reply: replies[i] ?? null, replied_at: replies[i] ? iso(-2) : null })));
      await insertMany(db, "interventions", [
        { tenant_id: t.id, skill: "sql", title: "SQL bootcamp (3 days)", held_on: iso(-120).slice(0, 10), cohort: "CSE 2027", before_pct: 61, after_pct: 26 },
        { tenant_id: t.id, skill: "aptitude", title: "Aptitude sprint", held_on: iso(-80).slice(0, 10), cohort: "All 2027", before_pct: 48, after_pct: 31 },
      ]);
    }

    for (const ru of [
      { id: `${t.id}-officer`, role: "officer", name: t.id === "nit" ? "Priya Kulkarni" : "Meera Joshi", title: "Training & Placement Officer", email: `tpo@${t.id}.example` },
      { id: `${t.id}-hod`, role: "dept_head", name: t.id === "nit" ? "Dr. Anil Deshmukh" : "Dr. Kiran Pawar", title: "Head of Department, CSE", email: `hod.cse@${t.id}.example`, branch: "CSE" },
      { id: `${t.id}-student`, role: "student", name: active[0].name, title: `${active[0].branch}, Batch 2027`, email: active[0].email, student_id: active[0].id },
      { id: `${t.id}-recruiter`, role: "recruiter", name: t.id === "nit" ? "Kavya Iyer" : "Rohit Menon", title: `Campus Recruiter, ${comps[0].name}`, email: `kavya@${comps[0].name.toLowerCase().replace(/[^a-z]/g, "")}.example`, company_id: comps[0].id },
      ...(t.id === "nit" ? [
        { id: "nit-minor", role: "student", name: "Sneha Patil", title: "CSE, First year (under 18)", email: "sneha.patil@nit.example", student_id: "nit-s900" },
        { id: "nit-recruiter2", role: "recruiter", name: "Arjun Mehta", title: `Talent Partner, ${comps[1].name}`, email: "arjun@ferroanalytics.example", company_id: comps[1].id },
      ] : []),
    ]) users.push({ tenant_id: t.id, university_id: "wstu", ...ru });

    await audit(db, t.id, "system", "tenant.provisioned", "tenant", t.id, { name: t.name, isolation: "postgres-rls" });
    await audit(db, t.id, "profiling-agent", "skills.recomputed", "cohort", "2027", { students: active.length, evidence: evidence.length });
    await audit(db, t.id, "seed-officer", "rules.published", "rule_set", std2, { name: "Standard tech drive", version: 2 });
    await insertMany(db, "agent_actions", [
      { tenant_id: t.id, agent: "profiling-agent", kind: "profile.recompute", summary: `Recomputed skill states for ${active.length} students from ${evidence.length} evidence items`, status: "auto_applied", created_at: iso(-1) },
      { tenant_id: t.id, agent: "eligibility-agent", kind: "eligibility.evaluate", summary: "Evaluated eligibility for past drives (all reviewed by officer)", status: "approved", reviewed_by: "seed-officer", affects_candidacy: true, created_at: iso(-15) },
    ]);
  }
  await insertMany(db, "users", users.map((u) => ({ tenant_id: null, university_id: null, title: null, student_id: null, company_id: null, branch: null, ...u })));
  await insertMany(db, "recruiter_access", [
    { tenant_id: "nit", user_id: "nit-recruiter", status: "approved", approved_by: "nit-officer" },
    { tenant_id: "nit", user_id: "nit-recruiter2", status: "pending" },
    { tenant_id: "rce", user_id: "rce-recruiter", status: "approved", approved_by: "rce-officer" },
  ]);
  await db.query("select setval('evidence_id_seq', (select max(id) from evidence))");
}
