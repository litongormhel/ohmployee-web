-- Migration: 20262701000156_add_mika_payroll_to_team_performance_detail.sql
-- Created: 2026-12-19T03:18:25.262Z
-- Description: Append mika_issue and payroll_issue UNION ALL branches to public.fn_team_performance_detail
-- Notes:
--   - Surgical diff based verbatim on public.fn_team_performance_detail from
--     20262606000162_fix_reports_operational_and_data_integrity.sql (lines 1411-1515).
--   - Preserves exact signature (p_group_id uuid DEFAULT NULL, p_account_id uuid DEFAULT NULL),
--     12-column RETURNS TABLE contract, base_accounts RBAC scoping, and REVOKE/GRANT permissions.
--   - Matches fn_team_performance_summary predicates from 20262701000155_add_mika_payroll_to_team_performance.sql:
--       mika_issue    : possible_ghost_employees joined via UPPER(TRIM(account_name)) = UPPER(TRIM(account)),
--                       status IN ('Under Investigation', 'For Encoding', 'Confirmed Ghost', 'For Termination'),
--                       COALESCE(is_archived, false) = false AND archived_at IS NULL.
--                       Uses verified physical columns full_name, employee_no, ghost_type, store_name, vcode, created_at.
--       payroll_issue : payroll_review_items joined via assigned_account_id, status <> 'Closed'.
--                       Uses verified physical columns finding_type, status, payroll_full_name,
--                       plantilla_full_name, employee_number, created_at (table has no store_name or employee_name).

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_team_performance_detail(
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
RETURNS TABLE (
  account_id     uuid,
  account_name   text,
  group_id       uuid,
  group_name     text,
  hrco_name      text,
  issue_category text,
  issue_label    text,
  issue_detail   text,
  days_impacted  int,
  store_name     text,
  employee_name  text,
  vcode          text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authenticated access required';
  END IF;

  RETURN QUERY
  WITH
  base_accounts AS (
    SELECT
      a.id           AS acct_id,
      a.account_name AS acct_name,
      g.id           AS grp_id,
      g.group_name   AS grp_name,
      (
        SELECT up.full_name FROM users_profile up
        WHERE up.id = a.hrco_user_id LIMIT 1
      ) AS hrco
    FROM accounts a
    JOIN groups g ON g.id = a.group_id
    WHERE
      (p_group_id   IS NULL OR g.id = p_group_id)
      AND (p_account_id IS NULL OR a.id = p_account_id)
      AND (
        i_have_full_access()
        OR a.account_name = ANY(get_my_allowed_accounts())
      )
  ),

  aged_issues AS (
    SELECT
      ba.acct_id,
      ba.acct_name,
      ba.grp_id,
      ba.grp_name,
      ba.hrco,
      'aged_vacancy'::text                    AS cat,
      'Aged Vacancy'::text                    AS lbl,
      'Open vacancy older than 30 days'::text AS dtl,
      (CURRENT_DATE - COALESCE(v.vacant_date, v.created_at)::date)::int AS days,
      COALESCE(v.store_name, v.account)::text AS store,
      NULL::text                              AS emp,
      v.vcode::text                           AS vc
    FROM vacancies v
    JOIN base_accounts ba ON ba.acct_id = v.account_id
    WHERE v.status = 'Open'
      AND v.deleted_at IS NULL
      AND v.archived_at IS NULL
      AND COALESCE(v.vacant_date, v.created_at)::date < CURRENT_DATE - INTERVAL '30 days'
  ),

  late_hr_issues AS (
    SELECT
      ba.acct_id,
      ba.acct_name,
      ba.grp_id,
      ba.grp_name,
      ba.hrco,
      'late_hr'::text                                                   AS cat,
      'Late HR Update'::text                                            AS lbl,
      'Separation recorded more than 7 days after effective date'::text AS dtl,
      (p.updated_at::date - COALESCE(p.date_of_separation, p.deactivated_at::date))::int AS days,
      COALESCE(p.store_name, '')::text                                  AS store,
      COALESCE(p.employee_name, '')::text                               AS emp,
      NULL::text                                                        AS vc
    FROM plantilla p
    JOIN base_accounts ba ON ba.acct_id = p.account_id
    WHERE COALESCE(p.date_of_separation, p.deactivated_at::date) IS NOT NULL
      AND p.is_deleted = false
      AND (p.updated_at::date - COALESCE(p.date_of_separation, p.deactivated_at::date)) > 7
  ),

  mika_issues AS (
    SELECT
      ba.acct_id,
      ba.acct_name,
      ba.grp_id,
      ba.grp_name,
      ba.hrco,
      'mika_issue'::text                                                     AS cat,
      'MIKA Ghost Detection'::text                                           AS lbl,
      CONCAT_WS(' — ', NULLIF(TRIM(pge.ghost_type), ''), NULLIF(TRIM(pge.status), ''))::text AS dtl,
      GREATEST(0, (CURRENT_DATE - pge.created_at::date))::int                AS days,
      COALESCE(NULLIF(TRIM(pge.store_name), ''), '—')::text                  AS store,
      COALESCE(NULLIF(TRIM(pge.full_name), ''), NULLIF(TRIM(pge.employee_no), ''), '—')::text AS emp,
      pge.vcode::text                                                        AS vc
    FROM public.possible_ghost_employees pge
    JOIN base_accounts ba
      ON UPPER(TRIM(ba.acct_name)) = UPPER(TRIM(pge.account))
    WHERE pge.status IN ('Under Investigation', 'For Encoding', 'Confirmed Ghost', 'For Termination')
      AND COALESCE(pge.is_archived, false) = false
      AND pge.archived_at IS NULL
  ),

  payroll_issues AS (
    SELECT
      ba.acct_id,
      ba.acct_name,
      ba.grp_id,
      ba.grp_name,
      ba.hrco,
      'payroll_issue'::text                                                  AS cat,
      'Payroll Review'::text                                                 AS lbl,
      CONCAT_WS(' — ', NULLIF(TRIM(pri.finding_type), ''), NULLIF(TRIM(pri.status), ''))::text AS dtl,
      GREATEST(0, (CURRENT_DATE - pri.created_at::date))::int                AS days,
      '—'::text                                                              AS store,
      COALESCE(NULLIF(TRIM(pri.payroll_full_name), ''), NULLIF(TRIM(pri.plantilla_full_name), ''), NULLIF(TRIM(pri.employee_number), ''), '—')::text AS emp,
      NULL::text                                                             AS vc
    FROM public.payroll_review_items pri
    JOIN base_accounts ba ON ba.acct_id = pri.assigned_account_id
    WHERE pri.status <> 'Closed'
  )

  SELECT acct_id, acct_name, grp_id, grp_name, hrco, cat, lbl, dtl, days, store, emp, vc
  FROM aged_issues
  UNION ALL
  SELECT acct_id, acct_name, grp_id, grp_name, hrco, cat, lbl, dtl, days, store, emp, vc
  FROM late_hr_issues
  UNION ALL
  SELECT acct_id, acct_name, grp_id, grp_name, hrco, cat, lbl, dtl, days, store, emp, vc
  FROM mika_issues
  UNION ALL
  SELECT acct_id, acct_name, grp_id, grp_name, hrco, cat, lbl, dtl, days, store, emp, vc
  FROM payroll_issues
  ORDER BY acct_name, cat, days DESC NULLS LAST;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_team_performance_detail(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_team_performance_detail(uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.fn_team_performance_detail(uuid, uuid) TO authenticated;

COMMIT;
