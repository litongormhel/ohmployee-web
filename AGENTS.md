## User Role Groupings (Standard Glossary)
- **Ops**: Operations roles comprising `OM` (Operations Manager), `TL` (Team Leader), `ATL` (Area Team Leader), and `HRCO` (HR Coordinator).
- **Data Team**: Administrative data management roles comprising `SA` (Super Admin), `HA` (Head Admin), and `Encoder` (Data Encoder).

## Core Workflow Rules (apply to EVERY prompt, even if the prompt body does not mention them)
- Read `.ai/briefing.md` first. Follow its "Mandatory Workflow Rules" section on EVERY prompt.
- Auto Context Loading (EVERY prompt, no Context block needed):
  1. `.ai/briefing.md`
  2. `.ai/current_state.md` â†’ "Routing Index" section only
  3. Infer the module(s) from the prompt (route, component, RPC, or module name). Load each
     module's web state file(s) and its specific modular ADR file from the Routing Index table.
  4. ADR mirror â†’ `docs/architecture/_mirror/adr/00_core_invariants.md` + `docs/architecture/_mirror/adr/<module_file>.md` (Token-Optimized Hub-and-Spoke Loading: NEVER load unrelated module ADR files).
  If the module is ambiguous, ask before loading. Start every report with
  "Context loaded: <files + ADR sections>". Fail loudly: if any file is missing, STOP and report
  the missing path. Never proceed silently. All paths are relative to THIS web repo.
  A Context block in the prompt is optional: it overrides or extends this default.
- **Bounded File Inspection**:
  - Ban full-file reads on files exceeding 200 lines (e.g., `types.ts`, large route handlers, or multi-step screens).
  - Require `rg` / `Select-String` first to locate exact symbols/lines, followed by bounded line slices (`StartLine` to `EndLine`, max 150 lines per read).
- ADR Mirrors: Hub-and-Spoke modular ADRs are read from `docs/architecture/_mirror/adr/`
  (read-only copies; source of truth is mobile repo `docs/architecture/adr/`). At the start of EVERY prompt run
  `npm run check:adr` and act on `ADR_MIRROR_STATUS`:
  `FRESH` â†’ proceed. `STALE` / `MIRROR_MISSING` / `MIRROR_EDITED` â†’ run `npm run sync:adr`
  (exempt from the Approval Gate: copy only, no code/logic), then include the mirror file(s) in the
  prompt's local commit and report "ADR mirror synced: <old> â†’ <new>". `NOT_VERIFIED` â†’ use the
  mirrors and write "ADR freshness: NOT VERIFIED" in the report. Never edit mirrors by hand.
- The post-prompt documentation update is mandatory on EVERY prompt, even if the prompt body
  does not mention it. Checklist: `.ai/briefing.md` Â§ After Every Completed Prompt.
- Autonomous Single-Turn Execution Rule (Default Mode):
  - **Single-Turn by Default**: The agent automatically executes and verifies tasks end-to-end in a **single turn** (Plan -> Implement -> Verify -> Test/Lint -> Commit -> Staging Auto-Push) without requiring the user to type "Direct" or "Proceed".
  - **When to STOP and WAIT (Approval / Clarification Gate)**: The agent pauses and waits for user input ONLY if:
    (1) The user explicitly says "Plan only", "Plan muna", or asks for review/options first, OR uses diagnostic inspection keywords ("Check", "Investigate", "Audit", "Inspect", "Suriin", "Alamin"), OR sends an **image-only prompt** without explicit execution instructions (treat image-only prompts as **Read-Only Audit / Diagnostic** by default; if intent is unclear, ask what the user wants to do),
    (2) There is genuine ambiguity or uncertainty in business requirements (present 1â€“3 concrete recommendations and ask),
    (3) The task involves **database migrations (`supabase/migrations/`), SQL RPC/view/trigger changes, or Tier 2/Tier 3 changes** (always present blueprint + Regression Risk Assessment and wait for approval),
    (4) The change directly conflicts with an ADR architecture lock or contract invariant (triggers the ADR-First Hard Lockout: requires ADR revision in mobile repo + sync before implementation), OR
    (5) Irreversible destructive actions are involved (e.g. dropping production tables or deleting production assets).
- Diagnostic & Inspection Gate (Check / Investigate / Audit = Read-Only Mode):
  Whenever the user prompt uses diagnostic or investigative phrasing (e.g. **"Check"**, **"Investigate"**, **"Audit"**, **"Inspect"**, **"Suriin"**, **"Alamin"**):
  1. **Strict Read-Only Execution**: The agent is strictly forbidden from writing or modifying code, creating or applying migrations, editing files, or making commits. The turn MUST remain read-only.
  2. **Forensic Root Cause Analysis**: Focus the entire turn on code tracing, schema verification, log analysis, and evidence gathering.
  3. **Present Root Cause & Recommended Plan**: Clearly explain the root cause and provide 1â€“3 concrete, actionable recommendations with trade-offs.
  4. **Approval Gate Required**: STOP and wait for the user to review the findings and explicitly approve the recommended plan before modifying any code.
