# Dashboard Web State & Architecture

## 1. Scope

The Dashboard (`/dashboard`) is the cross-module operational overview for authenticated OHMployee Web users (with Vacancy `/vacancy` serving as the primary operational landing workspace). It provides an overview sourced exclusively from backend RPCs. No data is mocked or computed in the web layer.

---

## 2. Backend Contracts

| RPC | Purpose |
|-----|---------|
| `fn_dashboard_metrics()` | Operational KPIs (active plantilla, open vacancies, unassigned/assigned vacancies, understaffed stores, active SLA breaches, ghost employee anomalies, 11-queue operational pending approvals) + role-gated admin security approvals |
| `fn_dashboard_operational_analytics()` | Hiring pipeline and analytics metrics (actual deployed plantilla, HR pipeline count, open vacancies, required headcount, average fill rate %, hires/separations) |
| `fn_get_recent_activity(p_group_id, p_account_id, p_limit)` | Scoped, role-gated audit feed (Plantilla, Vacancies, HR Emploc, User Approvals) enforcing caller scope and canonical module access (`get_web_current_user_context`). Deduplicates same-transaction/same-entity events (priority: Plantilla deployment > Separation/Deactivation > Vacancy filled > HR Emploc Complete > Status change). Batches events occurring within a 5-minute window (`date_bin`) with same actor, event_type, and account into ONE row with `batch_count` and up to 3 `samples` (name + employee_no). Non-admin callers without `user_scopes` fail closed. Pre-limit 30-day index scan via `idx_audit_logs_timestamp_desc` and `idx_audit_logs_account_ts`. Approvals visible to Data Team + Encoder; role updates & archives visible to SA/HA only. |

Both RPCs are `SECURITY DEFINER` and derive caller identity from `auth.uid()` only. No caller-controlled role or scope parameters are accepted.

---

## 3. Frontend Query Wrappers

`src/lib/queries/dashboard.ts` exports:

- `getDashboardMetrics()` — calls `fn_dashboard_metrics()` (normalizes operational metrics + security escalations + ghost employee count)
- `getDashboardOperationalAnalytics()` — calls `fn_dashboard_operational_analytics()`
- `useDashboardSlaBreaches()` — queries live vacancies with SLA breach markers
- `useDashboardUnderstaffedStores()` — aggregates live open vacancies per store to identify stores with headcount shortages
- `fetchPoolAccountId()` / `usePoolAccountId()` — resolves MOSES HQ pool account ID & exact account name from `accounts` (extracted from UI)
- `fetchDashboardStoreAging(accountNames, limit)` / `useDashboardStoreAging(...)` — queries `v_dashboard_store_aging` (`store, days_open`, in-DB `ORDER BY days_open DESC`)
- `fetchDashboardAgingVacancies(accountNames)` / `useDashboardAgingVacancies(...)` — queries `v_dashboard_aging_vacancies` (`vcode, status, account_name, hrco_name, days_open`, Rule 4 & Rule 5 DB-ordered)
- `fetchDashboardWorkforceDynamics(accountNames)` / `useDashboardWorkforceDynamics(...)` — runs parallel `vw_attrition_rate` + `v_plantilla_safe` `head: true` count queries (`On-Leave`, `For Deactivation`, `Resigned`)
- `fetchDashboardHrcoBreakdown()` / `useDashboardHrcoBreakdown(enabled)` — queries `v_dashboard_hrco_breakdown` (`hrco, vacant, active, required, mfr`; `security_invoker = true`, `'Unassigned'` pinned last in-DB)
- `fetchDashboardAccountMfrBreakdown(accountNames)` / `useDashboardAccountMfrBreakdown(accountNames, enabled)` — queries `v_dashboard_account_mfr_breakdown` (`account, active, pipeline, vacancies, required, mfr`; `security_invoker = true`, ordered `mfr ASC` in-DB)
- `fetchDashboardApplicantFunnel()` / `useDashboardApplicantFunnel(enabled)` — runs 5 parallel `applicants` `{ count: 'exact', head: true }` count queries (`New`, `For Interview`, `Endorsed to Ops`, `Confirmed Onboard`, `Backout`) filtering `is_archived = false` & `suppressed_by_batch_id IS NULL`
- `useDashboardHrEmplocSummary(params, enabled)` — thin TanStack wrapper over `getWebHrEmplocSummary` (`hr_emploc.ts`) gated by `canViewHrEmploc`
- `DashboardDataError` — error class with `access_denied` / `retryable` kind discriminator
- `DashboardMetrics` type
- `DashboardOperationalAnalytics` type

