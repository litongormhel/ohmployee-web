# Current State

## Routing Index (load this section only)

AI context router. Load ONLY the files for the active module. Do not load unrelated modules.
All paths are relative to THIS web repo. If a required file is missing, STOP and report it — never proceed silently.

### Architecture Locks (Hub-and-Spoke Modular ADRs)
- **Token-Optimized Loading Rule:** To minimize token consumption, do **NOT** read the entire architecture repository. Load ONLY:
  1. `docs/architecture/_mirror/adr/00_core_invariants.md` (mandatory cross-module invariants, ~70 lines)
  2. The single module-specific ADR file from the table below (~100–250 lines).
- Master Index / Catalog: `docs/architecture/_mirror/adr/README.md`
- Source of truth: mobile repo `docs/architecture/adr/` (do NOT edit from web).
- Freshness: run `npm run check:adr` at the start of every prompt (`ADR_MIRROR_STATUS: FRESH`).

### Module Routing
| Module | Web state file(s) | Modular ADR File to Load |
|---|---|---|
| Vacancy | `docs/state/vacancy_web_state.md` | `docs/architecture/_mirror/adr/02_vacancy.md` |
| Plantilla | `docs/state/plantilla_web_state.md` | `docs/architecture/_mirror/adr/01_plantilla.md` |
| HR Emploc | `docs/state/hr_emploc_web_state.md`, `docs/state/web_mutation_workflow_state.md` | `docs/architecture/_mirror/adr/03_hr_emploc.md` |
| Approvals | `docs/state/approvals_web_state.md` | `docs/architecture/_mirror/adr/04_approvals_requisitions.md` |
| More | `docs/state/more_state.md` | `docs/architecture/_mirror/adr/05_more_module.md` |
| Dashboard / CENCOM | `docs/state/dashboard_state.md`, `docs/state/cencom_state.md` | `docs/architecture/_mirror/adr/06_dashboard_cencom.md` |
| Auth / RBAC | `docs/state/web_auth_rbac_state.md` | `docs/architecture/_mirror/adr/00_core_invariants.md` (Rule 7) |
| Notifications | `docs/state/notifications_state.md` | `docs/architecture/_mirror/adr/00_core_invariants.md` |
| UI System / Tokens | `docs/state/web_ui_system_state.md`, `docs/state/web_design_tokens.md` | `docs/architecture/_mirror/adr/00_core_invariants.md` |
| OHMni Copilot | `docs/state/ohmni_copilot_state.md` | `docs/architecture/_mirror/adr/00_core_invariants.md` |
| Foundation / Target | `docs/state/web_foundation_state.md`, `docs/state/web_target_state.md` | `docs/architecture/_mirror/adr/00_core_invariants.md` |

- Use the web state files above, NOT same-named files in the mobile repo (mobile copies are older and diverged).
- Mobile-only state (e.g. Flutter `docs/state/vacancy_state.md`) is out of scope for web work unless the prompt says otherwise.

### Standard Context Block (optional — agents auto-load this per AGENTS.md § Auto Context Loading)
Include only to override or extend the default:
```
1. .ai/briefing.md
2. .ai/current_state.md (Routing Index section only)
3. docs/state/<module web state file from table>
4. docs/architecture/_mirror/adr/00_core_invariants.md
5. docs/architecture/_mirror/adr/<module ADR file from table>
```

---
_Everything below is historical log (not routing). Do not load unless needed._


OHMployee Web is a Next.js App Router project with a lightweight admin command shell, authentication page, and scaffold-only module routes.