- Non-Breaking View & RPC Parity Rule (Mobile Protection Lock):
  The Supabase database serves BOTH Web and Mobile (`OHMployee`).
  1. **Views (Append-Only)**: In `CREATE OR REPLACE VIEW`, any new column MUST be appended to the very end of the column list. Never reorder, rename, or drop existing columns in views.
  2. **RPC Functions (Default-Safe)**: Any new parameter added to existing RPC functions MUST specify `DEFAULT NULL` (or provide a backward-compatible wrapper overload) so Mobile app calls without the new parameter never fail.
- **Cross-Repo Contract & Enum Parity (`ohmployee-web` <-> `OHMployee`)**:
  - Ban hardcoded divergent status strings, role keys, or separation/vacancy state labels between Next.js and Flutter; enforce shared DB enums or documented ADR constants.
  - Require a mandatory `[Flutter Sync Required]` or `[Web Sync Required]` action item in `## Next Steps` whenever any Supabase table column, RPC signature, status enum, or RLS policy is modified.
- **Pre-Commit Static Verification Gate**:
  - For `ohmployee-web`: Require `npx tsc --noEmit` alongside `npm run lint` on modified `.ts`/`.tsx` files before running `scripts/ai-finish.ps1` or committing.
  - For `OHMployee` (Flutter): Require `flutter analyze` on touched `.dart` paths before running `scripts/ai-finish.ps1` or committing.
- No Silent Catch & PostgREST Column Guard (`src/lib/queries/*.ts`):
  - Never use empty or unlogged `catch {}` blocks around Supabase queries.
  - Always log PostgREST errors via `console.error('[PostgREST Schema Error]', error)` with the query context.
  - Before querying joined columns in `.select()`, cross-check the physical table columns in `scripts/check-sql-contracts.mjs` to ensure the column physically exists on that table (e.g. `stores` has `area_city, area_province`, NOT `area_name`).
- Auto-Numbered Migration Generation Rule:
  - Never guess or manually concoct migration timestamps. Always generate new migrations using `npm run db:new <migration_name>` (`scripts/new-migration.mjs`), which automatically increments the highest numeric version prefix across Web and Mobile, guaranteeing zero duplicate version prefix collisions.
- Uncertainty & Clarification Gate: If requirements, user intent, edge cases, or scope boundaries
  are unclear or ambiguous, NEVER make assumptions or proceed blindly. Always STOP, ask clarifying
  questions, and explicitly provide 1â€“3 concrete recommendations with rationale.
- ADR-First Hard Lockout (Anti-Regression & Anti-Bypass Gate):
  The agent is STRUCTURALLY FORBIDDEN from violating or overwriting any architectural lock codified across
  ADR-001 (Plantilla Baseline & Slot Authority), ADR-002 (Store Identity & Vacancy Capacity Matrix),
  ADR-003 (Unified Roving Requisitions & Atomic Store Provisioning), or the Modular ADR Hub (`00_core_invariants.md`
  through `06_dashboard_cencom.md`). This lock binds EVERY prompt, even if the user explicitly says
  "Proceed", "Force", "Ignore ADR", or approves the violation in chat.
  If a prompt or requested change conflicts with an active ADR lock or database contract:
  1. STOP IMMEDIATELY. Do NOT write, modify, or commit any code, migrations, or DDL.
  2. Identify and cite the exact conflicting ADR file and section.
  3. Clearly articulate the regression risk (e.g. mobile crash, broken audit trail, capacity leak, dual-existence bug).
  4. Draft the formal ADR Amendment Proposal (exact markdown diff for the source ADR file in the mobile repository `docs/architecture/adr/<module>.md`).
  5. The change is HARD LOCKED until the user reviews and commits the ADR amendment to `main` in the mobile repository (`D:\Projects\OHMployee`) and syncs it to the web mirror via `npm run sync:adr` (`ADR_MIRROR_STATUS: FRESH`). Only once the new rule is codified in the source of truth does it become the legal architecture and unlock code execution.
- Workflow & Visibility Regression Guard: If any proposed change risks breaking an existing workflow,
  regressing visibility (e.g., role-scoped action buttons, tab rosters, historical separation logs),
  or corrupting state transitions, STOP immediately. Detail what breaks, ask the user, and present
  a safe recommendation that avoids regression.
