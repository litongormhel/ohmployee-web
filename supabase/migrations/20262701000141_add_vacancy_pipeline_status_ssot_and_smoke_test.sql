-- Migration: 20262701000141_add_vacancy_pipeline_status_ssot_and_smoke_test.sql
-- Description:
--   1. Introduce public.fn_is_active_pipeline_status(text) as the Single Source of Truth (SSOT)
--      for non-terminal, non-hired applicant pipeline statuses.
--   2. Wire public.vw_vacancy_list.active_applicant_count to fn_is_active_pipeline_status().
--   3. Add public.fn_vacancy_smoke_test() to execute live runtime RPC & count-parity assertions
--      (catching PL/pgSQL runtime column errors, Pipeline count drift, and Roving CG double-counting).
-- Base: 20262701000140_fix_vw_vacancy_list_exclude_hired_from_active_applicants.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.fn_is_active_pipeline_status(p_status text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT replace(
           replace(lower(btrim(coalesce(p_status, ''))), ' ', '_'),
           '-', '_'
         ) <> ALL (
           ARRAY[
             'failed',
             'backout',
             'rejected',
             'did_not_report',
             'rejected_by_ops',
             'rejected_by_hr',
             'withdrew',
             'withdrawn',
             'confirmed_onboard',
             'hired',
             'deployed',
             'moved_to_plantilla'
           ]::text[]
         );
$$;

GRANT EXECUTE ON FUNCTION public.fn_is_active_pipeline_status(text) TO authenticated, service_role, postgres;

CREATE OR REPLACE VIEW public.vw_vacancy_list WITH (security_invoker = true) AS
WITH applicant_stats AS (
  SELECT a_1.vacancy_vcode,
    count(*) FILTER (
      WHERE COALESCE(a_1.is_archived, false) = false
        AND public.fn_is_active_pipeline_status(a_1.status)
    ) AS active_applicant_count,
    count(*) FILTER (
      WHERE COALESCE(a_1.is_archived, false) = false
        AND a_1.status = 'Confirmed Onboard'::text
    ) AS confirmed_onboard_count,
    max(a_1.hired_at) FILTER (
      WHERE COALESCE(a_1.is_archived, false) = false
        AND a_1.status = 'Confirmed Onboard'::text
    ) AS latest_hire_at,
    count(*) FILTER (
      WHERE COALESCE(a_1.is_archived, false) = false
        AND a_1.status = 'Confirmed Onboard'::text
        AND COALESCE(a_1.hired_visible_until, a_1.hired_at + '7 days'::interval) > now()
    ) > 0 AS has_recent_hire
  FROM public.applicants a_1
  GROUP BY a_1.vacancy_vcode
),
plantilla_stats AS (
  SELECT p.vcode,
    count(*) FILTER (
      WHERE p.status = 'Active'::text
        AND COALESCE(p.is_deleted, false) = false
        AND COALESCE(p.is_archived, false) = false
    ) AS active_plantilla_count
  FROM public.plantilla p
  WHERE p.vcode IS NOT NULL
  GROUP BY p.vcode
),
slot_stats AS (
  SELECT ps.legacy_vcode AS vcode,
    count(*) FILTER (
      WHERE ps.slot_status = 'hr_processing'::text
        AND ps.closed_at IS NULL
    ) AS hr_processing_count
  FROM public.plantilla_slots ps
  WHERE ps.legacy_vcode IS NOT NULL
  GROUP BY ps.legacy_vcode
),
hr_emploc_stats AS (
  SELECT he.vcode,
    count(*) FILTER (
      WHERE he.deleted_at IS NULL
        AND he.status <> 'Moved to Plantilla'::text
        AND he.hr_status <> 'Transferred'::text
        AND COALESCE(he.status, ''::text) <> ALL (ARRAY['Backout'::text, 'Rejected'::text])
    ) AS active_hr_emploc_count
  FROM public.hr_emploc he
  WHERE he.vcode IS NOT NULL
  GROUP BY he.vcode
)
SELECT v.id,
  v.vcode,
  v.account,
  v.account_id,
  COALESCE(
    NULLIF(btrim(v.store_name), ''::text),
    NULLIF(btrim(v.store_branch), ''::text),
    CASE
      WHEN v.is_pool_vacancy = true
        OR v.source = 'pool'::text
        OR v.vcode ~~ '%GHQ%'::text
        OR lower(btrim(COALESCE(v.account, ''::text))) = 'moses hq'::text
        OR lower(btrim(COALESCE(a.account_name, ''::text))) = 'moses hq'::text
        OR lower(btrim(COALESCE(g.group_name, ga.group_name, ''::text))) = 'global hq'::text
        OR v.home_account_id = '3946ffdd-d826-4fc7-bb9e-356a32dcd152'::uuid
      THEN 'Moses HQ'::text
      ELSE NULL::text
    END
  ) AS store_name,
  v.store_id,
  v.area_name,
  v.area_city,
  v.province,
  v.store_branch,
  v."position",
  v.position_id,
  v.employment_type,
  v.status,
  CASE
    WHEN v.is_archived = true OR (v.status = ANY (ARRAY['Closed'::text, 'Archived'::text])) THEN 'Archived'::text
    -- 1. Active plantilla deployment meets or exceeds required headcount -> Hired
    WHEN COALESCE(pls.active_plantilla_count, 0::bigint)::numeric >= GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric) THEN 'Hired'::text
    -- 2. Pending closure request takes precedence
    WHEN COALESCE(v.has_pending_closure, false) = true
      OR lower(COALESCE(v.closure_request_status, ''::text)) = 'pending'::text
      OR (lower(COALESCE(v.status, ''::text)) = ANY (ARRAY['closure'::text, 'for_closure'::text]))
      OR (
        EXISTS (
          SELECT 1
          FROM public.vacancy_closure_requests vcr
          WHERE vcr.vacancy_vcode = v.vcode
            AND lower(vcr.status) = 'pending'::text
        )
      ) THEN 'For Closure'::text
    -- 3. Confirmed onboards (in HR Emploc) + active plantilla meets or exceeds required headcount with 0 active screening applicants -> Hired
    WHEN (COALESCE(pls.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(s.confirmed_onboard_count, 0::bigint), COALESCE(hre.active_hr_emploc_count, 0::bigint)))::numeric >= GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric)
         AND COALESCE(s.active_applicant_count, 0::bigint) = 0 THEN 'Hired'::text
    -- 4. Unfulfilled open capacity exists -> Open
    WHEN (COALESCE(pls.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(s.confirmed_onboard_count, 0::bigint), COALESCE(hre.active_hr_emploc_count, 0::bigint)) + COALESCE(s.active_applicant_count, 0::bigint))::numeric < GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric) THEN 'Open'::text
    -- 5. Active screening applicants undergoing recruitment -> Pipeline
    WHEN COALESCE(s.active_applicant_count, 0::bigint) > 0 THEN 'Pipeline'::text
    -- 6. Confirmed onboards meet required headcount -> Hired
    WHEN (COALESCE(pls.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(s.confirmed_onboard_count, 0::bigint), COALESCE(hre.active_hr_emploc_count, 0::bigint)))::numeric >= GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric) THEN 'Hired'::text
    ELSE 'Open'::text
  END AS derived_status,
  v.source,
  v.source_vacancy_request_id,
  v.source_plantilla_id,
  v.vacancy_type,
  v.urgency_level,
  v.target_fill_date,
  v.required_headcount AS hc_needed,
  v.triggered_by_user_id,
  v.triggered_by_name,
  v.vacant_date,
  CURRENT_DATE - v.vacant_date AS aging_days,
  v.created_at,
  v.created_by,
  v.updated_at,
  v.is_archived,
  v.archived_at,
  v.closure_request_status,
  v.has_pending_closure,
  COALESCE(s.active_applicant_count, 0::bigint) AS active_applicant_count,
  COALESCE(s.confirmed_onboard_count, 0::bigint) AS confirmed_onboard_count,
  s.latest_hire_at,
  v.assigned_encoder_id,
  COALESCE(v.group_id, a.group_id) AS group_id,
  COALESCE(g.group_name, ga.group_name) AS group_name,
  COALESCE(
    (
      SELECT us_acc.user_id
      FROM public.user_scopes us_acc
      JOIN public.users_profile up_sc ON up_sc.id = us_acc.user_id
      JOIN public.roles r_sc ON r_sc.id = up_sc.role_id
      WHERE us_acc.account_id = COALESCE(v.account_id, a.id)
        AND r_sc.role_name = 'HRCO'::text
        AND up_sc.is_active = true
        AND up_sc.archived_at IS NULL
      ORDER BY us_acc.created_at
      LIMIT 1
    ),
    (
      SELECT us_grp.user_id
      FROM public.user_scopes us_grp
      JOIN public.users_profile up_scg ON up_scg.id = us_grp.user_id
      JOIN public.roles r_scg ON r_scg.id = up_scg.role_id
      WHERE us_grp.group_id = COALESCE(v.group_id, a.group_id)
        AND us_grp.account_id IS NULL
        AND r_scg.role_name = 'HRCO'::text
        AND up_scg.is_active = true
        AND up_scg.archived_at IS NULL
      ORDER BY us_grp.created_at
      LIMIT 1
    ),
    v.hrco_user_id,
    st.hrco_user_id,
    a.hrco_user_id
  ) AS hrco_user_id,
  COALESCE(
    (
      SELECT up_sc.full_name
      FROM public.user_scopes us_acc
      JOIN public.users_profile up_sc ON up_sc.id = us_acc.user_id
      JOIN public.roles r_sc ON r_sc.id = up_sc.role_id
      WHERE us_acc.account_id = COALESCE(v.account_id, a.id)
        AND r_sc.role_name = 'HRCO'::text
        AND up_sc.is_active = true
        AND up_sc.archived_at IS NULL
      ORDER BY us_acc.created_at
      LIMIT 1
    ),
    (
      SELECT up_scg.full_name
      FROM public.user_scopes us_grp
      JOIN public.users_profile up_scg ON up_scg.id = us_grp.user_id
      JOIN public.roles r_scg ON r_scg.id = up_scg.role_id
      WHERE us_grp.group_id = COALESCE(v.group_id, a.group_id)
        AND us_grp.account_id IS NULL
        AND r_scg.role_name = 'HRCO'::text
        AND up_scg.is_active = true
        AND up_scg.archived_at IS NULL
      ORDER BY us_grp.created_at
      LIMIT 1
    ),
    CASE
      WHEN up_hrco.is_active = true AND r_hrco.role_name = 'HRCO'::text THEN up_hrco.full_name
      ELSE NULL::text
    END,
    CASE
      WHEN up_st_hrco.is_active = true AND r_st_hrco.role_name = 'HRCO'::text THEN up_st_hrco.full_name
      ELSE NULL::text
    END,
    CASE
      WHEN up_a_hrco.is_active = true AND r_a_hrco.role_name = 'HRCO'::text THEN up_a_hrco.full_name
      ELSE NULL::text
    END,
    NULLIF(btrim(v.hrco_name), ''::text)
  ) AS hrco_name,
  COALESCE(s.has_recent_hire, false) AS has_recent_hire,
  COALESCE(pls.active_plantilla_count, 0::bigint)::integer AS hc_filled,
  GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric)::integer AS hc_total,
  format(
    '%s/%s'::text,
    COALESCE(pls.active_plantilla_count, 0::bigint),
    GREATEST(COALESCE(v.required_headcount, 1::numeric), 1::numeric)::integer
  ) AS hc_display,
  COALESCE(GREATEST(ss.hr_processing_count, s.confirmed_onboard_count, hre.active_hr_emploc_count), 0::bigint)::integer AS hr_processing_count,
  COALESCE(v.is_pool_vacancy, false) AS is_pool_vacancy,
  COALESCE(v.affects_required_hc, true) AS affects_required_hc
