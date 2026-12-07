# Proofline: Agentic Placement Intelligence Platform

**Quasar 5.0 · EdTech problem statement.** A multi-tenant platform that turns student evidence (repos, coding records, assessments, mentor sign-offs) into a **Verified Skill Graph**, closes gaps before drive season with AI-built learning paths, and replaces spreadsheet placement work with versioned, auditable workflows. AI agents do the busywork; a T&P officer approves anything that affects a student's candidacy.

> No skill is verified until the proof is in.

## Run it

Requires Node 22+ (tested on Node 24).

Start the app with Python; it installs dependencies with `npm ci` if they are missing:

```powershell
python run.py
```

Or run the npm commands directly:

```powershell
npm install
npm run dev
```

Open http://localhost:3000 and pick a demo user. Local development uses **in-memory Postgres (PGlite)** and seeds reproducible demo data on startup. To persist local data between restarts, set `PGLITE_DATA_DIR=./data` (keep it outside OneDrive-synced folders).

For Vercel, configure the Supabase Postgres **transaction-pooler** connection string as the server-only `DATABASE_URL`. Configure `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` for Supabase Auth. The app creates its schema on first connection. Production demo accounts are provisioned only when `PROOFLINE_DEMO_MODE=true`; the first login-page visit or demo sign-in seeds missing demo persona records.

Production sign-in uses Supabase Auth; public sign-up must remain disabled. An administrator creates/invites the account through Supabase Auth, then provisions its application role by linking the verified Supabase Auth user UUID to an existing `users` row using a trusted database session:

```sql
UPDATE users
SET auth_user_id = '<verified-supabase-auth-user-uuid>'
WHERE lower(email) = lower('<institutional-email>');
```

Confirm exactly one row was updated. The app derives roles from this database row, never from user-editable Auth metadata. Keep all database and Auth admin credentials server-side; never put service-role keys in browser code or chat. Until the production Supabase connection and an invited test account are configured, hosted Auth and role provisioning remain unverified.

A fresh production database normally contains the schema only: there is no institution, tenant, student, company, or application-user provisioning UI yet. With demo mode enabled, the app provisions the Northfield demo tenant, six persona accounts, and their required student/recruiter records. Otherwise, load and review real account records through a trusted administrative process before linking accounts; include the correct tenant and related `student_id`/`company_id` relationships where applicable.

```powershell
npm test        # 57 tests: engines, RLS cross-tenant leak tests, audit chain, sandbox, credentials
npm run build   # production build
```

Optional environment variables (see `.env.example`):

| Variable | Effect |
|---|---|
| `DATABASE_URL` | Supabase Postgres URL; required on Vercel (use a server-only Vercel environment variable) |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL for server-side Auth |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Supabase publishable key for Auth; safe for browser exposure, unlike service-role keys |
| `PROOFLINE_DEMO_MODE` | Set to exactly `true` to enable production demo sign-in and on-demand demo persona seeding |
| `GITHUB_TOKEN` | Raises the GitHub API limit for live repo import (works without it at 60 requests/hour) |
| `ANTHROPIC_API_KEY` | Interview-question agent drafts with Claude instead of templates (drafts still need officer approval) |
| `PGLITE_DATA_DIR` | Persist the local PGlite database to disk |

## Demo personas

