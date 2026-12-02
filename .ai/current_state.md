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
- **ohm#anchor-first-roving-hc-remainder**: Implemented canonical Anchor-First 2-Decimal Largest Remainder (`0.34 / 0.33 / 0.33 = 1.00`) across Supabase, Web, and Mobile ([20262701000044_anchor_first_roving_hc_remainder.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000044_anchor_first_roving_hc_remainder.sql), [headcountFormatting.ts](file:///D:/Projects/ohmployee-web/src/lib/utils/headcountFormatting.ts), [page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/plantilla/page.tsx), [PlantillaTableViews.tsx](file:///D:/Projects/ohmployee-web/src/components/plantilla/directory/PlantillaTableViews.tsx), [StoreDetailsModal.tsx](file:///D:/Projects/ohmployee-web/src/components/modals/StoreDetailsModal.tsx), [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs)). Created `public.fn_compute_anchor_hc_share(p_rank, p_total)`, updated all roving share writers (`fn_recompute_cg_hc_shares`, `fn_recompute_employee_allocation_hc`, `fn_sync_employee_store_allocations`, `update_plantilla_schedule`, `approve_plantilla_import_batch`), backfilled drifted CGS/ESA roving groups on Staging, and switched Store View column headers to sum all filtered active stores across pages (`totalRows={filteredStoreCapacityRows}`).
- **ohm#fix-actiserve-store-view-required-zero-and-orphans**: Fixed Plantilla Store View `Required = 0`, On-Leave/Pipeline capacity math, cross-account store leaks, and QA-reset orphan stores ([20262701000042_fix_actiserve_store_view_esa_account_and_qa_orphans.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000042_fix_actiserve_store_view_esa_account_and_qa_orphans.sql), [page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/plantilla/page.tsx), [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs)). Patched `public.update_plantilla_schedule` to stamp `account_id`/`group_id`/`roving_group_id`/`active_store_count` on `employee_store_allocations`, backfilled 5 active NULL `account_id` ESA rows on Staging, archived 6 QA-reset orphan stores in `ACTISERVE` (Rule #20) and closed `SM Manda`'s dangling QA slot via `fn_set_slot_status`, included `onLeave` in Store View `derivedRequired` & fulfillment status (Rule #30), removed Pipeline->Vacancy double-counting, and scoped `unmappedStoresQuery` by `account_id` excluding Inactive personnel.
- **ohm#feature-plan-post-deploy-cleanup**: Completed post-deployment repository cleanup and hygiene audit across `ohmployee-web` and `OHMployee` after migrations `20262701000021` and `20262701000022` were applied in Production. Removed redundant `/feature-plan` sandbox route (`src/app/(dashboard)/feature-plan/page.tsx`), pruned unused `HeadcountPositionField` export from [FeaturePlanComponents.tsx](file:///D:/Projects/ohmployee-web/src/components/feature-plan/FeaturePlanComponents.tsx), and removed unused `lib/widgets/feature_plan_widgets.dart` in Mobile.
- **ohm#cross-repo-rule-patch-2026-12**: Added Bounded File Inspection, Cross-Repo Contract & Enum Parity (`ohmployee-web` <-> `OHMployee`), Pre-Commit Static Verification Gate (`npx tsc --noEmit` + `npm run lint` / `flutter analyze`), and Rolling Archive Policy for `.ai/current_state.md` (capped at 5 entries; older entries archived to `.ai/archive/current_state_2026-12.md`).
- **ohm#align-legacy-vcodes-and-orphan-candidate**: Completed Reco 1 deep polish for legacy VCode drift and orphan candidate archival across Staging ([20262606000207_align_legacy_vcodes_and_orphan_candidate.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262606000207_align_legacy_vcodes_and_orphan_candidate.sql), [20262606000208_reconcile_realigned_store_headcounts.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262606000208_reconcile_realigned_store_headcounts.sql), [vacancy_web_state.md](file:///D:/Projects/ohmployee-web/docs/state/vacancy_web_state.md)). (1) Orphan Candidate Archival: Archived `Alexa B Mae` (`id = '62dedd3a-7e21-4518-b3b4-90f89f845153'`) to `status = 'Withdrawn'`, `is_archived = true`, `slot_id = NULL`. (2) Foreign Key Cascade Hardening: Added `ON UPDATE CASCADE NOT VALID` to `public.applicants`, `vacancy_closure_requests`, `headcount_requests`, and `headcount_quota_revisions` foreign keys referencing `public.vacancies(vcode)`. (3) Canonical Store VCode Alignment & Deduplication: Aligned `CPSEJV16` (`SUPER 8 ROSARIO CAVITE`), `VCBPIG1_0252` (`CALAMBA MISAMIS OCCIDENTAL`), `VCAG5_0068` (`SM AURORA`), `VBFG5_0009` (`GERONA & CONCEPCION-9`), and `VCAPG2_0010` (`ASENSO PINOY HEAD OFFICE`) across vacancies, applicants, plantilla, hr_emploc, and plantilla_slots; renumbered slot ordinals to prevent `uq_plantilla_slots_legacy_vcode_ordinal` collisions; safely merged duplicate vacancies and aligned required headcounts (`required_headcount = 3.0000` for `VBFG5_0009` and `VCAPG2_0010`; `2.0000` for `VCBPIG1_0252` and `CPSEJV16`). (4) Verification: 29/29 clean checks in `audit_adr_data_violations.mjs`, 0 ADR violations across all modules, all 6 `fn_adr001_smoke()` assertions pass (A1-A6), 268/268 unit tests pass (`npm test`), 0 ESLint errors/warnings (`npm run lint`), clean Next.js 16.2.4 Turbopack build (`npm run build`).

> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
