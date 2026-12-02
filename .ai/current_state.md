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
- **ohm#web-data-team-dashboard-refactor**: Decomposed [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx) into a thin role-routed orchestrator for Data Team Phase 1 (`Super Admin` / `Head Admin` via [DataTeamExecutiveDashboard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/DataTeamExecutiveDashboard.tsx), `Encoder` via [EncoderDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/EncoderDashboardView.tsx), and non-Data-Team roles preserved in [LegacyCommandCenterView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/LegacyCommandCenterView.tsx)). Added `usePoolAccountId`, `useDashboardStoreAging`, `useDashboardAgingVacancies`, and `useDashboardWorkforceDynamics` in [dashboard.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dashboard.ts); applied Option A (ADR-001 CENCOM) MFR thresholds fixing Group 2's false-red critical status; gated SA-only `"Sync MIKA"` & Security/Audit controls; fixed broken `/more?tab=audit_logs` links in [RecentActivityFeed.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/RecentActivityFeed.tsx) to `/more?tab=audit&open=audit_logs`. Verified `check:adr` (`FRESH`), `check:sql` (`SQL_CONTRACTS_OK`), `tsc --noEmit`, `npm run lint` (0 errors), and `npm run build` (25/25 routes).
- **ohm#position-requests-12th-queue**: Promoted `position_requests` from a standalone toggle in `/approvals` into the canonical 12th review queue with full parity (RBAC for `Super Admin`, `Head Admin`, `Encoder`; live counts; `?tab=position_requests`; `QueueToolbar`, `ApprovalsDataState`, `TablePagination`, and `Modal` rejection reason). Fixed `accounts(name)` -> `accounts(account_name)` in [positionRequests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/positionRequests.ts), added `check:sql` guard in [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs), and updated [approvals_web_state.md](file:///D:/Projects/ohmployee-web/docs/state/approvals_web_state.md). Verified `check:adr` (`FRESH`), `check:sql` (`SQL_CONTRACTS_OK`), `tsc --noEmit` (0 errors), `npm run lint` (0 errors); `npm test` 273/274 (1 pre-existing unrelated `canReopenVacancySlot` `SyntaxError` in `rbac_sanity.test.mjs`).
- **ohm#notifications-clickable-card**: Converted `NotificationRow.tsx` into a social-style whole-card deep-link tap target — clicking anywhere marks an unread notification read and routes to the sanitized `p.deepLink.route` via `useRouter().push`, with `role="button"`, keyboard `Enter`/`Space`, `cursor-pointer`, and a trailing `ChevronRight` affordance. Interactive children (selection checkbox, entity-code copy pill, quick read/unread toggle) are isolated via `stopPropagation()`, the redundant inline CTA `<Link>` was removed, and the optional `onNavigate` prop still takes precedence when present ([NotificationRow.tsx](file:///D:/Projects/ohmployee-web/src/components/notifications/NotificationRow.tsx), [notifications_state.md](file:///D:/Projects/ohmployee-web/docs/state/notifications_state.md)). Verified `check:adr` (`FRESH`), `tsc --noEmit` (0 errors), `npm run lint` (0 errors; 2 pre-existing warnings).
- **ohm#fix-hc-proposed-position-master-data**: Fixed `headcount_requests.position_id` `NOT NULL` crash when requesting `"Others / Request New"` position in `RequestHeadcountModal.tsx` and wired end-to-end Data Team standardization ([20262701000048_fix_headcount_proposed_position_and_master_data_resolution.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000048_fix_headcount_proposed_position_and_master_data_resolution.sql), [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs), [requests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/requests.ts), [FeaturePlanComponents.tsx](file:///D:/Projects/ohmployee-web/src/components/feature-plan/FeaturePlanComponents.tsx), [HeadcountDataTable.tsx](file:///D:/Projects/ohmployee-web/src/components/approvals/HeadcountDataTable.tsx), [HeadcountStandardApprovalCard.tsx](file:///D:/Projects/ohmployee-web/src/components/approvals/HeadcountStandardApprovalCard.tsx), [approvals_web_state.md](file:///D:/Projects/ohmployee-web/docs/state/approvals_web_state.md)). Dropped `NOT NULL` on `headcount_requests.position_id`, fixed `chk_hc_req_approved_requires_position` (`approved_pending_vcode`/`completed`), persisted `proposed_position_title` + auto-matched active `positions` in `submit_headcount_request`, guarded `approve_headcount_request` with `position_unresolved`, and repaired `resolve_proposed_master_data` (`auth_user_id`/`get_current_profile_id()`, `'Super Admin'`/`'Head Admin'`/`'Encoder'`, `position_name_snapshot`, and `accounts.group_id`). Pushed to Staging (`qqiiznmqxfoamqytjica`) and mirrored verbatim to Mobile.
- **ohm#vacancy-penalty-rates-mother-account**: Fixed `42703` (`a.name`/`s.name` -> `a.account_name`/`s.store_name`) in `get_vacancy_penalties`, introduced Data Team-editable `public.vacancy_penalty_rates` keyed by `(account_id, mother_account, effective_date)` with `fn_audit_log()` and automatic `stores.with_penalty` sync, and refactored `public.get_vacancy_penalties(p_account_id, p_month, p_include_unconfigured)` to derive slot-based accruals (`plantilla_slots` + `slot_history`), pro-rate roving coverage groups by `hc_share`, enforce `get_my_allowed_account_ids()`, and exclude grace days & MOSES HQ relievers ([20262701000047_vacancy_penalty_rates_and_report.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000047_vacancy_penalty_rates_and_report.sql), [vacancyPenalties.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/vacancyPenalties.ts), [VacancyPenaltyRatesMatrix.tsx](file:///D:/Projects/ohmployee-web/src/components/more/VacancyPenaltyRatesMatrix.tsx), [VacancyPenaltyReportTable.tsx](file:///D:/Projects/ohmployee-web/src/components/vacancy/VacancyPenaltyReportTable.tsx), [more/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/more/page.tsx), [vacancy/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/vacancy/page.tsx), [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs)).


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