| College (tenant) | User | Role |
|---|---|---|
| Northfield Institute of Technology | Rahul Sharma | Student (the problem statement's example) |
| | Sneha Patil | Student, **under 18** (parental-consent flow) |
| | Priya Kulkarni | T&P Officer |
| | Dr. Anil Deshmukh | Head of Department (CSE-scoped view) |
| | Kavya Iyer | Recruiter, access approved |
| | Arjun Mehta | Recruiter, access **pending** |
| Riverside College of Engineering | Aditya Rao, Meera Joshi, Rohit Menon | Student, Officer, Recruiter (second tenant) |
| University | Dr. S. Venkatesh | University admin (aggregates only) |

## 5-minute demo script

1. **Rahul → Skill profile.** Every skill sits on the *Claimed → Observed → Evidence-linked → Verified / Expired* ladder, with its evidence, confidence and re-verify date. Open "Why this state?". Docker is only *Claimed*, and the Linux lab test is *Expired* (over a year old).
2. **Link GitHub** with any public username (e.g. `octocat`): read-only import, the commit-history coherence check, and a profile recompute. Click **Generate resume**: one click, built only from verified evidence.
3. **Mock drive → Backend Developer.** 30 aptitude questions (a unique set per student), 2 coding problems graded in a WebAssembly sandbox (try an infinite loop), and a role interview scored against a concept rubric. The report shows score per round and where marks were lost. The seeded report reads: *"Weak in Problem solving + SQL & Databases."*
4. **Learning path.** The tasks produce new evidence (a project repo goes to the mentor for sign-off), then you retake the mock drive.
5. **My drives.** Eligibility per drive, with the exact rule that failed in plain words. **Appeal** it.
6. **Privacy & consent.** Withdraw GitHub: the evidence is *deleted* and the profile is recomputed. Download all your data. Download a **signed skill credential** and verify it at `/verify` (edit one character and it fails).
7. **Priya → Dashboard.** Six KPIs plus a cohort heatmap by branch × skill, and before/after training impact.
8. **Industry demand → Run agent.** 42% of new jobs want Docker vs 15% of the batch verified, so the agent proposes training. **Approvals**: approve it.
9. **Students → Run predictive agent.** Batch forecast plus students *proposed* for support, with each factor shown. Confirm one and assign a mentor. No label exists until you do.
10. **Company outreach.** One-click bulk invite. On Helio Mobility's reply, run the **scheduling agent**: it reads the date from the email, sees that it clashes with an existing drive, and proposes the next free day. Approve it and the drive appears on the calendar.
11. **Drives → Kestrel Fintech.** Recruiter-proposed shortlist awaiting approval. Check **Fairness**: the four-fifths rule flags ENTC.
12. **Audit & access → Run cross-tenant leak test.** An unfiltered query sees 0 rows from the other college, and cross-tenant writes, signing-key reads and audit edits are all blocked. The hash chain is verified live.
13. **Reports → NAAC / NIRF export**: one-click printable report and CSV.
14. **Kavya (recruiter)**: search by verified skills, with "matched because" reason codes and no hidden score. **Dr. Venkatesh**: per-college aggregates only.

## Requirement coverage

| Problem-statement requirement | Where |
|---|---|
| Student skill profile, self-filling, one-click resume | `/student/profile`, `/student/resume`; `lib/services/ingest.ts` (GitHub, LeetCode) |
| Safe code import (read-only, revocable, non-repo evidence) | Public read-only API; consent-gated; withdrawal deletes data; lab/cert/competition evidence form |
| Skill proof check (Claimed/Observed/Evidence-linked/Verified/Expired) | `lib/engine/skills.ts`: evidence-gated, expiry, confidence, plain-language reasons |
| Standards taxonomy (ESCO, O*NET, NSQF) + portable credentials | `lib/taxonomy.ts`; W3C VC / Open Badges 3.0-shaped credential signed with the tenant's Ed25519 key |
| Target companies + skill gap | `/student/targets`: fit from company JDs, readiness for every role, rising market skills |
| Mock drive (30 aptitude, unique per student; 2 × 10-mark coding; role interview) + report | `lib/engine/mock.ts`, `lib/sandbox.ts` (QuickJS WASM), `/student/mock` |
| Personal learning path producing new proof | `lib/engine/learning.ts`, `/student/path`; project submission → mentor review → verified |
| My drives + eligibility + appeal | `/student/drives`: per-rule pass/fail, officer-published decisions, appeals |
| Privacy & consent, "why every score" | `/student/privacy`: per-purpose consent, data export, erasure/correction requests |
| Cohort dashboard + reports (PDF/Excel) | `/officer`, `/officer/reports`, CSV export with formula-injection guard, print-to-PDF |
| Industry skill-gap profiler agent | `/officer/market`: ingests JDs (industry feed + recruiter JDs), rising-skill detection |
| Predictive placement agent | `lib/engine/predict.ts`: transparent logistic model; proposals need officer review; no behavioural signals for minors |
| Mock drive setup (banks, AI interview questions reviewed) | `/officer/mock` |
| Bulk mailing + tracked replies | `/officer/mail` |
| Drive management + auto allocation from email | `lib/engine/schedule.ts`: date parsing, clash detection, slot picking; officer confirms |
| Versioned eligibility rules, reproducible decisions | `lib/engine/eligibility.ts`, `/officer/rules`: immutable versions; decisions store version + inputs |
| Recruiter search with reasons, no secret score | `/recruiter`: consent-filtered, verified-only, "matched because…", alphabetical |
| AI helps, human decides; all AI actions logged | `agent_actions` queue at `/officer/agents`; candidacy-affecting actions are T&P-officer only |
| Fairness check (four-fifths) | `lib/engine/fairness.ts`, `/officer/fairness` |
| Accreditation export (NAAC/NIRF) | `/officer/reports/accreditation` + CSV |
| Tenant isolation + roles | Postgres **FORCE row-level security** on 24 tables (`lib/schema.ts`); roles: student, officer, dept head, recruiter, university admin |
| Tamper-evident audit | SHA-256 hash chain + database trigger that rejects UPDATE/DELETE (`lib/audit.ts`) |
| Integrity without AI-detection | Commit-history coherence, mentor walkthrough/live-modification sign-off. No AI-detection scores anywhere |

## Architecture

```
Next.js 16 (App Router, Server Components + Server Actions)
 ├─ src/app/{student,officer,recruiter,university}   role-gated pages
 ├─ src/app/actions/*                                 mutations; every one audited
 ├─ src/lib/engine/*                                  pure, unit-tested decision engines
 │    skills · eligibility · gap · predict · fairness · schedule · mock · learning
 ├─ src/lib/services/*                                profile recompute, ingestion, metrics
 ├─ src/lib/db.ts      withTenant(): SET ROLE app_user + app.tenant_id per transaction
 ├─ src/lib/schema.ts  tables + RLS policies + append-only audit trigger
 └─ Supabase Postgres in production · PGlite (Postgres 17 in WASM) locally · QuickJS (WASM code sandbox) · node:crypto (SHA-256, Ed25519)
```

Every tenant query runs inside `withTenant()`, which switches to a non-owner role and sets the tenant in a transaction-local setting. Postgres then filters every row, so a missing `WHERE` clause can't leak data. The university view queries each college inside its own scope and only aggregates.

## Honest limits (prototype)

- **Local sign-in** is a demo persona picker. Production uses Supabase Auth and maps verified Auth subjects to roles in the `users` table; account creation and role assignment require a trusted administrator. Live provider/database setup is not verified.
- **Bulk email** is queued in an outbox, not delivered. Replies are recorded or pasted in; plug in an email provider and an inbound webhook.
- **LeetCode's public GraphQL** sometimes blocks server requests; the error is shown, and seeded records cover the demo.
- **Per-tenant encryption keys, rate limits and siloed storage** are modelled in tenant config, but only signing keys are implemented. Field-level encryption and rate limiting are next.
- **Credential proof** uses Ed25519 over canonical JSON; a production issuer would use a standard cryptosuite (`eddsa-rdfc-2022`) and publish a DID document.
- The **market job feed** is seeded data standing in for a job-board API.
- Coding round supports **JavaScript** only (QuickJS).