- SQL Function Surgical-Diff & Contract Gate (Anti-Overwrite Lock): NEVER rewrite a SQL function
  (`CREATE OR REPLACE FUNCTION`) from memory or from an older migration template. Before authoring
  any migration that modifies an existing RPC or trigger function:
  1. Locate the latest migration defining that function (`git grep -l "FUNCTION public.<name>" supabase/migrations/`).
  2. Copy that exact latest function body as the base and apply ONLY the minimal surgical diff required.
  3. Run `npm run check:sql` (also chained into `npm test` and `npm run lint` via `scripts/check-sql-contracts.mjs`)
     to verify that all `INSERT`/`UPDATE` table columns exist in the physical schema and that no
     cross-module RPC invariants (e.g., `plantilla_slots`, `plantilla_store_links`, rollback snapshots,
     `row_capabilities`, `user_scopes`) were dropped.
- Automatic `BUG` Anti-Regression Guardrail: Whenever a user prompt reports a `BUG` (or after fixing
  any SQL, RPC, constraint, or UI regression), automatically add a matching anti-regression check to
  `scripts/check-sql-contracts.mjs` (for SQL/RPC bugs) or `.ai/` rules before finishing the turn.
- Task Decomposition & Subagent Delegation Gate: When a prompt or task is heavy, multi-surface, or
  architecturally complex (e.g., spans multiple modules, involves large refactoring, requires deep
  codebase or RPC tracing, or carries high regression risk), the agent MUST decompose the problem.
  It should spawn specialized subagents (e.g., Codebase Researcher, Schema/RPC Auditor, or Verification
  Specialist via `invoke_subagent`) to perform isolated investigations or checks without polluting the
  primary context window. The primary agent remains the orchestrator: it synthesizes subagent findings,
  enforces the Approval Gate and ADR contracts, and delivers the unified report and recommendations to the user.
- Work on `main` only. Never create a branch unless the prompt says "create a branch". Never
  merge, push, or delete a branch on your own. If the environment created a branch, report it
  in the handoff entry; Ohm verifies (`npm run lint` / `npm run build` / manual test), merges
  to `main`, and deletes it.
- After items 1-3 of the checklist, make a LOCAL commit of only the files this prompt changed
  (explicit paths, never `git add .`). NEVER push. Rules: `.ai/briefing.md` Â§ Local Commit Rule.
- Environment Safety Guard: If the workspace or Supabase CLI is detected pointing to Production (`rwxelulyapjgaarlwkus` in `.env` or `supabase/.temp/project-ref`), immediately switch back to Staging (`qqiiznmqxfoamqytjica` via `.env.staging` / `npx supabase link --project-ref qqiiznmqxfoamqytjica`) before executing tasks.
- Staging Migration Pre-Push Validation & Prod Delta Reporting Rule:
  1. **Pre-Push Error Gate**: Before pushing any migration to Staging (`qqiiznmqxfoamqytjica`), always validate that the migration has zero errors (`npm run check:sql` and `npx supabase db push --dry-run --linked` via `npm run db:push:staging`). If any error occurs (syntax, constraint, prefix collision, or contract error), fix the migration first and re-validate until it passes with 0 errors before pushing to Staging.
  2. **End-of-Turn Prod vs. Staging Migration Counter**: Whenever a prompt includes or touches database migrations, query the read-only migration lists for Production (`rwxelulyapjgaarlwkus`) and Staging (`qqiiznmqxfoamqytjica`) via the Supabase MCP `list_migrations` tool (strictly read-only metadata check; never link `.env` or execute DDL/SQL against Prod) and include the following summary block at the end of the turn report, listing the exact filenames of any pending migrations:
     ```text
     prod: <X> migrations
     staging: <Y> migrations

     <N> migrations are not on prod:
     - <filename_1>
     - <filename_2>
     ```
- Prod Migration Push Suggestion Rule (Single-Repo Format):
  Whenever there are migrations to be pushed or applied to Production (`rwxelulyapjgaarlwkus`):
  - In Web (`ohmployee-web`): Show ONLY the Web `supabase db push` prod command. Never show the Mobile command.
  - In Mobile (`OHMployee`): Show ONLY the Mobile `supabase db push` prod command. Never show the Web command.
  - NEVER show both commands together in the same response so the user can easily copy and paste with zero edits.
    - Web prod push command:
      ```powershell
      npx supabase link --project-ref rwxelulyapjgaarlwkus; npx supabase db push --include-all --yes; npx supabase link --project-ref qqiiznmqxfoamqytjica
      ```
- Conclude every turn report with both: (1) an explicit **Next Steps** section covering immediate actions/guidance, and (2) a helpful `> [!TIP]` callout covering operational tips, verification commands, or deployment commands.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


## CLI Token Optimization (RTK)
- Use `rtk` prefix for verbose read-only/check commands: `rtk git status`, `rtk git diff`, `rtk git log`, `rtk flutter analyze`, `rtk flutter test`, `rtk npm run build`, `rtk npm run lint`.
- **NEVER** wrap `pwsh scripts/ai-finish.ps1`, `supabase db push`, `npx supabase ...`, or `npm run check:sql` with `rtk` — preserve verbatim output and exit codes.

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
