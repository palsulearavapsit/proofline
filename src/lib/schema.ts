// Tenant-owned tables are protected by FORCE'd row-level-security policies using transaction-local scope.

export const TENANT_TABLES = [
  "students", "consents", "evidence", "student_skills", "companies", "job_descriptions", "drives",
  "drive_events", "rule_sets", "eligibility_decisions", "appeals", "applications", "agent_actions", "repo_defense_runs",
  "audit_log", "questions", "interview_questions", "mock_attempts", "learning_paths", "mail_templates",
  "mail_outbox", "interventions", "risk_flags", "recruiter_access", "data_requests", "profile_cache",
] as const;

export const SCHEMA = `
do $$ begin
  create role app_user nologin;
exception when duplicate_object or insufficient_privilege then
  null;
end $$;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'app_user') then
    grant app_user to current_user;
  end if;
exception when insufficient_privilege or undefined_object or invalid_grant_operation then
  null;
end $$;
create table if not exists universities (id text primary key, name text not null);
create table if not exists tenants (
  id text primary key, university_id text not null references universities(id), name text not null,
  code text not null, city text, config jsonb not null default '{}'::jsonb,
  sign_public_key text, sign_private_key text
);
create table if not exists users (
  id text primary key, tenant_id text references tenants(id), university_id text references universities(id),
  role text not null check (role in ('student','officer','dept_head','recruiter','uni_admin')),
  name text not null, email text not null, auth_user_id text, title text, student_id text, company_id text, branch text
);
create table if not exists sessions (token text primary key, user_id text not null references users(id), created_at timestamptz not null default now());
create table if not exists market_jobs (
  id serial primary key, company text not null, title text not null, role text, text text not null,
  skills jsonb not null default '[]'::jsonb, posted_at date not null, source text not null default 'job-board feed'
);

create table if not exists students (
  id text primary key, tenant_id text not null references tenants(id), name text not null, roll text not null,
  email text not null, branch text not null, batch int not null, gender text not null, category text not null,
  dob date not null, cgpa numeric(4,2) not null, backlogs int not null default 0, github text, leetcode text,
  target_role text, mentor text, parental_consent boolean not null default false,
  outcome text, outcome_ctc numeric, claims jsonb not null default '[]'::jsonb, created_at timestamptz not null default now()
);
create table if not exists consents (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  purpose text not null, granted boolean not null, notice_version text not null default 'v1.2',
  changed_at timestamptz not null default now(), unique (student_id, purpose)
);
create table if not exists evidence (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  type text not null check (type in ('repo','leetcode','assessment','mentor_attestation','certificate','project','lab','competition')),
  source text not null, title text not null, url text, details jsonb not null default '{}'::jsonb,
  skills jsonb not null default '[]'::jsonb, observed_at timestamptz not null, created_at timestamptz not null default now()
);
select set_config('app.system', 'true', true);
delete from evidence e
using (
  select student_id, lower(trim(title)) as normalized_title, min(id) as keep_id
  from evidence
  group by student_id, lower(trim(title))
  having count(*) > 1
) duplicates
where e.student_id=duplicates.student_id
  and lower(trim(e.title))=duplicates.normalized_title
  and e.id<>duplicates.keep_id;
create table if not exists repo_defense_runs (
  id text primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  skill text not null, evidence_id int not null references evidence(id) on delete cascade, challenge jsonb not null,
  status text not null check (status in ('pending','passed','failed','expired')),
  started_at timestamptz not null default now(), expires_at timestamptz not null, completed_at timestamptz,
  passed int, total int, code_hash text
);
create table if not exists student_skills (
  tenant_id text not null, student_id text not null references students(id) on delete cascade, skill text not null,
  state text not null, confidence int not null, evidence_ids jsonb not null, reasons jsonb not null,
  verified_at timestamptz, expires_at timestamptz, updated_at timestamptz not null default now(),
  primary key (student_id, skill)
);
create table if not exists companies (
  id text primary key, tenant_id text not null, name text not null, email text not null, sector text,
  contact text, past_ctc numeric, engagement int not null default 0
);
create table if not exists job_descriptions (
  id serial primary key, tenant_id text not null, company_id text, title text not null, text text not null,
  skills jsonb not null default '[]'::jsonb, posted_at date not null default current_date
);
create table if not exists rule_sets (
  id serial primary key, tenant_id text not null, name text not null, version int not null, rules jsonb not null,
  created_by text not null, created_at timestamptz not null default now(), note text, unique (tenant_id, name, version)
);
create table if not exists drives (
  id serial primary key, tenant_id text not null, company_id text not null, title text not null, role text not null,
  ctc numeric not null, status text not null default 'scheduled', rule_set_id int references rule_sets(id),
  jd_skills jsonb not null default '[]'::jsonb, batch int not null, student_capacity int,
  round_structure jsonb not null default '[]'::jsonb, created_at timestamptz not null default now()
);
create table if not exists drive_events (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  kind text not null, starts_at timestamptz not null, ends_at timestamptz not null, venue text not null,
  status text not null default 'confirmed'
);
create table if not exists eligibility_decisions (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  student_id text not null references students(id) on delete cascade, rule_set_id int not null, rule_version int not null,
  eligible boolean not null, inputs jsonb not null, results jsonb not null, status text not null default 'pending_review',
  reviewed_by text, override_reason text, decided_at timestamptz not null default now(), unique (drive_id, student_id)
);
create table if not exists appeals (
  id serial primary key, tenant_id text not null, decision_id int not null references eligibility_decisions(id) on delete cascade,
  student_id text not null, reason text not null, status text not null default 'open', resolution text,
  resolved_by text, created_at timestamptz not null default now()
);
create table if not exists applications (
  id serial primary key, tenant_id text not null, drive_id int not null references drives(id) on delete cascade,
  student_id text not null references students(id) on delete cascade, stage text not null default 'applied',
  recruiter_note text, offer_ctc numeric, applied_at timestamptz not null default now(),
  shortlisted_at timestamptz, updated_at timestamptz not null default now(), unique (drive_id, student_id)
);
create table if not exists agent_actions (
  id serial primary key, tenant_id text not null, agent text not null, kind text not null, summary text not null,
  payload jsonb not null default '{}'::jsonb, explanation jsonb not null default '[]'::jsonb,
  affects_candidacy boolean not null default false, status text not null default 'proposed',
  reviewed_by text, review_note text, created_at timestamptz not null default now(), reviewed_at timestamptz
);
create table if not exists audit_log (
  seq bigint not null, tenant_id text not null, ts timestamptz not null, actor text not null, action text not null,
  entity text not null, entity_id text, data jsonb not null, prev_hash text not null, hash text not null,
  primary key (tenant_id, seq)
);
create table if not exists questions (
  id serial primary key, tenant_id text not null, kind text not null check (kind in ('aptitude','coding')),
  topic text not null, prompt text not null, options jsonb, answer text, tests jsonb, skill text,
  active boolean not null default true
);
create table if not exists interview_questions (
  id serial primary key, tenant_id text not null, role text not null, topic text not null, prompt text not null,
  rubric jsonb not null, status text not null default 'ai_draft', source text not null default 'template-agent'
);
create table if not exists mock_attempts (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  role text not null, stage text not null default 'aptitude', aptitude jsonb, coding jsonb, interview jsonb,
  report jsonb, created_at timestamptz not null default now(), completed_at timestamptz
);
create table if not exists learning_paths (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  role text not null, items jsonb not null, basis jsonb not null, created_at timestamptz not null default now()
);
create table if not exists mail_templates (id serial primary key, tenant_id text not null, subject text not null, body text not null, updated_at timestamptz not null default now());
create table if not exists mail_outbox (
  id serial primary key, tenant_id text not null, company_id text not null, subject text not null, body text not null,
  sent_at timestamptz not null default now(), status text not null default 'sent', reply text, replied_at timestamptz
);
create table if not exists interventions (
  id serial primary key, tenant_id text not null, skill text not null, title text not null, held_on date not null,
  cohort text not null, before_pct int not null, after_pct int
);
create table if not exists risk_flags (
  id serial primary key, tenant_id text not null, student_id text not null references students(id) on delete cascade,
  probability numeric not null, factors jsonb not null, status text not null default 'proposed',
  mentor text, reviewed_by text, created_at timestamptz not null default now()
);
create table if not exists recruiter_access (
  id serial primary key, tenant_id text not null, user_id text not null references users(id), status text not null default 'pending',
  approved_by text, unique (tenant_id, user_id)
);
create table if not exists data_requests (
  id serial primary key, tenant_id text not null, student_id text not null, kind text not null, status text not null default 'open',
  created_at timestamptz not null default now()
);

create table if not exists profile_cache (
  tenant_id text not null,
  student_id text not null references students(id) on delete cascade,
  payload jsonb not null,
  expires_at timestamptz not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, student_id)
);

-- Audit log is append-only: updates and deletes are rejected by the database itself.
create or replace function audit_immutable() returns trigger language plpgsql as $$
begin raise exception 'audit_log is append-only'; end $$;
drop trigger if exists audit_no_update on audit_log;
create trigger audit_no_update before update or delete on audit_log for each row execute function audit_immutable();

create or replace function get_tenant_signing_private_key(p_tenant_id text) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if current_setting('app.system', true) <> 'true' then
    raise insufficient_privilege;
  end if;
  return (select sign_private_key from tenants where id = p_tenant_id);
end $$;
revoke all on function get_tenant_signing_private_key(text) from public;
`;