FROM public.vacancies v
LEFT JOIN applicant_stats s ON s.vacancy_vcode = v.vcode
LEFT JOIN plantilla_stats pls ON pls.vcode = v.vcode
LEFT JOIN slot_stats ss ON ss.vcode = v.vcode
LEFT JOIN hr_emploc_stats hre ON hre.vcode = v.vcode
LEFT JOIN public.accounts a ON a.id = v.account_id
LEFT JOIN public.stores st ON st.id = v.store_id
LEFT JOIN public.groups g ON g.id = v.group_id
LEFT JOIN public.groups ga ON ga.id = a.group_id
LEFT JOIN public.users_profile up_hrco ON up_hrco.id = v.hrco_user_id
LEFT JOIN public.roles r_hrco ON r_hrco.id = up_hrco.role_id
LEFT JOIN public.users_profile up_st_hrco ON up_st_hrco.id = st.hrco_user_id
LEFT JOIN public.roles r_st_hrco ON r_st_hrco.id = up_st_hrco.role_id
LEFT JOIN public.users_profile up_a_hrco ON up_a_hrco.id = a.hrco_user_id
LEFT JOIN public.roles r_a_hrco ON r_a_hrco.id = up_a_hrco.role_id
WHERE v.deleted_at IS NULL;

ALTER VIEW public.vw_vacancy_list OWNER TO postgres;
ALTER VIEW public.vw_vacancy_list SET (security_invoker = true);
GRANT SELECT ON public.vw_vacancy_list TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.fn_vacancy_smoke_test()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sa_auth_id uuid;
  v_all record;
  v_roving record;
  v_stationary record;
  v_list_all_cnt integer;
  v_list_roving_cnt integer;
  v_expected_pipeline bigint;