## Recent Updates
- **ohm#employee-suffix-and-dob-identity-disambiguation**: Amended ADR-002 Invariant 16 & ADR-HREmploc Rule d (`91a169d2`, synced `FRESH`). Authored and pushed [20262701000086_add_employee_suffix_and_dob_identity_disambiguation.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000086_add_employee_suffix_and_dob_identity_disambiguation.sql) + [20262701000087_harden_onboarding_and_registry_suffix_dob_parity.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000087_harden_onboarding_and_registry_suffix_dob_parity.sql) to Staging (`qqiiznmqxfoamqytjica`; mirrored to `OHMployee`): added optional `suffix` across core tables & append-only `v_plantilla_safe`; implemented Suffix + DOB disambiguation in Plantilla Import (distinct suffix allowed, same name+suffix with distinct DOB allowed w/ `same_name_distinct_dob` flag, same or missing DOB hard-blocked per Choice 2A); preserved suffix in `fn_normalize_person_name`/`fn_match_person_name` (`DIFFERENT_SUFFIX`), restored `employee_number_registry` Rules a–d w/ DOB disambiguation in `_assign_and_deploy_emploc_core`, and hardened Option A onboarding fast-track against name-only namesake merges. Updated Web template/parser/UI/AddApplicantModal + SQL contracts (80 contracts OK) + 81/81 import tests. PROD push pending (2 migrations).
- **ohm#hr-emploc-deploy-hr-status-sync**: PROD deployed HR Emploc rows stuck in Review tab fixed. Authored/pushed [20262701000085_fix_emploc_deploy_hr_status_sync.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000085_fix_emploc_deploy_hr_status_sync.sql) to Staging `qqiiznmqxfoamqytjica` (mirrored to `OHMployee`): restores `hr_status='Transferred'` atomically with `status='Moved to Plantilla'` in `_assign_and_deploy_emploc_core`; Review queue + `review_count` exclude `Moved to Plantilla`; guarded backfill of 3 PROD rows. Added 3 anti-regression contracts to [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified check:adr FRESH, check:sql OK, tsc 0 errors, lint 0 errors, staging residual=0. PROD push pending.
- **ohm#db-perf-crosscheck-rls-trgm-remediation**: Authored and pushed [20262701000073_fix_crosscheck_rpcs_rls_initplan_and_perf_indexes.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000073_fix_crosscheck_rpcs_rls_initplan_and_perf_indexes.sql) to Staging (`qqiiznmqxfoamqytjica`, 783 migrations live; Production untouched). Fixed `42703` (`a.name`/`acc.name` -> `account_name`) + scalar InitPlans in `rpc_mika_cross_check` (`11.62 ms`) and `rpc_payroll_cross_check` (`9.73 ms`); wrapped `plantilla_super_admin_select` and `workforce_assignments` (`wa_read_scoped`, `wa_write_data_team`) RLS policies in `(SELECT ...)` InitPlans (`employee_name ILIKE` `1,844 ms -> 103.56 ms`, `last_name ILIKE` `1,322 ms -> 10.30 ms`); replaced unused 5.2 MB `idx_plantilla_employee_name_trgm` with 600 kB `idx_plantilla_employee_name_raw_trgm` (`3.55 ms` `Bitmap Index Scan`); added `idx_cgs_store_not_archived` + 3 partial `workforce_assignments` indexes; pre-computed caller flags in `list_web_plantilla_employees` (`119.74 ms`); materialized `day_coverage` in `get_vacancy_penalties` (`-1,893` buffers, `94.00 ms` warm); ran `VACUUM ANALYZE` on 6 hot tables (`0.00%` dead tuples); added `account_name` anti-regression guards to [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs).
- **ohm#security-audit-wave7-remediation**: Executed 3-wave security audit remediation across Web, Mobile, Edge Function, and Supabase SQL SSOT. Deleted stray Mobile migration (`OHMployee`) and updated [weekly-security-audit.ps1](file:///D:/Projects/ohmployee-web/scripts/weekly-security-audit.ps1) to enforce Web SSOT; hardened [src/app/api/ohmni/route.ts](file:///D:/Projects/ohmployee-web/src/app/api/ohmni/route.ts) and [OhmniDrawer.tsx](file:///D:/Projects/ohmployee-web/src/components/ohmni/OhmniDrawer.tsx) (atomic `check_and_consume_ohmni_daily_quota`, fail-closed quota/RBAC, sanitized tool errors, HTTPS/loopback LLM URL + 15s timeout, stripped `contactNo` PII, inert external Markdown links); authored and pushed [20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql) to Staging (`qqiiznmqxfoamqytjica`, 782 migrations live vs 781 Prod) locking `SECURITY DEFINER` RPCs, `move_to_plantilla` ADR-001 slot compliance, `trg_enforce_user_hierarchy`, and `temporary_overrides` RLS; extended [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs) (`76` contracts); removed Web direct-table/audit fallback writes in [plantilla.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/plantilla.ts) and [requests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/requests.ts); hardened [proxy.ts](file:///D:/Projects/ohmployee-web/src/proxy.ts), [next.config.ts](file:///D:/Projects/ohmployee-web/next.config.ts), and [signup.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/signup.ts). Verified `check:adr` `FRESH`, `check:sql` `SQL_CONTRACTS_OK`, `tsc --noEmit` (0 errors), `npm run lint` (0 errors, 1 pre-existing warning), `security_hardening.test.mjs` (6/6).
- **ohm#plantilla-vacancy-pipeline-reconciliation**: Reconciled Plantilla + Vacancy pipeline drift on BOTH envs via data-only fixes (no new migration). PROD: archived `VCBPIG1_0183`; closed 7 legacy_vcode-scoped orphan slots via `VACANCY_CLOSED`; rejected+archived 2 terminal applicants on closed `VCTG2_0005`; closed 0-capacity `VCAG5_0063` (`HC_REDUCTION` slot); archived 1 stale `hr_emploc`; retired 2 stray Active links (`2023-12046`, `2023-12049`). STAGING: retired 72 stray Active `plantilla_store_links` (64 archived rollback, 4 Terminated, 4 Floating) as `Resigned`; reactivated 5 genuine Floating plantilla rows (cleared `date_of_separation`/`inactive_at`); set 6 slot-drained vacancies to `Filled`; closed zero-slot `SEA-00007`; archived 12 stale `hr_emploc`. Added `[Pipeline Drift Invariants]` guards to [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs) (`legacy_vcode` slot scoping, Filled-to-archive, terminal applicant archival, `VACANCY_CLOSED` seed). Verified `check:adr` `FRESH`, `check:sql` `SQL_CONTRACTS_OK`, `npm run lint` (0 errors), final invariants both envs `a=0 b=0 c=0` (Staging `d=9` expected in-progress pipeline).


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
