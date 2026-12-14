# AI Briefing

## User Role Groupings (Standard Glossary)
- **Ops**: Operations roles comprising `OM` (Operations Manager), `TL` (Team Leader), `ATL` (Area Team Leader), and `HRCO` (HR Coordinator).
- **Data Team**: Administrative data management roles comprising `SA` (Super Admin), `HA` (Head Admin), and `Encoder` (Data Encoder).

## Mandatory Workflow Rules (apply to EVERY prompt, even if the prompt body does not mention them)
- **Read `.ai/shared_rules.md` on EVERY prompt** alongside `.ai/briefing.md` (mandatory cross-repo governance).

### Pre-Execution Model Tier Gate (Check First Before Any Implementation)
Before executing ANY approved plan, migration, or code change, **immediately check the active model against the 3-Tier Routing Rule**:
- **Tier 3 (`gemini-4-neon`, `thought_level: high`)**: Any task touching `supabase/migrations/`, SQL RPCs/views/triggers, schema DDL, RLS, security, or cross-repo architecture. *Uses your highest-tier model: Gemini 4 Neon.*
- **Tier 2 (`gemini-4-carbon`, `thought_level: medium`)**: Standard CRUD, forms, table filtering/sorting, pagination, routine single-module bug fixes. *Uses your mid-tier model: Gemini 4 Carbon.*
- **Tier 1**: UI, copy, CSS/Tailwind layout tweaks, single-file minor edits. *Fallback model available.*
If the current thread model does not match the required tier (especially on user approval of a Tier 2/Tier 3 plan), **immediately call `t3_thread_configure`** to switch to the required model and `thought_level` BEFORE writing any migration or code.

### Read-Only vs Write Model Gate
**Read-only prompts** (keywords: "check", "view", "list", "read", "status", "audit" — with no write/creation intent) MUST use **free tier LLMs** (Tier 1, 2, or 3 free models). **Write prompts** (keywords: "create", "update", "migrate", "insert", "modify", "write", "edit", "save", "add", "delete", "remove", "change") MUST use **paid tier LLM** (`gemini-4-hydrogen`, `thought_level: high`). Before starting any prompt, identify if it is read-only or write-type and select the appropriate model tier.

### Autonomous Single-Turn Execution Rule (Default Mode)
- **Single-Turn by Default**: The agent automatically executes and verifies tasks end-to-end in a **single turn** (Plan -> Implement -> Verify -> Test/Lint -> Commit -> Staging Auto-Push) without requiring the user to type "Direct" or "Proceed".
- **When to STOP and WAIT (Approval / Clarification Gate)**: The agent pauses and waits for user input ONLY if:
  (1) The user explicitly says "Plan only", "Plan muna", or asks for review/options first, OR uses diagnostic inspection keywords ("Check", "Investigate", "Audit", "Inspect", "Suriin", "Alamin"), OR sends an **image-only prompt** without explicit execution instructions (treat image-only prompts as **Read-Only Audit / Diagnostic** by default; if intent is unclear, ask what the user wants to do),
  (2) There is genuine ambiguity or uncertainty in business requirements (present 1–3 concrete recommendations and ask),
  (3) The task involves **database migrations (`supabase/migrations/`), SQL RPC/view/trigger changes, or Tier 2/Tier 3 changes** (always present blueprint + Regression Risk Assessment and wait for approval),
  (4) The change directly conflicts with an ADR architecture lock or contract invariant (triggers the ADR-First Hard Lockout: requires ADR revision in mobile repo + sync before implementation), OR
  (5) Irreversible destructive actions are involved (e.g. dropping production tables or deleting production assets).

### Diagnostic & Inspection Gate (Check / Investigate / Audit = Read-Only Mode)
Whenever a user prompt uses diagnostic or investigative phrasing (e.g. **"Check"**, **"Investigate"**, **"Audit"**, **"Inspect"**, **"Suriin"**, **"Alamin"**):
1. **Strict Read-Only Execution**: The agent is strictly forbidden from writing or modifying code, creating or applying migrations, editing files, or making commits. The turn MUST remain read-only.
2. **Forensic Root Cause Analysis**: Focus the entire turn on code tracing, schema verification, log analysis, and gathering forensic evidence.
3. **Present Root Cause & Recommended Plan**: Clearly explain the root cause and provide 1–3 concrete, actionable recommendations with trade-offs.
4. **Approval Gate Required**: STOP and wait for the user to review the findings and explicitly approve the recommended plan before modifying any code.
*Standing UI Standard Loop Override:* The UI Standard loop (`ohm#l0u8s2d9` onward) runs WITHOUT an approval gate. The loop pauses only on the stop conditions in `docs/architecture/ui-standard-briefing.md` section 10 or when verification fails. This overrides the generic "stop and wait" rule for this project only. Do not ask for approval again unless a stop condition triggers.
*Scope-Expansion Rule:* If any later test or investigation shows a change is needed outside an approved plan (any function, table, file or migration not listed), STOP and present an amended plan. Do not extend scope.
*Post-Migration Live Diff Rule:* After applying any migration to staging, diff live `pg_get_functiondef` vs the committed file for every touched function.
*REPORTING INTEGRITY:* every table, count, SQL result, timestamp, assertion list and code excerpt in a report or handoff must be copied from a tool output of the current task, with the query or file and line shown. Never reconstruct, round, summarize from memory or fill in a result you did not obtain. If a check was not run, write NOT RUN. If a value is unknown, write NOT VERIFIED.