`src/lib/queries/activity.ts` exports:
- `useRecentActivity({ groupId, accountId, limit })` — calls `fn_get_recent_activity` with 60-second `staleTime` and reactive scope filtering
- `RecentActivityItem` type

---

## 4. Page Structure (`/dashboard`)

`src/app/(dashboard)/dashboard/page.tsx` is an interactive `"use client"` executive command center with modern, streamlined components:

### 4.1 Top Command Header Bar
- **Left:** Breadcrumb (`ADMIN PANEL` → `Dashboard Overview`), title (`Command Center`), subtitle (`Cross-module operational overview for the OHMployee admin workspace`). Removed legacy `Live RPC Telemetry Connected` status badge.
- **Right Actions:**
  - Group Scope Selector (`ScopeDropdown`) dynamically populated across all organizational groups (`All Retail Groups`, `Group 1`, `Group 2`, `Group 3`, `Group 4`, `Group 5`, `MOSES HQ`).
  - Header triage and sync triggers removed: `CENCOM Triage` and `"Sync MIKA"` buttons removed from the header.

### 4.1.5 Dashboard Announcements Banner Strip & Urgent Acknowledgements
- **Placement:** Dedicated prominent card strip placed directly below the header bar and above the 4 KPI cards.
- **Components:**
  - `AnnouncementBannerStrip` (`src/components/dashboard/AnnouncementBannerStrip.tsx`): Displays active, non-expired announcements sorted with pinned items first. Features color-coded priority styling (`urgent`: red border/badge with AlertOctagon icon, `important`: amber border/badge with AlertTriangle icon, `info`: blue border/badge with Megaphone icon).
  - `CreateAnnouncementModal` (`src/components/dashboard/CreateAnnouncementModal.tsx`): Restricted to Super Admin & Head Admin via "+ New Announcement" button. Allows setting title, body, priority, pinned status, role targeting, and optional expiry date.
  - `UrgentAnnouncementModal` (`src/components/dashboard/UrgentAnnouncementModal.tsx`): Mandatory one-time acknowledgement modal for any active `urgent` announcements not yet acknowledged by the user (tracked in `public.announcement_acknowledgements`).
- **Database & Permissions Architecture (`20262606000180_fix_announcements_grants_and_creator_resolution.sql`)**:
  - **Explicit PostgREST Table Grants**: Explicitly granted `ALL` on `public.announcements` and `public.announcement_acknowledgements` to `authenticated` and `service_role`, plus `SELECT` on `announcements` to `anon`, resolving PostgREST error `42501: permission denied for table announcements`.
  - **Auto-Resolve Creator Trigger (`fn_announcements_resolve_creator`)**: Automatically resolves `created_by` from `public.users_profile` via `auth.uid()` (with fallback to Super Admin) if omitted or null, preventing FK / NOT NULL exceptions on client payload variations.
  - **Dedicated RPC & Direct Mutation Parity (`public.create_announcement`)**: High-reliability `SECURITY DEFINER` RPC validating `i_have_full_access()`, resolving caller profile ID, and creating the announcement row with atomic return. `createAnnouncement` client query executes RPC first with graceful fallback to direct PostgREST insert.
  - **Physical Column Contract (`users_profile.role`)**: Fixed PostgREST schema mismatch in `fetchActiveAnnouncements` (`author:users_profile!created_by(full_name, role)`), replacing nonexistent `role_name` with physical table column `role`.
- **Live Realtime:** Subscribes to Supabase Realtime channel `realtime:announcements` to reactively update the feed upon new posts or updates without full page reloads.
- **Push Notification Fanout:** Backed by database trigger `public.trg_announcement_notify()` which safely fans out notification items to `public.notifications` for all targeted roles, automatically dispatching In-App and Mobile Push Notifications. Notification dispatch is isolated inside exception-safe blocks so background fan-out warnings never abort announcement creation.

