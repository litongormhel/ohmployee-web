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
- **ohm#security-audit-wave7-remediation**: Executed 3-wave security audit remediation across Web, Mobile, Edge Function, and Supabase SQL SSOT. Deleted stray Mobile migration (`OHMployee`) and updated [weekly-security-audit.ps1](file:///D:/Projects/ohmployee-web/scripts/weekly-security-audit.ps1) to enforce Web SSOT; hardened [src/app/api/ohmni/route.ts](file:///D:/Projects/ohmployee-web/src/app/api/ohmni/route.ts) and [OhmniDrawer.tsx](file:///D:/Projects/ohmployee-web/src/components/ohmni/OhmniDrawer.tsx) (atomic `check_and_consume_ohmni_daily_quota`, fail-closed quota/RBAC, sanitized tool errors, HTTPS/loopback LLM URL + 15s timeout, stripped `contactNo` PII, inert external Markdown links); authored and pushed [20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql) to Staging (`qqiiznmqxfoamqytjica`, 782 migrations live vs 781 Prod) locking `SECURITY DEFINER` RPCs, `move_to_plantilla` ADR-001 slot compliance, `trg_enforce_user_hierarchy`, and `temporary_overrides` RLS; extended [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs) (`76` contracts); removed Web direct-table/audit fallback writes in [plantilla.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/plantilla.ts) and [requests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/requests.ts); hardened [proxy.ts](file:///D:/Projects/ohmployee-web/src/proxy.ts), [next.config.ts](file:///D:/Projects/ohmployee-web/next.config.ts), and [signup.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/signup.ts). Verified `check:adr` `FRESH`, `check:sql` `SQL_CONTRACTS_OK`, `tsc --noEmit` (0 errors), `npm run lint` (0 errors, 1 pre-existing warning), `security_hardening.test.mjs` (6/6).
- **ohm#plantilla-vacancy-pipeline-reconciliation**: Reconciled Plantilla + Vacancy pipeline drift on BOTH envs via data-only fixes (no new migration). PROD: archived `VCBPIG1_0183`; closed 7 legacy_vcode-scoped orphan slots via `VACANCY_CLOSED`; rejected+archived 2 terminal applicants on closed `VCTG2_0005`; closed 0-capacity `VCAG5_0063` (`HC_REDUCTION` slot); archived 1 stale `hr_emploc`; retired 2 stray Active links (`2023-12046`, `2023-12049`). STAGING: retired 72 stray Active `plantilla_store_links` (64 archived rollback, 4 Terminated, 4 Floating) as `Resigned`; reactivated 5 genuine Floating plantilla rows (cleared `date_of_separation`/`inactive_at`); set 6 slot-drained vacancies to `Filled`; closed zero-slot `SEA-00007`; archived 12 stale `hr_emploc`. Added `[Pipeline Drift Invariants]` guards to [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs) (`legacy_vcode` slot scoping, Filled-to-archive, terminal applicant archival, `VACANCY_CLOSED` seed). Verified `check:adr` `FRESH`, `check:sql` `SQL_CONTRACTS_OK`, `npm run lint` (0 errors), final invariants both envs `a=0 b=0 c=0` (Staging `d=9` expected in-progress pipeline).
- **ohm#qa-phantom-slot-cleanup**: Authored and applied [20262701000061_clean_qa_phantom_slots.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000061_clean_qa_phantom_slots.sql) to Staging (`qqiiznmqxfoamqytjica`; mirrored to `OHMployee`), closing archived-but-Active QA/pilot phantom `occupied` slots via `QA_RESET` (STAGING 57 closed → 0 remaining; PROD 825 pending manual push) and retiring stale `Active` `plantilla_store_links` on genuinely separated staff (`Resigned`/`Endo`/`AWOL`) as `Resigned` + `deleted_at` (STAGING 12 retired → 0 remaining; PROD 0). Added QA-cleanup anti-regression guards to Web [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:sql` (`SQL_CONTRACTS_OK`), dry-run clean, live Staging post-check, and `npm run lint` (0 errors).
- **ohm#security-audit-wave5**: Applied [20262701000057_security_audit_wave5_medium_rpc_scopes_and_atomic_flows.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000057_security_audit_wave5_medium_rpc_scopes_and_atomic_flows.sql) to Staging (`qqiiznmqxfoamqytjica`; byte-identical mirror in `OHMployee`), hardening M1 reads (`get_plantilla_unassigned_hrco_count`, `get_plantilla_needs_hrco_employees`, `get_account_positions_detailed`) and M2 RPCs (`manage_account_position` restricted to Data Team, `approve_pool_vacancy_request`, `reject_pool_vacancy_request`, `execute_hc_reduction`, `process_position_request`, `submit_position_request`, `get_user_drilldown`, and `sweep_orphan_emploc_storage_objects` locked to `service_role`/`i_have_full_access()`) with `REVOKE ALL FROM PUBLIC, anon` + account-scope guards. Remediated M9 by deduplicating open `possible_ghost_employees` with `uq_possible_ghost_employees_open_employee_no`, allowing `'Rolled Back'` in `mika_import_logs_status_check`, and adding atomic `SECURITY DEFINER` RPCs `approve_mika_import`, `rollback_mika_import`, `reject_mika_import`, and `absorb_employees` wired in Web ([dataControl.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dataControl.ts), [plantilla.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/plantilla.ts)) and Mobile (`mika_import_service.dart`), plus 15 Wave 5 contracts and index lock in Web & Mobile [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs).
- **ohm#security-audit-wave3**: Applied [20262701000056_security_audit_wave3_drop_stale_rpc_overloads.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000056_security_audit_wave3_drop_stale_rpc_overloads.sql) to Staging (`qqiiznmqxfoamqytjica`; byte-identical mirror in `OHMployee`), dropping 8 stale RPC overloads (`_rnw_notify_roles` 8-arg + `DEFAULT NULL::uuid` on 10-arg, `approve_coverage_request` 2-arg, `assign_floating_employee_to_store` 3-arg, `confirm_applicant_onboard` 11/12-arg, `create_coverage_group` 7-arg + `PUBLIC` revoke on 6-arg, `create_deactivation_request` 1-arg, `fn_can_review_coverage_request` 0-arg, `grant_temp_permission_override` 6-arg), locking canonical ACLs, adding RLS-locked `public.ohmni_rate_limits` + `public.check_ohmni_rate_limit`, and enforcing Checks 8–10 in Web & Mobile [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Hardened `/api/ohmni` ([route.ts](file:///D:/Projects/ohmployee-web/src/app/api/ohmni/route.ts)), [OhmniDrawer.tsx](file:///D:/Projects/ohmployee-web/src/components/ohmni/OhmniDrawer.tsx), [next.config.ts](file:///D:/Projects/ohmployee-web/next.config.ts) static strict CSP + [theme-init.js](file:///D:/Projects/ohmployee-web/public/scripts/theme-init.js) + [layout.tsx](file:///D:/Projects/ohmployee-web/src/app/layout.tsx), [proxy.ts](file:///D:/Projects/ohmployee-web/src/proxy.ts), [client.ts](file:///D:/Projects/ohmployee-web/src/lib/supabase/client.ts), [reset-password/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(auth)/reset-password/page.tsx), [signup.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/signup.ts), [FeaturePlanComponents.tsx](file:///D:/Projects/ohmployee-web/src/components/feature-plan/FeaturePlanComponents.tsx), and [postgrest.ts](file:///D:/Projects/ohmployee-web/src/lib/utils/postgrest.ts) + `.ilike` callers.


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