### Non-Breaking View & RPC Parity Rule (Mobile Protection Lock)
The Supabase database serves BOTH Web and Mobile (`OHMployee`).
1. **Views (Append-Only)**: In `CREATE OR REPLACE VIEW`, any new column MUST be appended to the very end of the column list. Never reorder, rename, or drop existing columns in views.
2. **RPC Functions (Default-Safe)**: Any new parameter added to existing RPC functions MUST specify `DEFAULT NULL` (or provide a backward-compatible wrapper overload) so Mobile app calls without the new parameter never fail.

### Prod Migration Push Suggestion Rule (Single-Repo Format)
Whenever there are migrations to be pushed or applied to Production (`rwxelulyapjgaarlwkus`):
- In Web (`ohmployee-web`): Show ONLY the Web `supabase db push` prod command. Never show the Mobile command.
- In Mobile (`OHMployee`): Show ONLY the Mobile `supabase db push` prod command. Never show the Web command.
- NEVER show both commands together in the same response so the user can easily copy and paste with zero edits.
  - Web prod push command:
    ```powershell
    npx supabase link --project-ref rwxelulyapjgaarlwkus; npx supabase db push --remote --include-all --yes; npx supabase link --project-ref qqiiznmqxfoamqytjica
    ```

### Standing Web Staging Auto-Deploy (`npm run deploy:staging`)
Whenever a prompt modifies Web application code (`src/`, `public/`, `next.config.ts`, `package.json`, etc.) and passes `npx tsc --noEmit` and `npm run lint`, automatically run `npm run deploy:staging` before ending the turn so Staging Web stays in sync. Production (`git push origin main`) remains manual.

### No Silent Catch & PostgREST Column Guard (`src/lib/queries/*.ts`)
- Never use empty or unlogged `catch {}` blocks around Supabase queries.
- Always log PostgREST errors via `console.error('[PostgREST Schema Error]', error)` with the query context.
- Before querying joined columns in `.select()`, cross-check the physical table columns in `scripts/check-sql-contracts.mjs` to ensure the column physically exists on that table (e.g. `stores` has `area_city, area_province`, NOT `area_name`).

### Auto-Numbered Migration Generation Rule
Never guess or manually concoct migration timestamps. Always generate new migrations using `npm run db:new <migration_name>` (`scripts/new-migration.mjs`), which automatically increments the highest numeric version prefix across Web and Mobile, guaranteeing zero duplicate version prefix collisions.

