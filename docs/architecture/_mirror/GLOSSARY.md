# OHMployee Domain Glossary

> **Source of Truth:** `D:\Projects\OHMployee\docs\architecture\GLOSSARY.md`
> **Web Mirror:** `D:\Projects\ohmployee-web\docs\architecture\_mirror\GLOSSARY.md` (do not edit the mirror directly)

---

## 1. Plantilla (Slot-First Architecture)
- **Plantilla (`plantilla`)**: The authorized headcount and active personnel roster. Active deployed occupants are strictly filtered by `plantilla.status = 'Active'`.
- **Plantilla Slots (`plantilla_slots`)**: Physical headcount slots under a store `VCODE` (with sequential `slot_ordinal`s `1..N`). Position identity (`position_id`, `position_name_snapshot`) and lifecycle state (`slot_status`: `open`, `hr_processing`, `occupied`, `pipeline`, `closed`, `hc_reduced`) live on the slot. Only `fn_set_slot_status` may mutate `plantilla_slots.slot_status`.
- **Plantilla Store Links (`plantilla_store_links`)**: Junction table linking a `plantilla` record to one or more stores (stationary $1/1$ or roving $1/N$ fractional headcount share).
- **VCode (`VCODE`)**: Permanent, unique store identifier within an account (`1 Store = 1 VCODE`). Generating duplicate VCodes for an existing store is hard-blocked.
- **Headcount Requests (`headcount_requests`)**: Formal requests to add or expand headcount. Expanding an existing store's VCode routes to in-place quota revision (`revise_vcode_headcount_quota`), never new store creation.
- **Module Owner:** Plantilla (`01_plantilla.md`, `00_core_invariants.md`).

## 2. Vacancy & Attrition Routing
- **Vacancies (`vacancies`)**: Open or pipeline requisitions tied to a store `VCODE` and `plantilla_slots`.
- **Separation Routing (`pending` status)**: When an active employee is tagged Inactive (Resigned, AWOL, Terminated, Endo, Backout), `hired_count` drops immediately and the linked slot/vacancy reopens or routes to `pending` separation/replacement review rather than silently vanishing.
- **Has Reliever (`has_reliever`)**: Boolean flag indicating whether a separating/absent employee has an assigned reliever covering the post during transition.
- **Module Owner:** Vacancy (`02_vacancy.md`).

## 3. HR Emploc & Onboarding
- **HR Emploc (`hr_emploc`)**: The HR Employee Locator and onboarding/separation staging table. Candidates undergoing onboarding sit in `plantilla_slots.slot_status = 'hr_processing'` until finalized into `plantilla` (`move_to_plantilla`).
- **Correction Attachments**: Supporting documents attached to `hr_emploc` records to justify or audit data corrections, backouts (`tag_backout`), or status transitions.
- **Onboarding vs. Separation Lifecycle**: Onboarding transitions a candidate from `applicants` / `vacancies` → `hr_processing` → `plantilla` (`Active`); separation transitions an active employee → Inactive (`Resigned`/`AWOL`/`Terminated`/`Endo`/`Backout`), releasing the `plantilla_slots` row in the same transaction.
- **Module Owner:** HR Emploc (`03_hr_emploc.md`).

## 4. Roving, Coverage Groups & Relievers
- **Roving Deployment**: An employee or requisition assigned across $N \ge 2$ distinct stores, splitting headcount fractionally ($1/N$ per store).
- **Coverage Groups (`coverage_groups`, `coverage_group_stores`, `CGCODE`)**: Permanent account-unique overlay (`coverage_code`) automatically provisioned whenever a roving deployment spans $N \ge 2$ stores. Individual store `VCODE`s are never deleted or mutated; dissolved groups retire their `CGCODE` (`archived_at = now()`).
- **Relievers**: Temporary or floating personnel assigned to cover an open/vacant/absent post (`has_reliever`) without permanently occupying the primary slot.
- **Module Owner:** Plantilla & Approvals/Requisitions (`01_plantilla.md`, `04_approvals_requisitions.md`).

## 5. CenCom & Feature Plan
- **CenCom (Central Command)**: Executive/operations command dashboard for store health, compliance, and workforce metrics.
- **Store Master (`stores`)**: Canonical store registry keyed by `VCODE` (includes `area_city`, `area_province`, account, and headcount quota).
- **Feature Plan Master Rates**: Configured rate/billing/allowance master tables governing store and position economics.
- **PDCA Penalties**: Plan-Do-Check-Act operational/compliance penalty tracking tied to store audits and performance metrics.
- **Module Owner:** Dashboard & CenCom (`06_dashboard_cencom.md`).

## 6. Data Control & Audits
- **MIKA Cross-Check**: Biometrics/attendance cross-check against `plantilla` and `hr_emploc` to detect ghost employees or unrecorded separations.
- **Payroll Check**: Reconciliation of payroll rosters against active `plantilla` and `vacancies` to prevent over-billing or unapproved headcount payouts.
- **Store Audits**: Periodic field/data audits verifying physical store headcount, schedule compliance, and `VCODE` parity.
- **Module Owner:** More / Data Control (`05_more_module.md`).

## 7. Roles & Governance
- **Ops (Operations)**: `OM` (Operations Manager), `TL` (Team Leader), `ATL` (Area Team Leader), and `HRCO` (HR Coordinator).
- **Data Team**: `SA` (Super Admin), `HA` (Head Admin), and `Encoder` (Data Encoder).
- **RBAC Permissions**: Role-based access control enforced via Supabase RLS, `user_scopes`, and `row_capabilities`.
- **OHMni AI Attribution**: All AI-assisted commits, governance rules, and architectural artifacts in OHMployee are attributed to **Ohm**.
