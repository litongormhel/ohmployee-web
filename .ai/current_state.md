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
- **ohm#web-dashboard-activity-header-polish**: Optimized `public.fn_get_recent_activity` via [20262701000052_optimize_fn_get_recent_activity_early_stop.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000052_optimize_fn_get_recent_activity_early_stop.sql) (mirrored verbatim to Mobile; pushed to Staging `qqiiznmqxfoamqytjica`) by adding immutable partial index `idx_audit_logs_recent_activity_feed` and early-stop `ORDER BY ... LIMIT` pushdowns (`76.618 ms` / `388` buffers vs `4,218.784 ms` / `86,870` buffers), fixing the silent 8s `statement_timeout` returning empty Recent Activity. Updated [activity.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/activity.ts) to throw + log `[PostgREST Schema Error]` with `retry: 2` and added a `Retry` button to [RecentActivityFeed.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/RecentActivityFeed.tsx). Collapsed [AnnouncementBannerStrip.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/AnnouncementBannerStrip.tsx) empty state to render only `leadingControl` + `+ New Announcement` (hiding the dashed empty box), and removed the redundant SA/HA Command Center `<header>` in [DataTeamExecutiveDashboard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/DataTeamExecutiveDashboard.tsx) with `ScopeDropdown` relocated to the top bar in [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx).
- **ohm#web-backoffice-hr-viewer-dashboard-refactor**: Completed 11/11 Web Dashboard role parity (Phase 3) by wiring `BACKOFFICE_PERSONNEL` ([BackofficeDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/backoffice/BackofficeDashboardView.tsx)), `HR_PERSONNEL` ([HrPersonnelDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/hr_personnel/HrPersonnelDashboardView.tsx)), and pure read-only `VIEWER` ([ViewerDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/viewer/ViewerDashboardView.tsx)) in [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx), plus additive `resignedCount` in [dashboard.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dashboard.ts). Enforced RBAC module boundaries, `Standby (N/A)` zero-quota guard, and Option A MFR thresholds; verified `tsc --noEmit` (0 errors), `npm run lint` (0 errors), and `npm run build` (25/25 routes).
- **ohm#web-ops-recruitment-dashboard-refactor**: Added Web Dashboard Phase 2 routing in [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx) for Operations (`OM`/`TL`/`ATL`/`HRCO` via [OperationsDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/operations/OperationsDashboardView.tsx)) and Recruitment ([RecruitmentDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/recruitment/RecruitmentDashboardView.tsx)), preserving Phase 1 Data Team views and `LegacyCommandCenterView` for Phase 3 (`Backoffice`, `HR Personnel`, `Viewer`). Extended [dashboard.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dashboard.ts) with `useDashboardHrcoBreakdown`, `useDashboardAccountMfrBreakdown`, `useDashboardApplicantFunnel`, and `useDashboardHrEmplocSummary`. Enforced strict HRCO & Recruitment RBAC boundary isolation, Option A MFR thresholds, and verified `tsc --noEmit` (0 errors), `npm run lint` (0 errors), and `npm run build` (25/25 routes).
- **ohm#web-data-team-dashboard-refactor**: Decomposed [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx) into a thin role-routed orchestrator for Data Team Phase 1 (`Super Admin` / `Head Admin` via [DataTeamExecutiveDashboard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/DataTeamExecutiveDashboard.tsx), `Encoder` via [EncoderDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/EncoderDashboardView.tsx), and non-Data-Team roles preserved in [LegacyCommandCenterView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/LegacyCommandCenterView.tsx)). Added `usePoolAccountId`, `useDashboardStoreAging`, `useDashboardAgingVacancies`, and `useDashboardWorkforceDynamics` in [dashboard.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dashboard.ts); applied Option A (ADR-001 CENCOM) MFR thresholds fixing Group 2's false-red critical status; gated SA-only `"Sync MIKA"` & Security/Audit controls; fixed broken `/more?tab=audit_logs` links in [RecentActivityFeed.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/RecentActivityFeed.tsx) to `/more?tab=audit&open=audit_logs`. Verified `check:adr` (`FRESH`), `check:sql` (`SQL_CONTRACTS_OK`), `tsc --noEmit`, `npm run lint` (0 errors), and `npm run build` (25/25 routes).
- **ohm#position-requests-12th-queue**: Promoted `position_requests` from a standalone toggle in `/approvals` into the canonical 12th review queue with full parity (RBAC for `Super Admin`, `Head Admin`, `Encoder`; live counts; `?tab=position_requests`; `QueueToolbar`, `ApprovalsDataState`, `TablePagination`, and `Modal` rejection reason). Fixed `accounts(name)` -> `accounts(account_name)` in [positionRequests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/positionRequests.ts), added `check:sql` guard in [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs), and updated [approvals_web_state.md](file:///D:/Projects/ohmployee-web/docs/state/approvals_web_state.md). Verified `check:adr` (`FRESH`), `check:sql` (`SQL_CONTRACTS_OK`), `tsc --noEmit` (0 errors), `npm run lint` (0 errors); `npm test` 273/274 (1 pre-existing unrelated `canReopenVacancySlot` `SyntaxError` in `rbac_sanity.test.mjs`).


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
