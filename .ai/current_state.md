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
- **ohm#security-audit-wave2**: Applied [20262701000055_security_audit_wave2_concurrency_and_leases.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000055_security_audit_wave2_concurrency_and_leases.sql) to Staging (`qqiiznmqxfoamqytjica`; byte-identical mirror in `OHMployee`) remediating High #14–#16, M7–M8, and `submit_headcount_amendment_request` `employment_type` derivation; added row locking (`FOR UPDATE` / `SKIP LOCKED`) & pending-state guards across slot/onboarding/AMR/deactivation/closure RPCs, added `reject_account_request_v2` (wired in Web [accountRequests.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/accountRequests.ts) & Mobile `account_approval_service.dart`), serialized Super Admin quorum via `pg_advisory_xact_lock`, added `user_scopes.temp_override_id` FK & `uq_acting_sessions_one_active_per_user`, added atomic `acquire_push_dispatch_lease` + `record_push_dispatch_attempt` delivered guard, deployed `workforce-push-dispatch` to Staging, and added 18 Wave 2 contracts to Web & Mobile [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs).
- **ohm#security-audit-wave1**: Applied [20262701000054_security_audit_wave1_rls_rpc_view_hardening.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000054_security_audit_wave1_rls_rpc_view_hardening.sql) to Staging (`qqiiznmqxfoamqytjica`; byte-identical mirror in `OHMployee`) remediating Critical #1–#3 & High #4–#9 (service_role lock on AMR/push RPCs, drop legacy `resign_plantilla_employee`, harden `trg_enforce_user_hierarchy` + `users_profile_update_guarded`, fix `submit_headcount_amendment_request` `uuid[]` scope + `p_account_id` IDOR, harden `rpc_submit_vacancy_closure_request` & `log_import_commit_failure`, tighten `hr-corrections`/`hc-request-documents` RLS, restore `security_invoker = true` & revoke `anon` on 6 views) and added automated security anti-regression guards to Web & Mobile [check-sql-contracts.mjs](file:///D:/Projects/ohmployee-web/scripts/check-sql-contracts.mjs).
- **ohm#web-dashboard-hero-light-theme-tokens**: Converted [ExecutiveHeroCard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/ExecutiveHeroCard.tsx) and [OperationsHeroCard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/operations/OperationsHeroCard.tsx) from hardcoded dark-navy (`from-[#0E2C5C] to-[#0A2349] text-white`) to OHMployee Web's semantic light/dark tokens (`bg-surface-card`, `border-border-default`, `bg-surface-muted/60`, `text-text-primary`, `StatusBadge`, and `dark:*` semantic pills). Verified `check:adr` (`FRESH`), `tsc --noEmit` (0 errors), targeted `npx eslint` (0 errors, 0 warnings), and `check:secrets` (`OK`). Zero DB migrations.
- **ohm#web-dashboard-activity-header-polish**: Optimized `public.fn_get_recent_activity` via [20262701000052_optimize_fn_get_recent_activity_early_stop.sql](file:///D:/Projects/ohmployee-web/supabase/migrations/20262701000052_optimize_fn_get_recent_activity_early_stop.sql) (mirrored verbatim to Mobile; pushed to Staging `qqiiznmqxfoamqytjica`) by adding immutable partial index `idx_audit_logs_recent_activity_feed` and early-stop `ORDER BY ... LIMIT` pushdowns (`76.618 ms` / `388` buffers vs `4,218.784 ms` / `86,870` buffers), fixing the silent 8s `statement_timeout` returning empty Recent Activity. Updated [activity.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/activity.ts) to throw + log `[PostgREST Schema Error]` with `retry: 2` and added a `Retry` button to [RecentActivityFeed.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/RecentActivityFeed.tsx). Collapsed [AnnouncementBannerStrip.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/AnnouncementBannerStrip.tsx) empty state to render only `leadingControl` + `+ New Announcement` (hiding the dashed empty box), and removed the redundant SA/HA Command Center `<header>` in [DataTeamExecutiveDashboard.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/data_team/DataTeamExecutiveDashboard.tsx) with `ScopeDropdown` relocated to the top bar in [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx).
- **ohm#web-backoffice-hr-viewer-dashboard-refactor**: Completed 11/11 Web Dashboard role parity (Phase 3) by wiring `BACKOFFICE_PERSONNEL` ([BackofficeDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/backoffice/BackofficeDashboardView.tsx)), `HR_PERSONNEL` ([HrPersonnelDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/hr_personnel/HrPersonnelDashboardView.tsx)), and pure read-only `VIEWER` ([ViewerDashboardView.tsx](file:///D:/Projects/ohmployee-web/src/components/dashboard/viewer/ViewerDashboardView.tsx)) in [dashboard/page.tsx](file:///D:/Projects/ohmployee-web/src/app/(dashboard)/dashboard/page.tsx), plus additive `resignedCount` in [dashboard.ts](file:///D:/Projects/ohmployee-web/src/lib/queries/dashboard.ts). Enforced RBAC module boundaries, `Standby (N/A)` zero-quota guard, and Option A MFR thresholds; verified `tsc --noEmit` (0 errors), `npm run lint` (0 errors), and `npm run build` (25/25 routes).


> [!NOTE]
> **Historical Updates Archive:**
> Updates older than the last 5 prompts are archived in [`.ai/archive/current_state_2026-12.md`](archive/current_state_2026-12.md) and [`.ai/archive/current_state_historical.md`](archive/current_state_historical.md) to keep this routing index ultra-lean and token-optimized.