### 4.2 Top Executive KPI Grid (4 Responsive Module Cards)
Rendered in a 4-column responsive grid consuming shared `KpiCard` (`@/components/shared/KpiCard`) with direct routing links to primary modules:
1. **`Workforce Coverage`:** Fill rate % (`avgFillRatePct.toFixed(1)}%`), `"X of Y seats filled"` subtitle, prominent 10px (~8px inner) segmented 3-color progress bar (Active Plantilla, HR Emploc Pending, Open Vacancies) with legends, and `"Above 80% target"` / `"Below 80% target"` status pill. Clickable; routes to `/plantilla`.
2. **`Open Vacancies`:** Total open vacancy count, `"N unassigned to HRCO"` neutral badge (shown once), and footer direct link to Vacancy Hub. Clickable; routes to `/vacancy`.
3. **`Hiring Pipeline`:** Total pipeline count, `"Active Funnel"` badge, subtitle (`N HR Emploc · N applicants`), and monthly momentum footer (`This month: +hired · −separated`). Clickable; routes to `/hr-emploc`.
4. **`SLA Breaches`:** Total active breach count, `"Action required"` badge, subtitle (`Pending movements or vacancy SLA breaches`). Footer links and aging lines removed. Clickable; routes to `/cencom`.

### 4.3 Main 2-Column Asymmetric Command Workspace (12-Column Desktop Grid)
- **Left Column (8 Cols) — "Where is the gap?" Operational Card:**
  - Navigated via shared `SegmentedTabs` (`@/components/shared/SegmentedTabs`) with 3 tabs:
    - **Tab 1: `Group matrix` (Group Workforce Matrix):** Always displays **Group 1 to Group 5 by default, with MOSES HQ pinned below Group 5**. Groups with no active data display `—` (never hidden). MOSES HQ displays real values (2 active plantilla, 2 HR Emploc pending) derived from the global-to-CENCOM delta without modifying views or `cencom_scope`. Fill rate is `—` and SLA status is `Standby` (never "Critical"). Rows in `Critical` status receive a red row highlight (`bg-red-500/10 border-l-4 border-l-red-500`).
    - **Tab 2: `SLA breaches` (Active SLA Breaches):** Sourced live via `useDashboardSlaBreaches()`, showing Store/Unit, Category (`NeutralChip`), Scope owner, Aging, and Action link.
    - **Tab 3: `Under-staffed stores` (Under-Staffed Stores):** Sourced live via `useDashboardUnderstaffedStores()`, aggregating store vacancies with assigned HRCO and neutral vacancy counts.
- **Right Column (4 Cols) — "Needs your attention" Alert List:**
  - Compact card replacing legacy Card C and Card D. Displays 4 compact operational rows with direct actions:
    1. Critical group(s) alert (view matrix).
    2. Reconciled Pending approvals count with explicit spacing (`Includes N coverage & reliever count`), synced with the sidebar Approvals badge from `useRequestCategoryCounts()`.
    3. Under-staffed stores alert (inspect stores).
    4. Ghost employee records alert with `"Resolve Anomalies →"` linking to `/plantilla` (MIKA/Plantilla reconciliation; no sync trigger on Dashboard).

### 4.4 Full-Width Recent Activity Feed (`src/components/dashboard/RecentActivityFeed.tsx`)
- Full-width operational audit section mounted directly below the 12-column command workspace and above the telemetry footer.
- Max 8 entries (`limit: 8`), one compact line per entry with right-aligned relative timestamps (`timeAgo`).
- **Individual 1-by-1 Event Stream**: Operations affecting multiple employees or vacancies (e.g. bulk transfer to Plantilla or batch status updates) render as individual 1-by-1 operational activities per employee/record. Grouping into aggregated batches and expandable "sample subjects" disclosures are removed per operational specification.
- User Management approvals (Option A integration): `fn_get_recent_activity` unifies approved `public.account_requests` into the feed for Data Team roles (Encoder, Head Admin, Super Admin), exposing only `full_name` and the assigned `role_name` within a 30-day window. Null approvers render as `System:`. These events originate directly from `public.account_requests` and do NOT appear in the Audit Logs viewer (`/more?tab=audit_logs`). Non-Data Team roles (OM, HRCO, Recruitment, HR Personnel, Back Office) receive 0 User Management rows.
- Over-capacity vacancies: 12 vacancies in Groups 1 and 2 (created Oct 23 to 27) are classified as over-capacity vacancies because existing actual headcount already equals or exceeds required capacity (`actual >= required`), causing `normalizeSlotAuthorityMetrics` to clamp vacant slots to 0.
- Subject-first formatting (`src/lib/utils/activity_formatter.tsx`):
  - Every event is rendered as an individual, subject-first sentence: `"<Actor>: <Subject> [<no>] transferred to Plantilla [<account>]"`, `"<Actor>: updated status for <Subject> to <Status> [<account>]"`, `"<Actor>: marked separation for <Subject> [<account>]"`, `"<Actor>: opened vacancy for <Position> at <Store> [<account>]"`.
