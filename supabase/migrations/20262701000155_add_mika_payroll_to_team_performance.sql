-- Migration: 20262701000155_add_mika_payroll_to_team_performance.sql
-- Created: 2026-12-19T03:12:14.305Z
-- Description: Update fn_team_performance_summary to 100-point weighted KPI (45% MFR / 15% Aged Vacancies / 15% Late HR / 15% MIKA / 10% Payroll)
-- Notes:
--   - Surgical diff on public.fn_team_performance_summary based verbatim on 20262701000154_fix_team_performance_om_lookup.sql.
--   - mika_issues counts active/flagged public.possible_ghost_employees rows per account:
--       possible_ghost_employees_status_check allows:
--         'Under Investigation', 'For Encoding', 'Cleared', 'Confirmed Ghost', 'For Termination', 'Resolved', 'Archived'.
--       Excludes terminal benign/closed statuses ('Cleared', 'Resolved', 'Archived') and archived flags (is_archived / archived_at).
--       Matches possible_ghost_employees.account (text) to accounts.account_name via UPPER(TRIM(...)) (0 unmatched / 0 duplicate names on Staging).
--   - payroll_issues counts unresolved public.payroll_review_items rows per assigned_account_id:
--       payroll_review_items_status_check allows:
--         'Pending Ops Review', 'Ops Commented', 'Needs Fixing', 'Confirmed Correct', 'Not My Scope', 'Closed'.
--       Excludes 'Closed' (matches close_payroll_review_item / PayrollReviewCenterModal unresolved lifecycle).
--   - Appends 'mika_issues' and 'payroll_issues' to leaderboard JSON objects while keeping all existing keys unchanged.

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_team_performance_summary(
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authenticated access required';
  END IF;

  WITH
  base_accounts AS (
    SELECT
      a.id           AS account_id,
      a.account_name,
      g.id           AS group_id,
      g.group_name,
      (
        SELECT NULLIF(string_agg(DISTINCT up.full_name, ', ' ORDER BY up.full_name), '')
        FROM public.users_profile up
        JOIN public.user_scopes us ON us.user_id = up.id
        WHERE up.role = 'Operations Manager'
          AND up.is_active = true
          AND us.is_active = true
          AND (
            us.account_id = a.id
            OR (us.account_id IS NULL AND us.group_id = g.id)
          )
      ) AS hrco_name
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

  actual_hc AS (
    SELECT account_id, COUNT(*) AS hc
    FROM plantilla
    WHERE status IN ('Active', 'On Leave')
      AND is_deleted = false
      AND account_id IN (SELECT account_id FROM base_accounts)
    GROUP BY account_id
  ),

  vacant_hc AS (
    SELECT account_id, COUNT(*) AS hc
    FROM vacancies
    WHERE status = 'Open'
      AND deleted_at IS NULL
      AND archived_at IS NULL
      AND account_id IN (SELECT account_id FROM base_accounts)
    GROUP BY account_id
  ),

  aged_vac AS (
    SELECT account_id, COUNT(*) AS cnt
    FROM vacancies
    WHERE status = 'Open'
      AND deleted_at IS NULL
      AND archived_at IS NULL
      AND COALESCE(vacant_date, created_at)::date < CURRENT_DATE - INTERVAL '30 days'
      AND account_id IN (SELECT account_id FROM base_accounts)
    GROUP BY account_id
  ),

  late_hr AS (
    SELECT account_id, COUNT(*) AS cnt
    FROM plantilla
    WHERE COALESCE(date_of_separation, deactivated_at::date) IS NOT NULL
      AND is_deleted = false
      AND (updated_at::date - COALESCE(date_of_separation, deactivated_at::date)) > 7
      AND account_id IN (SELECT account_id FROM base_accounts)
    GROUP BY account_id
  ),

  mika_issues AS (
    SELECT a.id AS account_id, COUNT(*) AS cnt
    FROM public.possible_ghost_employees pge
    JOIN public.accounts a
      ON UPPER(TRIM(a.account_name)) = UPPER(TRIM(pge.account))
    WHERE pge.status IN ('Under Investigation', 'For Encoding', 'Confirmed Ghost', 'For Termination')
      AND COALESCE(pge.is_archived, false) = false
      AND pge.archived_at IS NULL
      AND a.id IN (SELECT account_id FROM base_accounts)
    GROUP BY a.id
  ),

  payroll_issues AS (
    SELECT assigned_account_id AS account_id, COUNT(*) AS cnt
    FROM public.payroll_review_items
    WHERE status <> 'Closed'
      AND assigned_account_id IN (SELECT account_id FROM base_accounts)
    GROUP BY assigned_account_id
  ),

  metrics AS (
    SELECT
      ba.account_id,
      ba.account_name,
      ba.group_id,
      ba.group_name,
      ba.hrco_name,
      COALESCE(ah.hc, 0)   AS actual_hc,
      COALESCE(vh.hc, 0)   AS vacant_hc,
      (COALESCE(ah.hc, 0) + COALESCE(vh.hc, 0)) AS required_hc,
      COALESCE(av.cnt, 0)  AS aged_vacancies,
      COALESCE(lh.cnt, 0)  AS late_hr_updates,
      COALESCE(mi.cnt, 0)  AS mika_issues,
      COALESCE(pi.cnt, 0)  AS payroll_issues,
      CASE
        WHEN (COALESCE(ah.hc, 0) + COALESCE(vh.hc, 0)) = 0 THEN 1.0
        ELSE ROUND(COALESCE(ah.hc, 0)::numeric / (COALESCE(ah.hc, 0) + COALESCE(vh.hc, 0)), 4)
      END AS mfr,
      GREATEST(0.0, LEAST(100.0,
        ROUND(
          (
            CASE
              WHEN (COALESCE(ah.hc, 0) + COALESCE(vh.hc, 0)) = 0 THEN 1.0
              ELSE COALESCE(ah.hc, 0)::numeric / (COALESCE(ah.hc, 0) + COALESCE(vh.hc, 0))
            END * 45
          )
          + (GREATEST(0, 10 - COALESCE(av.cnt, 0))::numeric / 10 * 15)
          + (GREATEST(0, 10 - COALESCE(lh.cnt, 0))::numeric / 10 * 15)
          + (GREATEST(0, 5 - COALESCE(mi.cnt, 0))::numeric / 5 * 15)
          + (GREATEST(0, 5 - COALESCE(pi.cnt, 0))::numeric / 5 * 10),
          1
        )
      )) AS score
    FROM base_accounts ba
    LEFT JOIN actual_hc      ah ON ah.account_id = ba.account_id
    LEFT JOIN vacant_hc      vh ON vh.account_id = ba.account_id
    LEFT JOIN aged_vac       av ON av.account_id = ba.account_id
    LEFT JOIN late_hr        lh ON lh.account_id = ba.account_id
    LEFT JOIN mika_issues    mi ON mi.account_id = ba.account_id
    LEFT JOIN payroll_issues pi ON pi.account_id = ba.account_id
  ),

  leaderboard AS (
    SELECT
      m.account_id,
      m.account_name,
      m.group_id,
      m.group_name,
      m.hrco_name,
      m.actual_hc,
      m.vacant_hc,
      m.required_hc,
      m.aged_vacancies,
      m.late_hr_updates,
      m.mfr,
      m.score,
      m.mika_issues,
      m.payroll_issues
    FROM metrics m
    ORDER BY m.score DESC, m.account_name ASC
  ),

  summary_kpis AS (
    SELECT
      (SELECT group_name FROM metrics ORDER BY score DESC, group_name ASC LIMIT 1) AS best_group,
      (SELECT score FROM metrics ORDER BY score DESC LIMIT 1) AS best_group_score,
      (SELECT group_name FROM metrics ORDER BY score ASC, group_name ASC LIMIT 1)  AS lowest_group,
      (SELECT score FROM metrics ORDER BY score ASC LIMIT 1)  AS lowest_group_score,
      COALESCE(ROUND(AVG(score), 1), 0.0) AS average_score,
      COUNT(*) FILTER (WHERE score < 70)  AS critical_count
    FROM metrics
  )

  SELECT jsonb_build_object(
    'kpis', (
      SELECT jsonb_build_object(
        'best_group',        best_group,
        'best_group_score',  best_group_score,
        'lowest_group',       lowest_group,
        'lowest_group_score', lowest_group_score,
        'average_score',     average_score,
        'critical_count',    critical_count
      )
      FROM summary_kpis
    ),
    'leaderboard', (
      SELECT jsonb_agg(
        jsonb_build_object(
          'account_id',      account_id,
          'account_name',    account_name,
          'group_id',        group_id,
          'group_name',      group_name,
          'hrco_name',       hrco_name,
          'actual_hc',       actual_hc,
          'vacant_hc',       vacant_hc,
          'required_hc',     required_hc,
          'aged_vacancies',  aged_vacancies,
          'late_hr_updates', late_hr_updates,
          'mfr',             mfr,
          'score',           score,
          'mika_issues',     mika_issues,
          'payroll_issues',  payroll_issues
        )
      )
      FROM leaderboard
    )
  )
  INTO v_result;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_team_performance_summary(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_team_performance_summary(uuid, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.fn_team_performance_summary(uuid, uuid) TO authenticated;

COMMIT;
