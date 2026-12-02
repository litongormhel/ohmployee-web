# OHMployee — Shared Cross-Repo Governance Rules
> Source of truth: `D:\Projects\ohmployee-web\.ai\shared_rules.md`
> Sync to Mobile (`OHMployee`): `node scripts/sync-briefing.mjs`

## User Role Groupings (Standard Glossary)
- **Ops**: Operations roles comprising `OM` (Operations Manager), `TL` (Team Leader), `ATL` (Area Team Leader), and `HRCO` (HR Coordinator).
- **Data Team**: Administrative data management roles comprising `SA` (Super Admin), `HA` (Head Admin), and `Encoder` (Data Encoder).

## Shared Cross-Repo Rules
- **Pre-Execution Model Tier Gate:** Tier 3 (`gemini-4-neon`, `high`) for migrations/SQL/RLS/architecture; Tier 2 (`gemini-4-hydrogen`, `medium`) for CRUD/forms/bug fixes; Tier 1 (`opencode/deepseek-v4.1-flash-free`, fallback: `opencode/nemotron-3.5-super-vl-free`) for UI/copy/single-file minor edits.
- **Diagnostic & Inspection Gate (Read-Only Mode):** Prompts with "Check", "Investigate", "Audit", "Inspect", "Suriin", "Alamin" are strictly read-only.
- **SQL Function Surgical-Diff & Contract Gate:** Never rewrite SQL functions from memory; diff from the latest migration and run `npm run check:sql`.
- **Cross-Repo Migration & ADR Parity (Web ↔ Mobile):** Any migration or ADR update in either repo MUST be mirrored to the sibling repo (`supabase/migrations/` and `docs/architecture/adr/`).
- **Non-Breaking View & RPC Parity Rule:** Views are append-only (`CREATE OR REPLACE VIEW`); new RPC parameters MUST have `DEFAULT NULL`.
- **Environment Safety Guard:** Never connect to or push against Production (`rwxelulyapjgaarlwkus`); always use Staging (`qqiiznmqxfoamqytjica`).
- **Prod Migration Push Suggestion Rule (Single-Repo Format):** Show ONLY the active repo's prod push command.
- **Conclude Turn Sign-off:** Conclude every response with **Next Steps**, **Migration Status (Staging vs Prod)**, and a `> [!TIP]` callout.
- **Uncertainty & Clarification Gate:** When requirements or scope are ambiguous, STOP, ask clarifying questions, and provide 1–3 concrete recommendations with rationale.
- **ADR-First Hard Lockout:** Never bypass or overwrite ADR-001/ADR-002/ADR-003 invariants; if a request conflicts with an ADR, STOP, cite the conflicting rule, and propose a safe alternative.
- **Workflow & Visibility Regression Guard:** Never ship changes that break existing role-scoped visibility, tab rosters, or state transitions; STOP and flag the regression risk first.
- **Zero-Code-Dump & File-Link Standard:** Never paste full file contents in chat after edits; report only modified paths, a 1–2 sentence summary, verification status, and clickable `file:///` links.