export function rlsSql(): string {
  const tenantPolicies = TENANT_TABLES.map(
    (t) => `
alter table ${t} enable row level security;
alter table ${t} force row level security;
drop policy if exists tenant_isolation on ${t};
create policy tenant_isolation on ${t}
  using (current_setting('app.system', true) = 'true' or tenant_id = current_setting('app.tenant_id', true))
  with check (current_setting('app.system', true) = 'true' or tenant_id = current_setting('app.tenant_id', true));`,
  ).join("\n");
  const systemPolicies = ["universities", "users", "sessions"].map((t) => `
alter table ${t} enable row level security;
alter table ${t} force row level security;
drop policy if exists system_scope on ${t};
create policy system_scope on ${t}
  using (current_setting('app.system', true) = 'true')
  with check (current_setting('app.system', true) = 'true');`).join("\n");
  return `do $$ begin
    if exists (select 1 from pg_roles where rolname = 'app_user') then
      grant select, insert, update, delete on all tables in schema public to app_user;
      grant usage, select, update on all sequences in schema public to app_user;
      revoke select on tenants from app_user;
      grant select (id, university_id, name, code, city, config, sign_public_key) on tenants to app_user;
      grant execute on function get_tenant_signing_private_key(text) to app_user;
      revoke update, delete on tenants from app_user;
      revoke insert, update, delete on market_jobs from app_user;
      revoke update, delete on universities from app_user;
      revoke update, delete on audit_log from app_user;
    end if;
  exception when insufficient_privilege or undefined_object or invalid_grant_operation then
    null;
  end $$;
alter table tenants enable row level security;
alter table tenants force row level security;
drop policy if exists system_scope on tenants;
drop policy if exists tenant_isolation on tenants;
drop policy if exists tenant_scope on tenants;
create policy tenant_scope on tenants
  using (current_setting('app.system', true) = 'true' or id = current_setting('app.tenant_id', true))
  with check (current_setting('app.system', true) = 'true' or id = current_setting('app.tenant_id', true));
${systemPolicies}
${tenantPolicies}`;
}
