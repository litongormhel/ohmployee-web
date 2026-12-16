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
- **ohm#hr-emploc-deployed-card-date**: Removed the `Calendar` icon from the Deployed tab card footer in [HrEmplocCardList.tsx](file:///d:/Projects/ohmployee-web/src/components/hr-emploc/HrEmplocCardList.tsx) for uniform plain date styling matching Vacancy cards. UI-only; verified `tsc` 0 errors and `eslint` 0 errors.
- **ohm#hr-emploc-card-fullwidth-name**: Moved applicant name and position into a 100%-width block below the `VCode + Icons` header row in [HrEmplocCardList.tsx](file:///d:/Projects/ohmployee-web/src/components/hr-emploc/HrEmplocCardList.tsx) with `line-clamp-2 leading-snug` so long names wrap cleanly without clipping beside action buttons. UI-only; verified `tsc` 0 errors and `eslint` 0 errors.
- **ohm#hr-emploc-card-icon-actions**: Switched [HrEmplocCardList.tsx](file:///d:/Projects/ohmployee-web/src/components/hr-emploc/HrEmplocCardList.tsx) card actions to compact `h-7 w-7` soft-tinted OHM-theme icon buttons in the top-right header (1:1 `VacancyCard.tsx` parity) and unified the card footer to the `Group - Account` pill + SLA/Deployed Date indicator. UI-only; verified `tsc` 0 errors and `eslint` 0 errors.
- **ohm#hr-emploc-card-typography-parity**: Matched [HrEmplocCardList.tsx](file:///d:/Projects/ohmployee-web/src/components/hr-emploc/HrEmplocCardList.tsx) card typography and padding (`p-3`, `text-sm`/`text-xs`/`text-[11px]`/`text-[10px]`, removing undefined `text-2xs`/`text-3xs` classes that fell back to `16px`) to [VacancyCard.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyCard.tsx) and removed the initials avatar circle beside the applicant name. UI-only; verified `tsc` 0 errors and `eslint` 0 errors.
- **ohm#hr-emploc-table-card-view**: Implemented Table and Card view parity in HR Emploc ([hr-emploc/page.tsx](file:///d:/Projects/ohmployee-web/src/app/(dashboard)/hr-emploc/page.tsx) + [HrEmplocCardList.tsx](file:///d:/Projects/ohmployee-web/src/components/hr-emploc/HrEmplocCardList.tsx)): segmented `Table` (`Table2`) / `Cards` (`LayoutGrid`) toggle in the status-tab header persisted via `localStorage` (`ohm_hr_emploc_view_mode`) + URL `?view=` override, auto-synced page sizes (`10` Table ↔ `12` Cards), and 4-column desktop card grid covering all 5 queues with strict `rowCapabilities` action parity, 3-day Deployed revert lock, skeletons, and `TablePagination`. UI-only; verified `tsc` 0 errors and `eslint` 0 errors.
- **ohm#floating-cards-4col**: Updated the Plantilla Floating tab Cards grid in [plantilla/page.tsx](file:///d:/Projects/ohmployee-web/src/app/(dashboard)/plantilla/page.tsx#L2907) from `xl:grid-cols-3` to `lg:grid-cols-3 xl:grid-cols-4` (Floating tab only; all other tabs remain 3-column). UI-only.
- **ohm#fix-store-view-pending-deactivation-ghost-row**: Guarded `activeAllocations.forEach(...)` in [plantilla/page.tsx](file:///d:/Projects/ohmployee-web/src/app/(dashboard)/plantilla/page.tsx#L1804-L1820) with the same `isDeployed` check (`Active`/`On Leave` only) used by `allEmployees`, preventing legacy `store_id = NULL` ESAs on `Pending Deactivation` employees (e.g., `Super 8 Dau / VAC-MNL-099`) from synthesizing ghost `Standby (0 Quota)` rows in Store View. UI-only; verified `tsc` 0 errors and `eslint` clean.
- **ohm#fix-coverage-deploy-store-links-and-esa**: Fixed Coverage Group onboarding creating a phantom merged store row (`Store 1, Store 2, Store 3`) in Store View ([20262701000129_fix_coverage_deploy_store_links_and_esa.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000129_fix_coverage_deploy_store_links_and_esa.sql), pushed to Staging `qqiiznmqxfoamqytjica`): updated `public._assign_and_deploy_emploc_core` to resolve canonical anchor `store_id`/`store_name`/`vcode` from `coverage_group_stores`, seed `plantilla_store_links`, occupy member stores' `plantilla_slots`, and close filled `Open` vacancies; added `coverage_group_stores` fallback to `public.fn_sync_employee_store_allocations`; repaired existing active coverage-group rows (James Elmer Matthew -> `Store 1`, `0.34 / 0.33 / 0.33` ESAs across Store 1–3). Added anti-regression contracts in [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:adr` FRESH, `check:sql` OK (`85` contracts / `839` migrations), live `pg_get_functiondef` parity, and `fn_adr001_smoke()`.
- **ohm#fix-assign-and-deploy-coverage-slot-sync**: Fixed Coverage slot activation in `public._assign_and_deploy_emploc_core` ([20262701000128_fix_assign_and_deploy_coverage_slot_sync.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000128_fix_assign_and_deploy_coverage_slot_sync.sql), pushed to Staging `qqiiznmqxfoamqytjica`): replaced non-existent `public.fn_occupy_coverage_slot(...)` with guarded `open -> pipeline -> hr_processing -> active` transitions via `fn_set_coverage_slot_status` + `fn_sync_coverage_slot_to_active` (raising `COVERAGE_SLOT_BLOCKED` on blocked edges). Extended anti-regression contract in [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:sql` OK (`84` contracts / `838` migrations), Staging dry-run + live push exit 0, and live `pg_get_functiondef` parity.
- **ohm#fix-assign-and-deploy-emploc-deployment-type**: Fixed `plantilla_deployment_type_check` violation when deploying Coverage (and Pool) candidates from HR Emploc (`AddEmplocModal` -> `_assign_and_deploy_emploc_core`). Authored and pushed [20262701000127_fix_assign_and_deploy_emploc_deployment_type.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000127_fix_assign_and_deploy_emploc_deployment_type.sql) to Staging (`qqiiznmqxfoamqytjica`): surgical diff from `20262701000087` updating Coverage `deployment_type` `'Coverage' -> 'Roving'` and Pool `deployment_type` `'Pool' -> NULL` (matching `move_to_plantilla` and `plantilla_deployment_type_check`). Added anti-regression contract in [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:adr` FRESH, `check:sql` OK (`84` contracts / `837` migrations), Staging dry-run + live push exit 0, and live `pg_get_functiondef` parity (`has_coverage_bug=false, has_pool_bug=false, has_roving_fix=true`).
- **ohm#db-perf-index-and-rpc-tuning-2026-12**: Audited Staging (`qqiiznmqxfoamqytjica`) and authored/pushed [20262701000097_perf_index_and_rpc_tuning.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000097_perf_index_and_rpc_tuning.sql) & [20262701000098_optimize_search_global_index_antijoin.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000098_optimize_search_global_index_antijoin.sql) (Staging `808` live vs `806` Prod; Web SSOT): added missing `gin_trgm_ops` & partial/btree indexes, refactored `list_web_plantilla_employees` (`407.18 ms -> 45.57 ms` search, `66.68 ms -> 25.99 ms` unfiltered), `search_global_index` (`553.42 ms / 62,667 buffers -> 56.91 ms / 4,718 buffers`), and `get_vacancy_penalties` (`448.50 ms -> 111.68 ms`, split `workforce_assignments` & `vacancies` ORs + single-pass `slot_history`), pruned 3 unused indexes, ran `VACUUM ANALYZE`, and added anti-regression contracts to [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified 100% MD5 row-set parity across all 4 probes, `check:adr` FRESH, and `check:sql` OK (`83` contracts / `808` migrations).
- **ohm#monthly-deps-phase1-2026-12**: Executed Phase 1 non-breaking dependency updates via `pnpm update` in [package.json](file:///d:/Projects/ohmployee-web/package.json) / `pnpm-lock.yaml` (`next` & `eslint-config-next` `16.4.6 -> 16.5.1`, `@supabase/supabase-js` `2.106.1 -> 2.120.0`, `ai` `7.0.159 -> 7.1.5`, `@ai-sdk/*`, `@tanstack/*`, `tailwindcss` `4.2.4 -> 4.3.5`, `lucide-react` `1.16.0 -> 1.90.0`; `exceljs@4.4.0` transitive advisories held as non-breaking fix unavailable). Verified `check:adr` FRESH, `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, 26 pre-existing warnings), `npm test` (277/278; 1 pre-existing `rbac_sanity.test.mjs` failure), and `npm run build` (0 errors, 41 static pages).
- **ohm#fix-edit-applicant-modal-nested-fixed**: Fixed the Edit Applicant Details modal losing its `Cancel` / `Review & Save` footer when opened from [VacancyDetailDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyDetailDrawer.tsx). Root cause: `@keyframes modalIn` ended at `transform: scale(1) translateY(0)` with `forwards`, retaining a non-`none` transform on the parent drawer `Modal` card that became the containing block for the nested `position: fixed` edit modal (trapped/clipped by the drawer's `overflow-hidden`). Changed the keyframe end to `transform: none` in [globals.css](file:///d:/Projects/ohmployee-web/src/app/globals.css#L801-L810), releasing all nested modals to viewport-fixed positioning. Verified `check:adr` FRESH, `npx tsc --noEmit` (0 errors), `npm run lint` (0 errors, 26 pre-existing warnings), and deployed to Web Staging.
- **ohm#web-vacancy-skeleton-loading-standard**: Standardized Vacancy loading states on shared skeletons — `TablePageSkeleton` (via new optional `showToolbar` prop, default `true`) replaces the spinner in [VacancyTable.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyTable.tsx), and [VacancyDetailDrawer.tsx](file:///d:/Projects/ohmployee-web/src/components/vacancy/VacancyDetailDrawer.tsx) `LoadingSkeleton` rebuilt to mirror the KPI strip + 4-tab bar + content card. UI-only (no DB/RPC/migration). Verified `check:adr` FRESH, `tsc` 0 errors, `eslint` 0 errors, Web Staging deployed.
- **ohm#align-list-web-vacancies-scope-and-cg-exclusion**: Authored and pushed [20262701000092_align_list_web_vacancies_scope_and_cg_exclusion.sql](file:///d:/Projects/ohmployee-web/supabase/migrations/20262701000092_align_list_web_vacancies_scope_and_cg_exclusion.sql) to Staging (`qqiiznmqxfoamqytjica`, 802 live vs 801 Prod; mirrored verbatim to Mobile): surgically updated `public.list_web_vacancies` (from `20262606000178`) to resolve active acting-session role/level via `public.get_my_role()` / `public.get_my_role_level()`, check `public.i_have_full_access()` in the `scoped` CTE, and exclude stationary stores covered by `active`/`approved` Coverage Groups (`coverage_group_stores` + `coverage_groups`) matching `get_web_vacancy_summary`. Added anti-regression contract checks in [check-sql-contracts.mjs](file:///d:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs). Verified `check:adr` FRESH, `check:sql` OK (`81` contracts / `802` migrations), Staging dry-run + live push exit 0, and live `pg_get_functiondef` body diff = 0 lines.



> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