BEGIN
  SELECT up.auth_user_id INTO v_sa_auth_id
  FROM public.users_profile up
  JOIN public.roles r ON r.id = up.role_id
  WHERE r.role_level >= 90
    AND up.is_active = true
    AND up.auth_user_id IS NOT NULL
  LIMIT 1;

  IF v_sa_auth_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'skipped', true, 'reason', 'no_active_sa_user');
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_sa_auth_id::text, true);

  -- 1. Execute summary RPC across all filter modes (catches runtime PL/pgSQL CTE/column errors)
  SELECT * INTO v_all FROM public.get_web_vacancy_summary(p_employment_type => NULL);
  SELECT * INTO v_roving FROM public.get_web_vacancy_summary(p_employment_type => 'Roving');
  SELECT * INTO v_stationary FROM public.get_web_vacancy_summary(p_employment_type => 'Stationary');

  -- 2. Execute list RPC across filter modes (catches runtime PL/pgSQL CTE/column errors)
  SELECT count(*)::integer INTO v_list_all_cnt
  FROM public.list_web_vacancies(p_status => 'open', p_limit => 5, p_offset => 0);

  SELECT count(*)::integer INTO v_list_roving_cnt
  FROM public.list_web_vacancies(p_status => 'open', p_employment_type => 'Roving', p_limit => 5, p_offset => 0);

  -- 3. Assert Pipeline badge == exact count of active non-terminal/non-hired applicants
  SELECT count(*)::bigint INTO v_expected_pipeline
  FROM public.applicants a
  JOIN public.vacancies v ON v.vcode = a.vacancy_vcode
  WHERE coalesce(a.is_archived, false) = false
    AND public.fn_is_active_pipeline_status(a.status)
    AND v.deleted_at IS NULL
    AND coalesce(v.is_archived, false) = false
    AND v.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
    AND coalesce(v.has_pending_closure, false) = false
    AND lower(coalesce(v.closure_request_status, '')) <> 'pending'
    AND lower(coalesce(v.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
    AND (
      v.vcode LIKE 'CG-%'
      OR v.store_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.coverage_group_stores cgs
        JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
        WHERE cgs.store_id = v.store_id
          AND lower(coalesce(cg.status, '')) IN ('active', 'approved')
      )
    );

  IF v_all.with_applicant <> v_expected_pipeline THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Pipeline badge (%) != active non-hired applicants (%)',
      v_all.with_applicant, v_expected_pipeline;
  END IF;

  -- 4. Assert Roving/Stationary open counts never exceed All open count
  IF v_roving.total_open > v_all.total_open OR v_stationary.total_open > v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Filtered open count (roving=%, stationary=%) exceeds total_open (%)',
      v_roving.total_open, v_stationary.total_open, v_all.total_open;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'all_open', v_all.total_open,
    'all_pipeline', v_all.with_applicant,
    'roving_open', v_roving.total_open,
    'roving_pipeline', v_roving.with_applicant,
    'stationary_open', v_stationary.total_open,
    'stationary_pipeline', v_stationary.with_applicant,
    'list_all_sample', v_list_all_cnt,
    'list_roving_sample', v_list_roving_cnt
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_vacancy_smoke_test() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vacancy_smoke_test() TO service_role, postgres;

COMMIT;
