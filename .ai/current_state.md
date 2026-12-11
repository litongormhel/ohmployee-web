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
- **ohm#align-list-web-vacancies-scope-and-cg-exclusion**: Authored and pushed [20262701000092_align_list_web_vacancies_scope_and_cg_exclusion.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000092_align_list_web_vacancies_scope_and_cg_exclusion.sql) to Staging (`qqiiznmqxfoamqytjica`, 802 live vs 801 Prod; mirrored verbatim to Mobile): surgically updated `public.list_web_vacancies` (from `20262606000178`) to resolve active acting-session role/level via `public.get_my_role()` / `public.get_my_role_level()`, check `public.i_have_full_access()` in the `scoped` CTE, and exclude stationary stores covered by `active`/`approved` Coverage Groups (`coverage_group_stores` + `coverage_groups`) matching `get_web_vacancy_summary`. Added anti-regression contract checks in [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:adr` FRESH, `check:sql` OK (`81` contracts / `802` migrations), Staging dry-run + live push exit 0, and live `pg_get_functiondef` body diff = 0 lines.
- **ohm#db-cron-temp-overrides-and-roving-esa-repair**: Authored and pushed [20262701000091_schedule_expire_temp_overrides_and_reconcile_roving_esa.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000091_schedule_expire_temp_overrides_and_reconcile_roving_esa.sql) to Staging (`qqiiznmqxfoamqytjica`, 801 live vs 799 Prod; Web SSOT): scheduled `pg_cron` job `expire-temp-overrides` (`*/15 * * * *`) + ran immediate expiry (`4f: 1 -> 0`), restored active Anchor-First ESA rows for active roving staff (`D8: 1 -> 0`), and archived orphaned non-pool storeless vacancies (`V1: 1 -> 0`). Verified `check:adr` FRESH, `check:sql` OK (`801` migrations), live post-checks all `0`.
- **ohm#web-modal-w4-backdrop-dirty-guards**: Hardened [Modal.tsx](file:///d:/Projects/ohmployee-web/src/components/shared/Modal.tsx#L91-L94) backdrop click guard with `isDirty`, added `disableBackdropClick` to all 8 Plantilla form modals (+ `isSubmitting` on [UpdateScheduleModal.tsx](file:///d:/Projects/ohmployee-web/src/components/plantilla/UpdateScheduleModal.tsx)), and reconciled [ui-modal-audit.md](file:///d:/Projects/ohmployee-web/docs/architecture/ui-modal-audit.md) (Slice 6 / `W4`). Verified `tsc --noEmit` (0 errors), `eslint` (0 errors, 0 warnings), and deployed to Web Staging.
- **ohm#web-tokenize-w2-hex-colors**: Eliminated all raw hex styling literals across [UpdateScheduleModal.tsx](file:///d:/Projects/ohmployee-web/src/components/plantilla/UpdateScheduleModal.tsx), [VacancyDetailDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyDetailDrawer.tsx), [OperationsTrendTab.tsx](file:///d:/Projects/ohmployee-web/src/components/dashboard/operations/OperationsTrendTab.tsx), and [OhmniDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/ohmni/OhmniDrawer.tsx) (Slice 4 / `W2`). Verified 0 hex literals remaining, `audit_component_contrast.py` `41/41 PASS BOTH` (0 failures), `tsc --noEmit` (0 errors), `eslint` (0 errors), and deployed to Web Staging.
- **ohm#db-integrity-esa-rollback-archive-hardening**: Authored and pushed [20262701000090_fix_esa_uniqueness_rollback_and_archive_slot_guards.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000090_fix_esa_uniqueness_rollback_and_archive_slot_guards.sql) to Staging (`qqiiznmqxfoamqytjica`, 800 live vs 799 Prod; Web SSOT): deactivated 349 leaked active ESA rows on archived plantilla, added `uq_esa_plantilla_store_active`, closed 294 archived-occupant `occupied` slots (`QA_RESET`), archived 93 orphan stores under rolled-back batches (D1=0), archived 171 `coverage_group_stores` on archived stores (D5=0), and surgically hardened `approve_plantilla_import_batch`, `rollback_plantilla_import_batch`, and `fn_archive_plantilla_data`. Added anti-regression contracts to [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs) (`81` contracts). Verified `check:adr` FRESH, `check:sql` OK, live `pg_get_functiondef` verified, post-checks D1=0/D2=0/D4=0/D5=0.


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