- Reactively scoped to `selectedGroupScope` (`p_group_id` for retail groups, `p_account_id` for Moses HQ).
- Footer `"View all →"` link to the Audit Logs modal gated strictly to Super Admin.

### 4.5 Security & Audit Telemetry Footer
- Replaced standalone Card E with a single high-contrast footer line:
  `"System healthy · N access events today · Audit logs →"` linking to `/more?tab=audit_logs` and consuming `metrics?.securityEventCount`.

### 4.5 MIKA Attendance & Biometric Import Modal (`src/components/more/MikaImportModal.tsx`)
- Accessible via More Dashboard -> Data Control & Batch Ingestion (`import_mika`).
- **Template Schema (14 Columns, "Store Name" Dropped)**:
  1. `Employee No.` (Required)
  2. `Fullname` (Required)
  3. `Account` (Required)
  4. `Position`
  5. `Birth Date`
  6. `Civil Status`
  7. `Address`
  8. `Contact No.`
  9. `Date Hired`
  10. `SSS`
  11. `PhilHealth`
  12. `Pag-IBIG`
  13. `TIN`
  14. `ATM No.`
- **Ingestion & Validation**:
  - Automatically maps 14 headers and ignores/skips `Store Name` without throwing errors on legacy files.
  - Cross-checks employee numbers against active Plantilla slots to isolate potential ghost employees and account mismatches.
- **Review Queue**:
  - Displays pending batches for Super Admin / Head Admin review.
  - Provides **Approve** and **Reject** action buttons calling `approveMikaImport` and `rejectMikaImport` respectively.
- **Import History**:
  - Displays actioned logs with status-aware color coding: `"Rejected"` status rendered in red (`bg-rose-100 text-rose-800 border border-rose-200`), `"Approved"` status rendered in green (`bg-emerald-100 text-emerald-800`).

---

## 5. Error Handling

`DashboardDataError` maps:
- PostgreSQL `42501` / "permission denied" / "not authorized" / "rls" → `access_denied`
- All other errors → `retryable`

`access_denied` renders a lock shield via `DataState kind="access_denied"`. `retryable` renders a warning card with a retry callback via `DataState kind="error"`.

---

## 6. Guardrails

- The dashboard page calls only the two approved RPCs plus live SLA breach / understaffed stores queries. All telemetry adheres to `COALESCE(is_archived, FALSE) = FALSE AND suppressed_by_batch_id IS NULL`.
- All filter parameters (if any) are blank on this page — the RPCs use `auth.uid()` scoping server-side.
- React Query keys: `["dashboard", "metrics"]` and `["dashboard", "operational-analytics"]`.
- Cache invalidation is wired from `useExecuteBulkArchive` and `useRollbackArchiveBatch` to immediately reflect zeroed state on QA Reset and full restoration on Rollback.

---

## 7. Archival & QA Reset Governance
- `fn_dashboard_metrics` filters `sla_breach_logs`, `possible_ghost_employees`, `hr_emploc`, `vacancies`, and all 11 request queues by `COALESCE(is_archived, FALSE) = FALSE AND suppressed_by_batch_id IS NULL` (preserving Account Sign-Ups).
- `fn_dashboard_operational_analytics` filters applicants, hr_emploc, and separation logs by `COALESCE(is_archived, FALSE) = FALSE AND suppressed_by_batch_id IS NULL`.
- All metrics correctly drop to 0 post QA Reset and restore atomically upon 72-hour batch rollback.

---

