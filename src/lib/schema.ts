// Postgres schema. Every tenant-owned table carries tenant_id and is protected by a FORCE'd row-level-security
// policy. The app runs tenant queries as the non-superuser role `app_user` with `app.tenant_id` set per
// transaction, so a query can never read or write another college's rows, even if application code forgets a filter.

export const TENANT_TABLES = [
  "students", "consents", "evidence", "student_skills", "companies", "job_descriptions", "drives",
  "drive_events", "rule_sets", "eligibility_decisions", "appeals", "applications", "agent_actions", "repo_defense_runs",
  "audit_log", "questions", "interview_questions", "mock_attempts", "learning_paths", "mail_templates",
  "mail_outbox", "interventions", "risk_flags", "recruiter_access", "data_requests",
] as const;

export const SCHEMA = `
create table universities (id text primary key, name text not null);
create table tenants (
  id text primary key, university_id text not null references universities(id), name text not null,
  code text not null, city text, config jsonb not null default '{}'::jsonb,
  sign_public_key text, sign_private_key text
);
create table users (
  id text primary key, tenant_id text references tenants(id), university_id text references universities(id),
  role text not null check (role in ('student','officer','dept_head','recruiter','uni_admin')),
  name text not null, email text not null, auth_user_id text, title text, student_id text, company_id text, branch text
);
create table sessions (token text primary key, user_id text not null references users(id), created_at timestamptz not null default now());
create table market_jobs (
  id serial primary key, company text not null, title text not null, role text, text text not null,
  skills jsonb not null default '[]'::jsonb, posted_at date not null, source text not null default 'job-board feed'
);

create table students (
  id text primary key, tenant_id text not null references tenants(id), name text not null, roll text not null,
  email text not null, branch text not null, batch int not null, gender text not null, category text not null,
  dob date not null, cgpa numeric(4,2) not null, backlogs int not null default 0, github text, leetcode text,
  target_role text, mentor text, parental_consent boolean not null default false,
  outcome text, outcome_ctc numeric, claims jsonb not null default '[]'::jsonb, created_at timestamptz not null default now()
);
create table consents (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  purpose text not null, granted boolean not null, notice_version text not null default 'v1.2',
  changed_at timestamptz not null default now(), unique (student_id, purpose)
);
create table evidence (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  type text not null check (type in ('repo','leetcode','assessment','mentor_attestation','certificate','project','lab','competition')),
  source text not null, title text not null, url text, details jsonb not null default '{}'::jsonb,
  skills jsonb not null default '[]'::jsonb, observed_at timestamptz not null, created_at timestamptz not null default now()
);
create table repo_defense_runs (
  id text primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  skill text not null, evidence_id int not null references evidence(id) on delete cascade, challenge jsonb not null,
  status text not null check (status in ('pending','passed','failed','expired')),
  started_at timestamptz not null default now(), expires_at timestamptz not null, completed_at timestamptz,
  passed int, total int, code_hash text
);
create table student_skills (
  tenant_id text not null, student_id text not null references students(id) on delete cascade, skill text not null,
  state text not null, confidence int not null, evidence_ids jsonb not null, reasons jsonb not null,
  verified_at timestamptz, expires_at timestamptz, updated_at timestamptz not null default now(),
  primary key (student_id, skill)
);
create table companies (
  id text primary key, tenant_id text not null, name text not null, email text not null, sector text,
  contact text, past_ctc numeric, engagement int not null default 0
);
create table job_descriptions (
  id serial primary key, tenant_id text not null, company_id text, title text not null, text text not null,
  skills jsonb not null default '[]'::jsonb, posted_at date not null default current_date
);
create table rule_sets (
  id serial primary key, tenant_id text not null, name text not null, version int not null, rules jsonb not null,
  created_by text not null, created_at timestamptz not null default now(), note text, unique (tenant_id, name, version)
);
create table drives (
  id serial primary key, tenant_id text not null, company_id text not null, title text not null, role text not null,
  ctc numeric not null, status text not null default 'scheduled', rule_set_id int references rule_sets(id),
  jd_skills jsonb not null default '[]'::jsonb, batch int not null, student_capacity int,
  round_structure jsonb not null default '[]'::jsonb, created_at timestamptz not null default now()
);
create table drive_events (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  kind text not null, starts_at timestamptz not null, ends_at timestamptz not null, venue text not null,
  status text not null default 'confirmed'
);
create table eligibility_decisions (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  student_id text not null references students(id) on delete cascade, rule_set_id int not null, rule_version int not null,
  eligible boolean not null, inputs jsonb not null, results jsonb not null, status text not null default 'pending_review',
  reviewed_by text, override_reason text, decided_at timestamptz not null default now(), unique (drive_id, student_id)
);
create table appeals (
  id serial primary key, tenant_id text not null, decision_id int not null references eligibility_decisions(id) on delete cascade,
  student_id text not null, reason text not null, status text not null default 'open', resolution text,
  resolved_by text, created_at timestamptz not null default now()
);
create table applications (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  student_id text not null references students(id) on delete cascade, stage text not null default 'applied',
  recruiter_note text, offer_ctc numeric, applied_at timestamptz not null default now(),
  shortlisted_at timestamptz, updated_at timestamptz not null default now(), unique (drive_id, student_id)
);
create table agent_actions (
  id serial primary key, tenant_id text not null, agent text not null, kind text not null, summary text not null,
  payload jsonb not null default '{}'::jsonb, explanation jsonb not null default '[]'::jsonb,
  affects_candidacy boolean not null default false, status text not null default 'proposed',
  reviewed_by text, review_note text, created_at timestamptz not null default now(), reviewed_at timestamptz
);
create table audit_log (
  seq bigint not null, tenant_id text not null, ts timestamptz not null, actor text not null, action text not null,
  entity text not null, entity_id text, data jsonb not null, prev_hash text not null, hash text not null,
  primary key (tenant_id, seq)
);
create table questions (
  id serial primary key, tenant_id text not null, kind text not null check (kind in ('aptitude','coding')),
  topic text not null, prompt text not null, options jsonb, answer text, tests jsonb, skill text,
  active boolean not null default true
);
create table interview_questions (
  id serial primary key, tenant_id text not null, role text not null, topic text not null, prompt text not null,
  rubric jsonb not null, status text not null default 'ai_draft', source text not null default 'template-agent'
);
create table mock_attempts (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  role text not null, stage text not null default 'aptitude', aptitude jsonb, coding jsonb, interview jsonb,
  report jsonb, created_at timestamptz not null default now(), completed_at timestamptz
);
create table learning_paths (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  role text not null, items jsonb not null, basis jsonb not null, created_at timestamptz not null default now()
);
create table mail_templates (id serial primary key, tenant_id text not null, subject text not null, body text not null, updated_at timestamptz not null default now());
create table mail_outbox (
  id serial primary key, tenant_id text not null, company_id text not null, subject text not null, body text not null,
  sent_at timestamptz not null default now(), status text not null default 'sent', reply text, replied_at timestamptz
);
create table interventions (
  id serial primary key, tenant_id text not null, skill text not null, title text not null, held_on date not null,
  cohort text not null, before_pct int not null, after_pct int
);
create table risk_flags (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  probability numeric not null, factors jsonb not null, status text not null default 'proposed',
  mentor text, reviewed_by text, created_at timestamptz not null default now()
);
create table recruiter_access (
  id serial primary key, tenant_id text not null, user_id text not null references users(id), status text not null default 'pending',
  approved_by text, unique (tenant_id, user_id)
);
create table data_requests (
  id serial primary key, tenant_id text not null, student_id text not null, kind text not null, status text not null default 'open',
  created_at timestamptz not null default now()
);

-- Audit log is append-only: updates and deletes are rejected by the database itself.
create function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
create trigger audit_no_update before update or delete on audit_log for each row execute function audit_immutable();

create role app_user nologin;
grant select on universities, users, market_jobs to app_user;
-- column grant: tenant signing private keys are never readable by the app role
grant select (id, university_id, name, code, city, config, sign_public_key) on tenants to app_user;
`;

export function rlsSql(): string {
  return TENANT_TABLES.map(
    (t) => `
alter table ${t} enable row level security;
alter table ${t} force row level security;
create policy tenant_isolation on ${t}
  using (tenant_id = current_setting('app.tenant_id', true))
  with check (tenant_id = current_setting('app.tenant_id', true));
grant select, insert, update, delete on ${t} to app_user;`,
  ).join("\n") + `\ngrant usage on all sequences in schema public to app_user;\nrevoke update, delete on audit_log from app_user;`;
}