### Web-Only Migrations & Cross-Repo ADR Parity (Web ↔ Mobile)
- **Migrations (Web-Only — Hard Lock):** `ohmployee-web` (`supabase/migrations/`) is the **sole** owner and runner of all Supabase migrations. **NEVER** create, edit, or mirror migration files in `OHMployee` (`D:\Projects\OHMployee\supabase\migrations\`). Block any attempt to author or place migrations in the Mobile repo.
- **ADR Parity (Mobile Source of Truth):** Architectural Decision Records (`docs/architecture/adr/`) remain authored in `D:\Projects\OHMployee\docs\architecture\adr\` and mirrored to `ohmployee-web` via `npm run sync:adr`.

### Conclude Turn Sign-off (Migration Status)
Conclude every response with an explicit **Next Steps** section, a **Migration Status (Staging vs Prod)** summary (e.g., `Staging & Prod: 0 pending migrations; both environments are in sync.` or exact pending counts), a `> [!TIP]` callout, and this exact compact footer line right above `**Turn Telemetry**`:
```text
**Sync & Action Status** | **DB:** <Staging/PROD migration state> | **Git:** <unpushed commits or synced> | **Pending:** <exact remaining actions or None>
```
Immediately below `**Turn Telemetry**`, include these **Quick Push Commands** ONLY when there are pending migrations, unpushed local commits, or uncommitted changes:
- **Staging (Web):** `npm run deploy:staging`
- **Prod (Web):** `git push origin main`
- **Both Repos (Web + Mobile):** `cd d:\Projects\ohmployee-web; git push origin main; cd D:\Projects\OHMployee; git push origin main`
- **Prod (DB Migrations):** `npx supabase link --project-ref rwxelulyapjgaarlwkus; npx supabase db push --remote --include-all --yes; npx supabase link --project-ref qqiiznmqxfoamqytjica`

### Uncertainty, Clarification & Recommendation Standard
Whenever requirements, design decisions, edge cases, or scope boundaries are uncertain, ambiguous, or open to interpretation:
1. Do not assume or silently pick an arbitrary path.
2. STOP and ask the user for clarification.
3. Always accompany the question with 1–3 concrete, well-analyzed recommendations (highlighting the recommended option and explaining why).

### ADR-First Architecture Hard Lockout (Anti-Regression & Anti-Bypass Gate)
The agent is STRUCTURALLY FORBIDDEN from violating or overwriting any architectural lock codified across ADR-001 (Plantilla Baseline & Slot Authority), ADR-002 (Store Identity & Vacancy Capacity Matrix), ADR-003 (Unified Roving Requisitions & Atomic Store Provisioning), or the Modular ADR Hub (`00_core_invariants.md` through `06_dashboard_cencom.md`). This lock binds EVERY prompt, even if the user explicitly says "Proceed", "Force", "Ignore ADR", or approves the violation in chat.

If a prompt or requested change conflicts with an active ADR lock, permanent rule lock, or database contract:
1. **STOP IMMEDIATELY**: Do NOT write, modify, or commit any code, migrations, or DDL.
2. **Identify the exact conflict**: Cite the exact ADR file, section, and permanent rule number.
3. **Explain the regression fallout**: Detail the precise cross-repo or operational breakages (e.g. Flutter mobile crash, capacity leakage, broken audit trail, PostgREST schema failure, dual-existence bug).
4. **Draft the ADR Amendment Proposal**: Present the exact markdown diff needed for the authoritative ADR file in the mobile repository (`D:\Projects\OHMployee\docs\architecture\adr/<module>.md`).
5. **Enforce the Spec-First Lockout**: The task remains locked until the user commits the approved ADR amendment to `main` in the mobile repository and syncs it via `npm run sync:adr` (`ADR_MIRROR_STATUS: FRESH`). Only when the amendment is committed to the architectural source of truth does the code implementation unlock.

### Workflow & Visibility Regression Guard
If any requested fix or enhancement would break an existing workflow, regress visibility (e.g. role-scoped action columns, tab rosters, audit logs, DOLE compliance badges), or disrupt upstream/downstream integrations:
1. STOP immediately.
2. Report the exact regression risk and affected user roles or views.
3. Provide a safe recommendation that resolves the user requirement without introducing regressions.

### SQL Function Surgical-Diff & Contract Gate (Anti-Overwrite Lock)
Because PostgreSQL `CREATE OR REPLACE FUNCTION` replaces the entire function body, rewriting a function from memory or an older migration causes regressions across modules. Whenever authoring a migration that modifies an existing SQL function:
1. **Locate the latest migration**: Run `git grep -l "FUNCTION public.<name>" supabase/migrations/` and read the latest file defining that function.
2. **Surgical diff only**: Copy that exact latest body as your base and modify only the specific lines required by the approved plan. Never drop existing table writes, slot/link synchronizations, or rollback snapshots.
3. **Automated SQL Contract Gate (`npm run check:sql`)**: `scripts/check-sql-contracts.mjs` is chained into `npm test` and `npm run lint`. It validates all `INSERT`/`UPDATE` columns against the physical schema of 28 core tables across the OHMployee ecosystem and enforces invariant contracts on 19 critical cross-module RPCs. Never bypass or weaken a contract check without explicit user approval.

### Task Decomposition & Subagent Delegation Standard
For heavy, multi-surface, or high-risk tasks (cross-module impact, complex business logic refactors, or multi-table schema/RPC audits):
1. **Avoid context pollution**: Heavy file reads and deep logs clog token memory and increase the risk of missing ADR rules.
2. **Decompose and delegate**: Utilize subagents (e.g., `research` or specialized agents via `invoke_subagent`) to trace schema dependencies, search the codebase, or cross-verify parity in isolated contexts.
3. **Primary Orchestration**: The primary agent remains responsible for all workflow rules, the Approval Gate, local commits, and communication with the user.

### ADR Architecture Lock Reference (Hub-and-Spoke Modular System)
ADR mirrors (read these): `docs/architecture/_mirror/adr/00_core_invariants.md` plus the active module's file in `docs/architecture/_mirror/adr/<module>.md` — read-only mirrors. To maintain maximum token efficiency, NEVER load all ADR files; load only Core Invariants and the active module file.
Source of truth: mobile repo `docs/architecture/adr/` (Windows: `D:\Projects\OHMployee`; override with env `OHM_MOBILE_REPO`).
Freshness check + auto-sync every prompt: `npm run check:adr` / `npm run sync:adr` (rules in AGENTS.md § ADR Mirrors). Module → ADR file routing: `.ai/current_state.md`.
Do not edit ADRs (or mirrors) from this web repo. If a loop requires an ADR update, log it in handoff under "ADR updates needed (Ohm applies in mobile repo)". In every loop report, state "ADR basis: <file + sections>" and the mirrors' `source_commit`.

### Permanent Architectural Rule Locks
1. **Rule #1 (Inactive Roster Persistence):** Employees who are disengaged, separated, or pending deactivation (`Resigned`, `AWOL`, `Terminated`) must **always** remain visible in the Inactive Tab for historical and reporting continuity. They must never be filtered out or hidden into isolated views that remove them from historical logs. Tab 5 (Deactivation) operates as a transactional queue for offboarding approval; Tab 6 (Inactive) serves as the persistent historical roster.
2. **Rule #2 (Safe Audit Logging):** Audit log triggers (`fn_audit_log`) must always use safe actor ID resolution (`resolve_audit_actor_id`) with fallbacks to `NULL` on `foreign_key_violation` to permanently prevent operational mutation failures (e.g. during employment status updates, resignations, AWOL, terminations) due to missing user profiles or FK constraints.
3. **Rule #3 (Plantilla Table & Universal Cards Contract):** The Deactivation Tab roster strictly enforces column layout `Emploc# / Member / VCode / Store / Position / Assignment / Status` (with Actions column completely removed); the Inactive Tab roster strictly removes `Clearance Status` and dynamically resolves operational/separation remarks from `plantilla.remarks` with waterfall fallback to `audit_logs`; and the `Table / Cards` view toggle must remain fully supported and crash-free across all status tabs (Active, On-Leave, Vacancy, Floating, Deactivation, Inactive).
4. **Rule #4 (Floating Compliance, Layout & Store Slot Restriction):** Floating records must continuously track duration and days elapsed for DOLE compliance monitoring (Article 301 maximum 180-day temporary layoff limit) via reactive countdown badges across table and card views. The Floating tab table strictly excludes the `Details` action button and the `Status` column, maintaining `Assign Store` as the single primary action. Store assignments for floating personnel in `AssignStoreModal` are strictly restricted to locations with open or available slots (`hc_filled < hc_total`, e.g., `1/2`), with fully occupied stores (`1/1`, `2/2`) filtered out and hidden to prevent over-allocation.
5. **Rule #5 (Employee Detail Navigation & State Preservation Contract):** Clicking an employee record across all status tabs (Active, On-Leave, Floating, Deactivation, Inactive) in both table and card views navigates to the dedicated full-page Employee Profile view (`/plantilla/[id]`), replacing the cramped right-side `PlantillaDetailDrawer`. The full-page view organizes employee data into 4 dedicated category tabs (Employment & Allocation, Schedule & Store Coverage, Benefits & Statutory, Activity & System Info) and features an always-visible top summary card and capability-aware actions bar (`Update Employment Status`, `Transfer Employee`, `Reassign HRCO`, `Request Deactivation`, `Request Deletion`). The return navigation link (`← Back to Plantilla`) strictly preserves the originating context (status tab, view mode `table` vs `cards`, search filter, account scope, and pagination page) via URL parameters, guaranteeing zero disruption of operational context when returning to the plantilla roster.
6. **Rule #6 (Store-Level Schedule & HC Allocation Matrix):** Merchandiser and store personnel scheduling supports granular, store-level duty day and shift time assignments paired with fractional Headcount (HC) Share distribution (e.g. Store 1: `MON-TUE-WED`, `8:00 AM - 5:00 PM`, `0.50 HC`; Store 2: `THU-FRI-SAT`, `8:00 AM - 5:00 PM`, `0.50 HC`). In the Dedicated Employee Profile (`/plantilla/[id]`), the previous separate 'Work Schedule & Rate' and 'Stores & Coverage' tabs are permanently consolidated into a single comprehensive **`Schedule & Store Coverage`** tab. It features a top global terms bar (Daily Wage, Designated Rest Days supporting 1, 2, or more days off, Assigned HR Coordinator) and a Store Schedule & Headcount Allocation Matrix displaying store branch, VCode, duty days, shift window, HC share, and external visibility presence badges (`DAYS • HC Share`). In `UpdateScheduleModal`, Store Name, VCode, and HC Share are strictly read-only to prevent encoding errors; store additions and deletions are completely removed (store assignments are governed exclusively by official Plantilla / Movement allocations); rest days support multi-select (e.g., Saturday and Sunday); and duty days and shift hours are fully configurable per store.
7. **Rule #7 (Floating to Active Transition):** When assigning a Store to a Floating employee (selecting a Vacant store with available slots), the system must immediately change the employee's status to **Active** (not Inactive), auto-set assignment type to **Stationary** (`deployment_type: 'Stationary'`), and bind their `vcode` to the target store's vacancy code (`vcode: targetStore.code`), releasing the previous store's slot. Because deployment from floating to a single initial store is strictly Stationary, the assignment type selector in `AssignStoreModal` is removed and auto-persisted behind the scenes. The employee is now deployed to that store, which consumes the vacancy slot and makes them appear in the Active Tab. All previous floating or separation dates, timestamps, and remarks (`separation_status`, `inactive_at`, `inactive_by`, `date_of_separation`, `resignation_date`, `remarks`, `deactivation_reason`, `for_deactivation_at`, `for_deactivation_by`, `deactivated_at`, `deactivated_by`) are strictly cleared/nullified upon deployment.
8. **Rule #8 (Vacancy Pipeline Candidate-Level Headcount Contract):** In Vacancy Management (`/vacancy`), the **Pipeline** tab (both badge counter and data table rows) strictly operates on **candidate-level granularity (1 row = 1 applicant / per tao)**. Even when multiple candidates are active under the same store or requisition code (`vcode`), each applicant represents an individual headcount unit in the pipeline badge and renders as a distinct row with independent candidate contact details, stage progression, and action capabilities. Under no circumstances should the Pipeline count or table be collapsed to distinct store/requisition records.

### Branch Policy
Work on `main` only. Never create a branch unless the prompt explicitly says "create a branch".
Never merge, push, or delete a branch on your own initiative. If the session environment
created a branch (e.g. remote/cloud task isolation), report it in the handoff entry; Ohm
verifies, merges to `main`, and deletes it.

### Database Access & Modification Rule
- **Standing Staging Migration Auto-Push & Pre-Push Error Gate**: The Web repository (`ohmployee-web`) is the designated primary migration runner. Once Ohm approves an implementation plan that includes a database migration:
  1. **Pre-Push Error Check**: Before pushing to Staging (`qqiiznmqxfoamqytjica`), ensure the migration has zero errors (`npm run check:sql` + `npx supabase db push --dry-run --linked` inside `npm run db:push:staging`). If any error occurs, fix the migration first and re-validate until 0 errors before pushing to Staging.
  2. **Auto-Push & Live Diff**: Push to Staging (`qqiiznmqxfoamqytjica`) via `npm run db:push:staging` (`scripts/push-staging-migrations.mjs`), followed by live `pg_get_functiondef` verification.
  3. **End-of-Turn Prod vs. Staging Migration Counter**: Whenever a prompt includes or touches migrations, query the read-only migration lists for Production (`rwxelulyapjgaarlwkus`) and Staging (`qqiiznmqxfoamqytjica`) via Supabase MCP `list_migrations` (strictly read-only metadata check; never link `.env` or execute DDL/SQL on Prod) and include this exact block at the end of the turn report, listing the exact filenames of any pending migrations:
     ```text
     prod: <X> migrations
     staging: <Y> migrations

     <N> migrations are not on prod:
     - <filename_1>
     - <filename_2>
     ```
- **Production Lock**: NEVER connect `.env` to, execute DDL/SQL against, or push migrations to Production (`rwxelulyapjgaarlwkus`). All database access from a pure UI loop remains prohibited.

### Supabase Environments & Project References
- **Production:** `rwxelulyapjgaarlwkus`
- **Staging:** `qqiiznmqxfoamqytjica`
- Agent sessions and localhost must use staging (`qqiiznmqxfoamqytjica`).
- NEVER connect to or run commands against the production ref (`rwxelulyapjgaarlwkus`).
- **Auto-Switch to Staging Guard**: If the current environment or Supabase CLI is detected pointing to Production (`rwxelulyapjgaarlwkus` in `.env` or `supabase/.temp/project-ref`), ALWAYS immediately switch back to Staging (`qqiiznmqxfoamqytjica`) via copying `.env.staging` -> `.env` and running `npx supabase link --project-ref qqiiznmqxfoamqytjica` before executing any task or command.

### After Every Completed Prompt (mandatory, in this order)
1. `.ai/briefing.md` — prepend PROMPT ID + title to "Last Completed Tasks" (keep only 5)
2. `.ai/handoff.md` — prepend full handoff entry
3. `docs/state/<module>_state.md` — surgical update if behavior changed
4. **Rolling Archive Policy for `.ai/current_state.md`**:
   - Cap `## Recent Updates` strictly at the **5 most recent entries** (or max ~80 lines).
   - Whenever Tier 1 appends a 6th entry during post-task wrap-up, move the oldest entry to `.ai/archive/current_state_YYYY-MM.md`.
4. Local commit (see "Local Commit Rule" below)
5. Branch close-out — if a branch exists, Ohm verifies (`npm run lint` / `npm run build` /
   manual test), merges into `main`, then deletes the branch. AI only reports the branch.
6. Conclude Turn Sign-off — conclude every response with both an explicit **Next Steps** section and a helpful `> [!TIP]` callout covering immediate next operational actions, relevant verification steps, or deployment commands (plus the mandatory `prod` / `staging` migration counter block whenever the prompt includes or touches migrations).
- End-of-Turn Model & Token Burn Reporting Rule — At the end of EVERY prompt report, always include the model(s) used and token burn estimate:
  ```text
  Model & Token Burn:
  - <Model Name> - ~<Tokens> tokens
  ```

### Local Commit Rule (only when task/fix is verified complete)
- Commit **only when the bug fix or feature is confirmed complete and verified** (do NOT create WIP/half-baked commits on intermediate prompts).
- Commit LOCALLY on `main`. NEVER `git push`, merge, rebase, amend, reset, or delete anything.
- Stage ONLY the files changed for the completed task/fix, by explicit path. Never `git add .` or `git add -A`.
- Include the doc files updated in items 1-3 (briefing.md, handoff.md, state file) and any new
  migration file created. Committing a migration file does NOT apply it.
- Before committing, run `git status`. If a file touched already had unrelated uncommitted
  changes from before the task started, do NOT stage it. Report it and skip the commit.
- Commit only if verification passed: `npx tsc --noEmit` + `npm run lint` clean for any code change (docs-only
  prompts need no lint). If verification fails, do not commit; report the failure.
- Commit only if on `main`. If on any other branch, do not commit; report it.
- Message format: `<PROMPT ID>: <PROMPT TITLE>`.
- After committing, report the commit hash and the exact files included.

State files = current stable behavior only. handoff.md = active sprint continuity only.
Archive obsolete logs to `docs/archive/`.

1. **ohm#db-perf-index-and-rpc-tuning-2026-12 (Database Performance & Index Health Remediation)**: Audited Staging (`qqiiznmqxfoamqytjica`), authored and pushed [20262701000097_perf_index_and_rpc_tuning.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000097_perf_index_and_rpc_tuning.sql) and [20262701000098_optimize_search_global_index_antijoin.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000098_optimize_search_global_index_antijoin.sql) to Staging (`808` live vs `806` Prod; Web SSOT): added missing `gin_trgm_ops`, partial (`idx_plantilla_slots_active_not_archived`, `idx_vacancies_store_account_active`), and expression btree indexes; refactored `list_web_plantilla_employees` (`407.18 ms -> 45.57 ms` search, `66.68 ms -> 25.99 ms` unfiltered), `search_global_index` (`553.42 ms / 62,667 buffers -> 56.91 ms / 4,718 buffers`), and `get_vacancy_penalties` (`448.50 ms -> 111.68 ms`, split `workforce_assignments` & `vacancies` ORs + single-pass `slot_history`); pruned 3 unused indexes; ran `VACUUM ANALYZE` (`0` dead tuples on `hr_emploc`/`slot_history`/`plantilla_slots`); added anti-regression guards to [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified 100% MD5 row-set parity, `check:adr` FRESH, and `check:sql` OK (`83` contracts / `808` migrations).

2. **ohm#monthly-deps-phase1-2026-12 (Monthly Dependency & Security Check — Phase 1 Non-Breaking Updates)**: Audited `ohmployee-web` and `OHMployee` read-only (`exceljs@4.4.0` has 8 transitive advisories via `unzipper`/`glob`/`uuid` with 0 non-breaking `npm audit fix` options; `--force` rejected because it downgrades to `1.7.0`), then executed Phase 1 non-breaking updates via `pnpm update` in [package.json](file:///d:/Projects/ohmployee-web/package.json) / `pnpm-lock.yaml` (`next` & `eslint-config-next` `16.4.6 -> 16.5.1`, `@supabase/supabase-js` `2.106.1 -> 2.120.0`, `ai` `7.0.159 -> 7.1.5`, `@ai-sdk/*`, `@tanstack/*`, `tailwindcss` `4.2.4 -> 4.3.5`, `lucide-react` `1.16.0 -> 1.90.0`) and `flutter pub upgrade` in Mobile `pubspec.lock` (81 packages updated, `supabase_flutter` `2.12.4 -> 2.18.5`). Verified Web `check:adr` FRESH, `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, 26 pre-existing warnings), `npm test` (277/278; 1 pre-existing `rbac_sanity.test.mjs` missing `canReopenVacancySlot`), and `npm run build` (0 errors, 41 static pages).

3. **ohm#fix-edit-applicant-modal-nested-fixed (Edit Applicant Modal Footer Clipped by Nested Fixed Containment)**: Root-caused the Edit Applicant Details modal losing its `Cancel` / `Review & Save` footer when opened from [VacancyDetailDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyDetailDrawer.tsx) (the only entry point; `VacancyTable.onEditApplicant` is declared but unused): `@keyframes modalIn` ended at `transform: scale(1) translateY(0)` with `forwards`, leaving a non-`none` transform on the parent drawer `Modal` card that became the containing block for the nested `position: fixed` edit modal, trapping and clipping it inside the drawer. Changed the keyframe end to `transform: none` in [globals.css](file:///d:/Projects/ohmployee-web/src/app/globals.css#L801-L810), so nested modals render full-viewport fixed app-wide. Verified `check:adr` FRESH, `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, 26 pre-existing warnings), and deployed to Web Staging.

4. **ohm#web-vacancy-skeleton-loading-standard (Vacancy Skeleton Loaders — Shared TablePageSkeleton + Structured Detail Drawer)**: Standardized Vacancy loading states on shared skeletons: [PageSkeleton.tsx](file:///d:/Projects/ohmployee-web/src/components/shared/PageSkeleton.tsx) gained an optional `showToolbar` prop (default `true`, backward-compatible for Plantilla) and [VacancyTable.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyTable.tsx) now early-returns `TablePageSkeleton` (`showToolbar={false}`, rows = capped page size) instead of the old spinner row; [VacancyDetailDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyDetailDrawer.tsx) `LoadingSkeleton` rebuilt to mirror the 4-column KPI strip, 4-tab segmented bar, and content card. Verified `check:adr` FRESH, `npx tsc --noEmit` (0 errors), `npx eslint` on all 3 files (0 errors, 0 warnings). UI-only; zero DB/RPC/migration changes.

5. **ohm#db-cron-temp-overrides-and-roving-esa-repair (Slice 7 — D9 4f `pg_cron` Expiry, D8 Roving ESA & D10 V1 Vacancy Reconciliation)**: Authored and pushed [20262701000091_schedule_expire_temp_overrides_and_reconcile_roving_esa.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000091_schedule_expire_temp_overrides_and_reconcile_roving_esa.sql) to Staging (`qqiiznmqxfoamqytjica`; Web SSOT, 801 live vs 799 Prod): scheduled `pg_cron` job `expire-temp-overrides` (`*/15 * * * *` -> `public.expire_temp_overrides()`) per ADR-Core Rule 7 (#9) and deactivated expired override (`4f: 1 -> 0`), restored active Anchor-First ESA rows for active roving employees in active CGs (`D8: 1 -> 0`), and archived orphaned non-pool storeless vacancies (`D10 V1: 1 -> 0`, preserving Moses HQ pool vacancies). Verified `check:adr` FRESH, `check:sql` OK (`81` contracts / `801` migrations), `cron_expire_temp_overrides_active = 1`, `4f = 0`, `D8 = 0`, `V1 = 0`, `fn_adr001_smoke()` A1/A3/A4/A5/A6 passing.
> Older entries trimmed 2026-12-12 (`ohm#db-perf-index-and-rpc-tuning-2026-12`) to keep this list to 5 — dropped `ohm#web-modal-w4-backdrop-dirty-guards` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-12 (`ohm#monthly-deps-phase1-2026-12`) to keep this list to 5 — dropped `ohm#web-tokenize-w2-hex-colors` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-11 (`ohm#fix-edit-applicant-modal-nested-fixed`) to keep this list to 5 — dropped `ohm#db-integrity-esa-rollback-archive-hardening` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-11 (`ohm#web-vacancy-skeleton-loading-standard`) to keep this list to 5 — dropped `ohm#web-contrast-w1-w3-brand-button-token` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#db-cron-temp-overrides-and-roving-esa-repair`) to keep this list to 5 — dropped `ohm#fix-plantilla-import-coverage-groups-updated-at` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#web-modal-w4-backdrop-dirty-guards`) to keep this list to 5 — dropped `ohm#employee-suffix-and-dob-identity-disambiguation` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#web-tokenize-w2-hex-colors`) to keep this list to 5 — dropped `ohm#hr-emploc-deploy-hr-status-sync` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#db-integrity-esa-rollback-archive-hardening`) to keep this list to 5 — dropped `ohm#db-perf-crosscheck-rls-trgm-remediation` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#web-contrast-w1-w3-brand-button-token`) to keep this list to 5 — dropped `ohm#security-audit-wave7-remediation` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-11 (`ohm#fix-plantilla-import-coverage-groups-updated-at`) to keep this list to 5 — dropped `ohm#visual-bug-fix-missing-tokens-and-z-index` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-09 (`ohm#db-perf-crosscheck-rls-trgm-remediation`) to keep this list to 5 — dropped `ohm#plantilla-vacancy-pipeline-reconciliation` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-09 (`ohm#security-audit-wave7-remediation`) to keep this list to 5 — dropped `ohm#qa-phantom-slot-cleanup` — see git history for that and earlier entries in full.

> Older entries trimmed 2026-12-05 (`ohm#fix-new-store-approval-reviewer-name-and-request-hc`) to keep this list to 5 — dropped `ohm#security-audit-wave2` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#plantilla-vacancy-pipeline-reconciliation`) to keep this list to 5 -- dropped `ohm#security-audit-wave1` -- see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#qa-phantom-slot-cleanup`) to keep this list to 5 — dropped `ohm#web-dashboard-hero-light-theme-tokens` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#security-audit-wave5`) to keep this list to 5 — dropped `ohm#web-dashboard-activity-header-polish` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#security-audit-wave3`) to keep this list to 5 — dropped `ohm#web-backoffice-hr-viewer-dashboard-refactor` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#security-audit-wave2`) to keep this list to 5 — dropped `ohm#web-ops-recruitment-dashboard-refactor` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#security-audit-wave1`) to keep this list to 5 — dropped `ohm#web-data-team-dashboard-refactor` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#web-dashboard-hero-light-theme-tokens`) to keep this list to 5 — dropped `ohm#position-requests-12th-queue` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-03 (`ohm#web-dashboard-activity-header-polish`) to keep this list to 5 — dropped `ohm#notifications-clickable-card` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#web-backoffice-hr-viewer-dashboard-refactor`) to keep this list to 5 — dropped `ohm#fix-hc-proposed-position-master-data` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#web-ops-recruitment-dashboard-refactor`) to keep this list to 5 — dropped `ohm#vacancy-penalty-rates-mother-account` — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#web-data-team-dashboard-refactor`) to keep this list to 5 — dropped `ohm#anchor-first-roving-hc-remainder` and `ohm#fix-actiserve-store-view-required-zero-and-orphans` — see git history for those and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#notifications-clickable-card`) to keep this list to 5 — dropped `ohm#expire-acting-sessions` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#fix-hc-proposed-position-master-data`) to keep this list to 5 — dropped `ohm#fix-plantilla-active-tab-badge-count` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#vacancy-penalty-rates-mother-account`) to keep this list to 5 — dropped `ohm#security-audit-phase4` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#anchor-first-roving-hc-remainder`) to keep this list to 5 — dropped `ohm#cross-repo-security-migration-parity` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-12-02 (`ohm#fix-actiserve-store-view-required-zero-and-orphans`) to keep this list to 5 — dropped `ohm#fix-hc-request-existing-store-quota-and-slot-sync` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-28 (`ohm#security-audit-phase4`) to keep this list to 5 — dropped `ohm#fix-back-to-login-signout-loop` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-28 (`ohm#cross-repo-security-migration-parity`) to keep this list to 5 — dropped `ohm#fix-approve-new-store-log-audit-event-signature` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-27 (`ohm#fix-hc-request-existing-store-quota-and-slot-sync`) to keep this list to 5 — dropped `ohm#fix-new-store-approval-slot-collision-and-kpi-parity` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-27 (`ohm#plantilla-transfer-slot-gate-and-atomic-swap`) to keep this list to 5 — dropped `ohm#normalize-demographics-and-stores` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-27 (`ohm#normalize-demographics-and-stores`) to keep this list to 5 — dropped `ohm#fix-coverage-group-onboarding-applicant-vcode-conflict` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-26 (`ohm#normalize-positions-proper-case-and-deduplicate-accounts`) to keep this list to 5 — dropped `ohm#allow-ops-revise-headcount-quota-and-fix-submit-button` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-26 (`ohm#codify-diagnostic-read-only-gate`) to keep this list to 5 — dropped `ohm#dedup-global-search-stages-and-direct-plantilla-navigation` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-26 (`ohm#fix-anon-permission-denied-log-burst-and-approvals-polling`) to keep this list to 5 — dropped `ohm#security-audit-hardening-rls-rpcs-and-slot-authority` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#dedup-global-search-stages-and-direct-plantilla-navigation`) to keep this list to 5 — dropped `ohm#partial-roving-coverage-store-onboarding-and-agawa-backfill` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#security-audit-hardening-rls-rpcs-and-slot-authority`) to keep this list to 5 — dropped `ohm#plantilla-pipeline-applicants-roving-cg-and-leave-hc-alignment` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#cap-activity-history-to-10-with-expand`) to keep this list to 5 — dropped `ohm#fix-temp-override-delegated-access-visual` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#convert-remaining-drawers-to-modals`) to keep this list to 5 — dropped `ohm#fix-account-scoped-user-permissions-and-temp-overrides` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#add-pagination-to-notifications`) to keep this list to 5 — dropped `ohm#fix-vacancy-global-search-deep-link-auto-open` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#partial-roving-coverage-store-onboarding-and-agawa-backfill`) to keep this list to 5 — dropped `ohm#fix-global-search-ambiguous-primary-label` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#fix-account-scoped-user-permissions-and-temp-overrides`) to keep this list to 5 — dropped `ohm#codify-dual-existence-prohibition-in-adr` and earlier entries — see git history for that and earlier entries in full.
> Older entries trimmed 2026-11-25 (`ohm#fix-vacancy-global-search-deep-link-auto-open`) to keep this list to 5 — dropped `ohm#fix-vacancy-open-onboard-dual-existence-and-hr-processing-sync` and earlier entries — see git history for that and earlier entries in full.