## 8. Plantilla Source of Truth & Percentage Alignment (`ohm#d2c8m9p4` — 2026-11-14)
- **Dashboard Fill Rate Percentage Normalized**:
  - Eliminated the double `* 100` multiplication on `avgFillRate` (where backend RPC already returns percentage e.g. `93.5`).
  - Derived Card 1 (`Workforce Coverage`) fill rate directly from `(totalActivePlantilla / totalScopedDemand) * 100`, guaranteeing 100% mathematical cohesion with the subtitle `${totalActivePlantilla} of ${totalScopedDemand} seats filled` and the segmented progress bar.
- **Plantilla as Authoritative Source of Truth**:
  - In `src/lib/queries/cencom.ts`, `fetchCencomGroupAllocationKpi` and `fetchCencomAllocationKpi` query `plantilla` (active headcount) and `plantilla_slots` (non-closed slots), mapped by account to CENCOM group.
  - The Dashboard Group Matrix (`displayedGroupRows`), which derives from `useCencomGroupKpi()`, automatically reflects these authoritative Plantilla-derived figures.

---

## 9. Ecosystem Dashboard View Parity & Cascade Recovery (`ohm#fix-migration-127-dashboard-views` — 2026-11-20)
- **Context**: When migration `20262606000096` executed `DROP VIEW IF EXISTS public.v_plantilla_safe CASCADE;`, PostgreSQL automatically cascaded the drop to all dependent views (`v_dashboard_account_breakdown`, `v_dashboard_account_mfr_breakdown`, and `v_dashboard_hrco_breakdown`).
- **Remediation**: In `supabase/migrations/20262606000127_security_hardening_rls_rpcs_views.sql`, Section 4 now explicitly recreates all 3 dashboard views `WITH (security_invoker = true)` before altering view parameters. This permanently prevents relation missing errors (`SQLSTATE 42P01`) on remote production deployments and guarantees full mobile/web operational telemetry continuity.

---

## 10. Web Data Team Dashboard Refactor Phase 1 (`ohm#web-data-team-dashboard-refactor` — 2026-12-02)

**Status: COMPLETE — WEB FRONTEND ONLY, ZERO MIGRATIONS.**

Decomposed `src/app/(dashboard)/dashboard/page.tsx` from a 945-line single-role monolith into a thin role-routed orchestrator (`isOwner`, `hasFullAccess`, `isEncoder` via `src/lib/rbac.ts`), keeping `AnnouncementBannerStrip` (Realtime) and mandatory `UrgentAnnouncementModal` mounted at the shell top across all roles:

