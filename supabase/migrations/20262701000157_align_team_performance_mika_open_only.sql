-- Migration: 20262701000157_align_team_performance_mika_open_only.sql
-- Created: 2026-12-19T03:26:59.956Z
-- Description: Align mika_issues status filter in fn_team_performance_summary and fn_team_performance_detail with MIKA All Open tab
-- Notes:
--   - Surgical diff on public.fn_team_performance_summary based verbatim on 20262701000155_add_mika_payroll_to_team_performance.sql.
--   - Surgical diff on public.fn_team_performance_detail based verbatim on 20262701000156_add_mika_payroll_to_team_performance_detail.sql.
--   - Changes pge.status IN ('Under Investigation', 'For Encoding', 'Confirmed Ghost', 'For Termination')
--     to pge.status IN ('Under Investigation', 'For Encoding') in both functions.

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
    WHERE pge.status IN ('Under Investigation', 'For Encoding')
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
    WHERE pge.status IN ('Under Investigation', 'For Encoding')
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