1. **Super Admin (`variant="super_admin"`) & Head Admin (`variant="head_admin"`) Unified Executive Cockpit (`src/components/dashboard/data_team/`):**
   - `DataTeamExecutiveDashboard.tsx`: 2-tab executive cockpit (`Enterprise Overview` and `Governance & Security` for SA / `Executive Approvals` for HA), scoped `ScopeDropdown` (fixing real UUID `groupId`/`accountId` pass-through to `fn_dashboard_metrics` & `fn_dashboard_operational_analytics`), full-width `RecentActivityFeed`, and repaired `/more?tab=audit&open=audit_logs` footer link (SA-only).
   - `ExecutiveTriageDeck.tsx`: Elevated fire-alarm triage alert cards (`min-h-12`) for Ghost Employee Cases, Pending Approvals (with sign-up count), and Active SLA Breaches (or healthy collapse banner when zero issues).
   - `ExecutiveHeroCard.tsx`: Navy MFR hero card (`tabular-nums`) with Zero-Quota Standby Guard (`N/A` + `Standby / No Active Quota`), 3-segment fill bar, 4-pillar module strip, and compressed workforce pressure pills (`90+d SLA Risk`, `Attrition`, `On Leave`, `For Deac`).
   - `ExecutiveOverviewTab.tsx`: Group Allocation Matrix (Group 1–5 + pinned `MOSES HQ` as `Standby`, `Active Groups / All` toggle, **Option A ADR-001 Web/CENCOM MFR Scale** via `evaluateGroupMfrStatus`: `>= 100%` `Healthy`, `95%–99.9%` `At Risk`, `< 95%` `Critical` — resolving Group 2's false-red highlight at `98.8%`), plus inline `SLA Breaches` & `Under-Staffed Stores` tabs, **Critical Store Deficits (Top 5)** (`v_dashboard_store_aging`), and **Workforce Dynamics & Pressure** 2×2 grid.
   - `ExecutiveGovernanceTab.tsx`: SA-only `"Sync MIKA"` card (`/more?tab=data_control&subtab=batch_imports&import=mika`) & SA-only Security/Audit + RBAC shortcuts, alongside shared Executive Request Center (`/approvals` + quick queue pills), Account Access Approvals (`/approvals?tab=account_requests` + `/users`), and Ghost Employee Hygiene (`/more?tab=data_control&subtab=operations&tool=ghost_detection`).

2. **Encoder Data Operations Workspace (`EncoderDashboardView.tsx`):**
   - Focused on `Active Plantilla`, `Open Vacancies`, `Headcount Quota`, and `90+d Aging Vacancies` KPIs, Data Team Workload cards (`VCODE Minting & New Stores` → `/approvals?tab=new_stores`, `Plantilla Slot Management` → `/plantilla`, `Master-Data & Positions` → `/approvals?tab=position_requests` + Account Positions catalog), **Vacancy Fulfillment SLA & Aging Watch** (`v_dashboard_aging_vacancies` + Under-Staffed Stores), Data Hygiene & Batch Ingestion shortcuts, and Data Hygiene Summary.
   - Explicitly purged tactical Move-to-Plantilla, Backoffice Deactivation, Ops HR Emploc Correction Review, and SA-only MIKA/Audit/RBAC panels.

3. **Non-Data-Team Roles Preserved (`LegacyCommandCenterView.tsx`):**
   - `OM`, `TL`, `ATL`, `HRCO`, `Recruitment`, `HR Personnel`, `Backoffice`, and `Viewer` continue rendering the existing Command Center untouched (with Option A Group Matrix badges and repaired `/more?tab=audit&open=audit_logs` footer link) pending Web Phases 2–3.

4. **Bug Fix (`RecentActivityFeed.tsx`):**
   - Fixed SA `"View all"` link from `/more?tab=audit_logs` to `/more?tab=audit&open=audit_logs`.

---

## 11. Web Operations & Recruitment Dashboard Refactor Phase 2 (`ohm#web-ops-recruitment-dashboard-refactor` — 2026-12-02)

**Status: COMPLETE — WEB FRONTEND ONLY, ZERO MIGRATIONS.**

Extended role routing in `src/app/(dashboard)/dashboard/page.tsx` via `isOpsTeam` (`OM`, `TL`, `ATL`, `HRCO`) and `AppRole.RECRUITMENT`, leaving Phase 1 Data Team views untouched and keeping `LegacyCommandCenterView` as fallback for Phase 3 (`Backoffice`, `HR Personnel`, `Viewer`):

1. **Operations Command Center (`src/components/dashboard/operations/` — `OM`, `TL`, `ATL`, `HRCO`):**
   - `OperationsDashboardView.tsx`: Dynamic role badge (`OPS MANAGER`, `TEAM LEAD`, `ASST TEAM LEAD` teal vs `HR COORDINATOR` info pill), assigned account count scope indicator, conditional `ScopeDropdown` (hidden for `HRCO` or non-CENCOM roles), 3-tab `SegmentedTabs`, 4 shared `Modal` drill-downs (single HRCO details, All HRCOs, All SLA Aging Stores, Stores Below Staffing Target `< 100%`), and scoped `RecentActivityFeed`.
   - `OperationsTriageDeck.tsx`: Dynamic header (`Field Operations Triage` vs `HRCO Action Deck`), healthy-state collapse banner, and 4 action tiles: **Correction Reviews** (`/hr-emploc?queue=correction`), **Endorsed Candidates** (`/vacancy?tab=pipeline`), **Unassigned Store Vacancies** (*OM/TL/ATL only — hidden for HRCO*, jumps to Tab 1 `Unassigned`), and **Aging Store Vacancies (`30+d`)** (jumps to Tab 2 `SLA Aging`).
   - `OperationsHeroCard.tsx`: Navy MFR hero (`tabular-nums`, Zero-Quota Standby Guard `N/A / No Required HC`, Option A thresholds `>= 100%` `Healthy`, `95–99.9%` `At Risk`, `< 95%` `Critical`), clickable 7-day SVG sparkline (`7-Day Trend →`), 3-segment fill bar, 4-pillar strip, and 4 interactive Coverage Risk Pills (`Critical Stores <95%`, `Open Vacancies`, `SLA Risk >30d`, `On Leave` → `/plantilla?status=on_leave`).
   - `OperationsHrcoMatrixTab.tsx`, `OperationsSlaAgingTab.tsx`, `OperationsTrendTab.tsx`: `HRCO Matrix` / `My Requisition Queue` (`All / At Risk / Unassigned` filters, red Unassigned highlight row, `PercentageBar scale="mfr"`), `SLA Aging (Top 5 Stores)` (with `/cencom?tab=target_deployment` link strictly gated to `canViewCencom`), and inline SVG `MFR Trend (This Week)` + 2×2 Coverage Risk Definitions.

2. **Recruitment Pipeline Cockpit (`src/components/dashboard/recruitment/RecruitmentDashboardView.tsx` — `Recruitment`):**
   - Strict RBAC isolation: executes only applicant funnel counts (`useDashboardApplicantFunnel`), metrics, and `v_dashboard_aging_vacancies`; renders zero `/plantilla`, `/hr-emploc`, `/cencom`, `/approvals`, `/reports`, or `/more` links — all navigation routes cleanly to `/vacancy` tabs (`?tab=open`, `?tab=pipeline`, `?tab=hired`, `?tab=failed_backout`, `?search=<vcode>`).
   - Displays 4 Pipeline Stage cards (`New Applicants to Screen`, `Scheduled for Interview`, `Endorsed to Operations`, `Retention Dropouts`), 4 `KpiCard` totals (`Active Pipeline`, `Interviews`, `Endorsed`, `Backouts`), **Funnel Velocity & Sourcing Health** (`Conversion Rate`, `Open Store Demand`, `Confirmed Hires`), **Open Sourcing Demand & 30+d Aging Watch**, **Recruitment SLA Health** (`Source to Interview SLA`, `Interview to Endorsement SLA`, `Backout Control`), and scoped `RecentActivityFeed`.

---

## 12. Web Backoffice, HR Personnel & Executive Viewer Dashboard Refactor Phase 3 (`ohm#web-backoffice-hr-viewer-dashboard-refactor` — 2026-12-02)

**Status: COMPLETE — WEB FRONTEND ONLY, ZERO MIGRATIONS. 11/11 ROLE PARITY COMPLETE.**

Completed role routing in `src/app/(dashboard)/dashboard/page.tsx` for `AppRole.BACKOFFICE_PERSONNEL`, `AppRole.HR_PERSONNEL`, and `AppRole.VIEWER` (preserving `LegacyCommandCenterView` as defensive fallback):

1. **Backoffice Separation Cockpit (`src/components/dashboard/backoffice/BackofficeDashboardView.tsx` — `BACKOFFICE_PERSONNEL`):**
   - Strictly routes to `/approvals?tab=deactivations` (zero `/plantilla`, `/cencom`, or `/reports` links per RBAC).
   - Displays 3 Deactivation Queue cards (`Pending Deactivations`, `Tagged for Deactivation`, `Batch Separation Operations`), 4 KPIs (`Pending Deac`, `For Deac`, `Resigned` via `useDashboardWorkforceDynamics().resignedCount`, `Attrition Rate`), **Separation & Turnover Health** (`Active Plantilla`, `On Leave`, `Deac Pressure`), **Offboarding SLA**, and scoped `RecentActivityFeed`.

2. **HR Personnel Onboarding Workspace (`src/components/dashboard/hr_personnel/HrPersonnelDashboardView.tsx` — `HR_PERSONNEL`):**
   - Strictly routes into `/hr-emploc?queue=<pending|for_emploc|correction|review|deployed>` (zero `/plantilla`, `/approvals`, `/cencom`, or `/reports` links per RBAC).
   - Displays 3 Intake Action cards (`Pending Assignments`, `Ready for Baseline`, `Deficiencies Flagged`), 4 KPIs (`Pending`, `Ready / For Emploc`, informational `Active Baseline`, `Flagged`), **Processing Throughput & Queue Breakdown**, **Onboarding SLA** (`HR Emploc Processing SLA`, `Handoff Readiness Rate`), and scoped `RecentActivityFeed`.

3. **Executive Viewer Observation Deck (`src/components/dashboard/viewer/ViewerDashboardView.tsx` — `VIEWER`):**
   - Pure **READ-ONLY** observation deck with zero task/action cards, zero write actions, and zero `/hr-emploc`, `/approvals`, `/more`, `/users`, or `/rbac` links.
   - Displays read-only `ScopeDropdown`, 4 KPI cards (`Global MFR` with `Standby (N/A)` zero-quota guard, `Active Workforce`, `Open Staffing`, `Pipeline`), **Group 1 – 5 Operations Matrix & MFR** table (`GROUP`, `ACT`, `VAC`, `HR`, `REQ`, `MFR`, Option A `StatusBadge`), **Workforce Stability** (`Attrition Rate`, `Visible Accounts`, `Coverage`, plus read-only `/cencom` & `/reports` links), and **Operational SLA Summary** (`Vacancy Fulfillment`, `Applicant Movement`, `Plantilla Stability`).

---

## 13. Recent Activity RPC Early-Stop & SA/HA Dashboard Top Bar Polish (`ohm#web-dashboard-activity-header-polish` — 2026-12-03)

**Status: COMPLETE — PUSHED TO STAGING (`qqiiznmqxfoamqytjica`), MIRRORED TO MOBILE.**

1. **`fn_get_recent_activity` Early-Stop Optimization (`20262701000052_optimize_fn_get_recent_activity_early_stop.sql`):**
   - Added immutable partial index `idx_audit_logs_recent_activity_feed` on `public.audit_logs ("timestamp" DESC, id DESC)` covering allow-listed modules/actions and meaningful `status`/`hr_status` `UPDATE` transitions.
   - Surgically updated `public.fn_get_recent_activity` (from `20261111000003`) to apply the matching partial-index predicate and push `ORDER BY al.timestamp DESC, al.id DESC LIMIT LEAST(v_limit * 10, 250)` inside `audit_events` plus `ORDER BY ar.approved_at DESC, ar.id DESC LIMIT v_limit` inside `account_request_events` before `UNION ALL` + dedup, eliminating full 30-day backward TOAST scans hitting `authenticated`'s `statement_timeout = 8s` (Staging `audit_events` scan improved from `4,218.784 ms` / `86,870` buffers to `76.618 ms` / `388` buffers).
2. **Activity Query Error Visibility & Retry (`src/lib/queries/activity.ts`, `src/components/dashboard/RecentActivityFeed.tsx`):**
   - Removed silent `return []` catch in `fetchRecentActivity()`; errors now log `[PostgREST Schema Error] fn_get_recent_activity:` and throw with `retry: 2`, surfacing an inline `Retry` button inside `RecentActivityFeed`.
3. **Compact Empty Announcements & SA/HA Top Bar (`AnnouncementBannerStrip.tsx`, `DataTeamExecutiveDashboard.tsx`, `src/app/(dashboard)/dashboard/page.tsx`):**
   - When `announcements.length === 0`, `AnnouncementBannerStrip` omits the left `Announcements` title, loading box, and dashed empty-state card, rendering only `leadingControl` + `+ New Announcement` (or `null` when both are absent).
   - Removed the redundant Command Center `<header>` card (`displayName • Global Access / Command Center SUPER ADMIN` / `HEAD ADMIN`) in `DataTeamExecutiveDashboard.tsx` and moved SA/HA `ScopeDropdown` into `AnnouncementBannerStrip`'s `leadingControl` slot in `dashboard/page.tsx`.
4. **Theme-Aware MFR Hero Cards (`ohm#web-dashboard-hero-light-theme-tokens` — 2026-12-03):**
   - Replaced hardcoded dark-navy gradient (`from-[#0E2C5C] to-[#0A2349] text-white`) in `ExecutiveHeroCard.tsx` and `OperationsHeroCard.tsx` with semantic Web design tokens (`bg-surface-card`, `border-border-default`, `bg-surface-muted/60`, `text-text-primary`, `StatusBadge`, and light/dark semantic pills) so the hero cards render natively in Light Mode and Obsidian Dark Mode.
