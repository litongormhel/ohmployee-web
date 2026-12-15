-- Migration: 20262701000121_fix_acting_session_global_visibility.sql
-- Created: 2026-12-15T02:32:50.657Z
-- Description: Fix Quick Role Switch / Acting Session Global Visibility and explicit acting scope
--   in public.list_web_vacancies and public.list_web_plantilla_employees (matching list_web_hr_emplocs
--   in 20262701000085_fix_emploc_deploy_hr_status_sync.sql).
-- Bases:
--   * public.list_web_vacancies: 20262701000092_align_list_web_vacancies_scope_and_cg_exclusion.sql
--   * public.list_web_plantilla_employees: 20262701000097_perf_index_and_rpc_tuning.sql

BEGIN;

-- ── 1. public.list_web_vacancies ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_web_vacancies(
  p_status text DEFAULT NULL::text,
  p_account_id uuid DEFAULT NULL::uuid,
  p_group_id uuid DEFAULT NULL::uuid,
  p_position text DEFAULT NULL::text,
  p_urgency text DEFAULT NULL::text,
  p_aging_bucket text DEFAULT NULL::text,
  p_search text DEFAULT NULL::text,
  p_vacant_from date DEFAULT NULL::date,
  p_vacant_to date DEFAULT NULL::date,
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_sort_by text DEFAULT 'vacant_date'::text,
  p_sort_dir text DEFAULT 'desc'::text
)
RETURNS TABLE(
  vacancy_id uuid,
  vcode text,
  account_id uuid,
  account_name text,
  group_id uuid,
  group_name text,
  store_id uuid,
  store_name text,
  position_title text,
  employment_type text,
  vacancy_status text,
  pipeline_status text,
  vacant_date date,
  aging_days integer,
  aging_bucket text,
  target_fill_date date,
  urgency text,
  penalty_exposure numeric,
  hrco_name text,
  row_capabilities jsonb,
  total_count bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_uid     uuid := auth.uid();
  v_profile_id   uuid;
  v_acting       public.acting_sessions%ROWTYPE;
  v_role_name    text;
  v_role_level   integer;
  v_sort_by      text := lower(coalesce(nullif(btrim(p_sort_by), ''), 'vacant_date'));
  v_sort_dir     text := lower(coalesce(nullif(btrim(p_sort_dir), ''), 'desc'));
  v_limit        integer := least(greatest(coalesce(p_limit, 50), 1), 200);
  v_offset       integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated: web vacancy list requires a valid session'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_acting FROM public.get_active_acting_session();

  SELECT up.id, r.role_name, r.role_level
  INTO v_profile_id, v_role_name, v_role_level
  FROM public.users_profile up
  JOIN public.roles r ON r.id = up.role_id
  WHERE up.auth_user_id = v_auth_uid
    AND up.is_active = TRUE
    AND up.archived_at IS NULL
  ORDER BY up.created_at DESC
  LIMIT 1;

  v_role_name := COALESCE(NULLIF(btrim(public.get_my_role()), ''), v_role_name);
  v_role_level := COALESCE(public.get_my_role_level(), v_role_level);

  IF v_profile_id IS NULL OR coalesce(v_role_level, 0) <= 0 THEN
    RAISE EXCEPTION 'forbidden: web vacancy list caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF coalesce(v_role_name, '') = 'HR Personnel' THEN
    RAISE EXCEPTION 'forbidden: web vacancy list caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF v_sort_by <> ALL (ARRAY[
    'vcode',
    'account_name',
    'group_name',
    'store_name',
    'position_title',
    'vacancy_status',
    'pipeline_status',
    'vacant_date',
    'aging_days',
    'target_fill_date',
    'urgency'
  ]) THEN
    RAISE EXCEPTION 'invalid sort field: %', p_sort_by
      USING ERRCODE = '22023';
  END IF;

  IF v_sort_dir <> ALL (ARRAY['asc', 'desc']) THEN
    RAISE EXCEPTION 'invalid sort direction: %', p_sort_dir
      USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH scoped AS (
    SELECT
      vl.id AS vacancy_id,
      vl.vcode,
      vl.account_id,
      vl.account AS account_name,
      vl.group_id,
      vl.group_name,
      vl.store_id,
      vl.store_name,
      vl.position AS position_title,
      vl.employment_type,
      vl.status AS vacancy_status,
      vl.derived_status AS pipeline_status,
      coalesce(vl.has_pending_closure, v_raw.has_pending_closure, false) AS has_pending_closure,
      coalesce(vl.closure_request_status, v_raw.closure_request_status) AS closure_request_status,
      vl.vacant_date,
      vl.aging_days::integer AS aging_days,
      CASE
        WHEN vl.aging_days IS NULL THEN 'unknown'
        WHEN vl.aging_days <= 7 THEN '0_7'
        WHEN vl.aging_days <= 14 THEN '8_14'
        WHEN vl.aging_days <= 30 THEN '15_30'
        ELSE '31_plus'
      END AS aging_bucket,
      vl.target_fill_date,
      vl.urgency_level AS urgency,
      CASE
        WHEN coalesce(v_raw.has_penalty, false)
          THEN coalesce(v_raw.penalty_amount, 0::numeric)
        ELSE 0::numeric
      END AS penalty_exposure,
      vl.hrco_name,
      vl.active_applicant_count,
      vl.hr_processing_count,
      vl.hc_filled,
      vl.hc_total,
      jsonb_build_object(
        'can_view_detail', true,
        'hc_filled', vl.hc_filled,
        'hc_total', vl.hc_total,
        'hc_display', vl.hc_display,
        'hr_processing_count', vl.hr_processing_count,
        'is_pool_vacancy', vl.is_pool_vacancy,
        'can_request_closure_hint',
          coalesce(v_role_level, 0) >= 30
          AND coalesce(vl.is_archived, false) = false
          AND vl.archived_at IS NULL
          AND coalesce(vl.has_pending_closure, v_raw.has_pending_closure, false) = false
          AND coalesce(vl.closure_request_status, v_raw.closure_request_status, '') <> 'Pending'
          AND vl.status <> ALL (ARRAY['Filled', 'Closed', 'Archived', 'closure', 'for_closure']),
        'authority', 'rls_action_rpcs'
      ) AS row_capabilities
    FROM public.vw_vacancy_list vl
    JOIN public.vacancies v_raw ON v_raw.id = vl.id
    WHERE
      coalesce(vl.is_archived, false) = false
      AND vl.archived_at IS NULL
      AND vl.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
      AND (
        v_raw.vcode LIKE 'CG-%'
        OR v_raw.store_id IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM public.coverage_group_stores cgs
          JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
          WHERE cgs.store_id = v_raw.store_id
            AND lower(coalesce(cg.status, '')) IN ('active', 'approved')
        )
      )
      AND (
        (
          v_acting.id IS NOT NULL
          AND (
            (
              coalesce(array_length(v_acting.acting_group_ids, 1), 0) = 0
              AND coalesce(array_length(v_acting.acting_account_ids, 1), 0) = 0
            )
            OR vl.account_id = ANY (v_acting.acting_account_ids)
            OR vl.group_id = ANY (v_acting.acting_group_ids)
          )
        )
        OR (
          v_acting.id IS NULL
          AND (
            public.i_have_full_access()
            OR coalesce(v_role_level, 0) >= 90
            OR (
              vl.account = ANY (public.get_my_allowed_accounts())
              OR EXISTS (
                SELECT 1
                FROM public.user_scopes us
                WHERE us.user_id = v_profile_id
                  AND us.account_id = vl.account_id
              )
              OR EXISTS (
                SELECT 1
                FROM public.user_scopes us
                JOIN public.accounts a ON a.id = vl.account_id
                WHERE us.user_id = v_profile_id
                  AND us.account_id IS NULL
                  AND us.group_id = a.group_id
              )
              OR EXISTS (
                SELECT 1
                FROM public.users_profile up_fallback
                JOIN public.accounts a ON a.id = vl.account_id
                WHERE up_fallback.id = v_profile_id
                  AND NOT EXISTS (
                    SELECT 1
                    FROM public.user_scopes us_any
                    WHERE us_any.user_id = v_profile_id
                      AND (us_any.group_id IS NOT NULL OR us_any.account_id IS NOT NULL)
                  )
                  AND (
                    up_fallback.account_id = vl.account_id
                    OR up_fallback.group_id = a.group_id
                  )
              )
            )
          )
        )
      )
  ),
  filtered AS (
    SELECT s.*
    FROM scoped s
    WHERE
      (
        p_status IS NULL
        OR CASE
             WHEN lower(btrim(p_status)) = 'open' THEN 
               -- ADR-001 Rule 4 & ADR-002: Strict capacity enforcement:
               -- Visible in Open tab iff unallocated slots remain > 0.
               (s.hc_total - s.hc_filled - s.hr_processing_count - s.active_applicant_count) > 0
               AND lower(s.pipeline_status) <> 'hired'
               AND s.vacancy_status <> 'Filled'
               AND s.has_pending_closure = false
               AND lower(coalesce(s.closure_request_status, '')) <> 'pending'
               AND lower(coalesce(s.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
             WHEN lower(btrim(p_status)) = 'pipeline' THEN 
               (
                 s.active_applicant_count > 0
                 OR lower(s.pipeline_status) = 'pipeline'
               )
               AND s.has_pending_closure = false
               AND lower(coalesce(s.closure_request_status, '')) <> 'pending'
               AND lower(coalesce(s.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
             WHEN lower(btrim(p_status)) IN ('closure', 'for_closure', 'closed') THEN
               lower(s.pipeline_status) IN ('closure', 'for closure')
               OR s.has_pending_closure = true
               OR lower(coalesce(s.closure_request_status, '')) = 'pending'
               OR lower(coalesce(s.vacancy_status, '')) IN ('closure', 'for_closure')
             ELSE (lower(s.vacancy_status) = lower(btrim(p_status)) OR lower(s.pipeline_status) = lower(btrim(p_status)))
           END
      )
      AND (p_account_id IS NULL OR s.account_id = p_account_id)
      AND (p_group_id IS NULL OR s.group_id = p_group_id)
      AND (p_position IS NULL OR lower(s.position_title) = lower(btrim(p_position)))
      AND (p_urgency IS NULL OR lower(coalesce(s.urgency, '')) = lower(btrim(p_urgency)))
      AND (p_aging_bucket IS NULL OR s.aging_bucket = lower(btrim(p_aging_bucket)))
      AND (p_vacant_from IS NULL OR s.vacant_date >= p_vacant_from)
      AND (p_vacant_to IS NULL OR s.vacant_date <= p_vacant_to)
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR s.vcode ILIKE '%' || btrim(p_search) || '%'
        OR s.account_name ILIKE '%' || btrim(p_search) || '%'
        OR s.store_name ILIKE '%' || btrim(p_search) || '%'
        OR s.position_title ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(s.hrco_name, '') ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  counted AS (
    SELECT count(*)::bigint AS cnt FROM filtered
  )
  SELECT
    f.vacancy_id,
    f.vcode,
    f.account_id,
    f.account_name,
    f.group_id,
    f.group_name,
    f.store_id,
    f.store_name,
    f.position_title,
    f.employment_type,
    f.vacancy_status,
    f.pipeline_status,
    f.vacant_date,
    f.aging_days,
    f.aging_bucket,
    f.target_fill_date,
    f.urgency,
    f.penalty_exposure,
    f.hrco_name,
    f.row_capabilities,
    c.cnt AS total_count
  FROM filtered f
  CROSS JOIN counted c
  ORDER BY
    CASE WHEN v_sort_dir = 'asc' THEN
      CASE v_sort_by
        WHEN 'vcode' THEN f.vcode
        WHEN 'account_name' THEN f.account_name
        WHEN 'group_name' THEN f.group_name
        WHEN 'store_name' THEN f.store_name
        WHEN 'position_title' THEN f.position_title
        WHEN 'vacancy_status' THEN f.vacancy_status
        WHEN 'pipeline_status' THEN f.pipeline_status
        WHEN 'urgency' THEN f.urgency
        ELSE NULL
      END
    END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' THEN
      CASE v_sort_by
        WHEN 'vcode' THEN f.vcode
        WHEN 'account_name' THEN f.account_name
        WHEN 'group_name' THEN f.group_name
        WHEN 'store_name' THEN f.store_name
        WHEN 'position_title' THEN f.position_title
        WHEN 'vacancy_status' THEN f.vacancy_status
        WHEN 'pipeline_status' THEN f.pipeline_status
        WHEN 'urgency' THEN f.urgency
        ELSE NULL
      END
    END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc' THEN
      CASE v_sort_by
        WHEN 'vacant_date' THEN f.vacant_date
        WHEN 'target_fill_date' THEN f.target_fill_date
        ELSE NULL
      END
    END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' THEN
      CASE v_sort_by
        WHEN 'vacant_date' THEN f.vacant_date
        WHEN 'target_fill_date' THEN f.target_fill_date
        ELSE NULL
      END
    END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc' AND v_sort_by = 'aging_days' THEN f.aging_days END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'aging_days' THEN f.aging_days END DESC NULLS LAST,
    f.vacant_date DESC NULLS LAST,
    f.vacancy_id ASC
  LIMIT v_limit
  OFFSET v_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_web_vacancies(text, uuid, uuid, text, text, text, text, date, date, integer, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_web_vacancies(text, uuid, uuid, text, text, text, text, date, date, integer, integer, text, text) TO authenticated, service_role, postgres;

-- ── 2. public.list_web_plantilla_employees ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_web_plantilla_employees(
  p_search            text    DEFAULT NULL,
  p_account_id        uuid    DEFAULT NULL,
  p_group_id          uuid    DEFAULT NULL,
  p_store_id          uuid    DEFAULT NULL,
  p_employment_status text    DEFAULT NULL,
  p_deployment        text    DEFAULT NULL,
  p_active_state      text    DEFAULT NULL,
  p_limit             integer DEFAULT 50,
  p_offset            integer DEFAULT 0,
  p_sort_by           text    DEFAULT 'employee_name',
  p_sort_dir          text    DEFAULT 'asc'
)
RETURNS TABLE (
  plantilla_id            uuid,
  employee_name           text,
  employee_no             text,
  account_id              uuid,
  account_name            text,
  group_id                uuid,
  group_name              text,
  store_id                uuid,
  store_name              text,
  province_id             uuid,
  position_title          text,
  status                  text,
  deployment_type         text,
  is_roving               boolean,
  roving_store_count      integer,
  vcode                   text,
  hr_emploc_id            uuid,
  date_hired              date,
  tenure_months           integer,
  age                     integer,
  has_penalty             boolean,
  separation_status       text,
  date_of_separation      date,
  is_active               boolean,
  is_inactive             boolean,
  is_pending_deactivation boolean,
  is_deactivated          boolean,
  onboarding_linked       boolean,
  has_masked_fields       boolean,
  masked_fields           jsonb,
  deactivation_overlay    jsonb,
  row_capabilities        jsonb,
  total_count             bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_auth_uid         uuid := auth.uid();
  v_profile_id       uuid;
  v_acting public.acting_sessions%ROWTYPE;
  v_role_name        text;
  v_role_level       integer;
  v_has_full_access  boolean := FALSE;
  v_is_ops           boolean := FALSE;
  v_allowed_accounts text[]  := ARRAY[]::text[];
  v_sort_by          text := lower(coalesce(nullif(btrim(p_sort_by), ''), 'employee_name'));
  v_sort_dir         text := lower(coalesce(nullif(btrim(p_sort_dir), ''), 'asc'));
  v_limit            integer := least(greatest(coalesce(p_limit, 50), 1), 5000);
  v_offset           integer := greatest(coalesce(p_offset, 0), 0);
  v_search_clean     text := nullif(btrim(p_search), '');
  v_search_pattern   text;
  v_active_state     text := lower(coalesce(nullif(btrim(p_active_state), ''), 'all'));
  v_deployment_norm  text := lower(nullif(btrim(p_deployment), ''));
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated: web plantilla list requires a valid session'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_acting FROM public.get_active_acting_session();

  SELECT up.id, r.role_name, r.role_level
  INTO v_profile_id, v_role_name, v_role_level
  FROM public.users_profile up
  JOIN public.roles r ON r.id = up.role_id
  WHERE up.auth_user_id = v_auth_uid
    AND up.is_active = TRUE
    AND up.archived_at IS NULL
  ORDER BY up.created_at DESC
  LIMIT 1;

  IF v_profile_id IS NULL OR coalesce(v_role_level, 0) <= 0 THEN
    RAISE EXCEPTION 'forbidden: web plantilla list caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF v_sort_by <> ALL (ARRAY[
    'employee_name', 'employee_no', 'account_name', 'group_name', 'store_name',
    'position_title', 'status', 'date_hired', 'tenure_months', 'created_at'
  ]) THEN
    RAISE EXCEPTION 'invalid sort field: %', p_sort_by USING ERRCODE = '22023';
  END IF;

  IF v_sort_dir <> ALL (ARRAY['asc', 'desc']) THEN
    RAISE EXCEPTION 'invalid sort direction: %', p_sort_dir USING ERRCODE = '22023';
  END IF;

  IF v_search_clean IS NOT NULL THEN
    v_search_pattern := '%' || v_search_clean || '%';
  END IF;

  v_has_full_access := public.i_have_full_access();
  v_is_ops := public.i_am_ops();
  IF COALESCE(v_role_level, 0) < 90 THEN
    v_allowed_accounts := COALESCE(public.get_my_allowed_accounts(), ARRAY[]::text[]);
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT
      p.id AS plantilla_id,
      p.employee_name,
      p.employee_no,
      p.account_id,
      a.account_name,
      a.group_id,
      g.group_name,
      p.store_id,
      p.store_name,
      p.province_id,
      p."position" AS position_title,
      p.status,
      p.deployment_type,
      (COALESCE(p.deployment_type, '') = 'Roving' OR p.roving_assignment_id IS NOT NULL) AS is_roving,
      p.vcode,
      p.hr_emploc_id,
      p.date_hired,
      CASE
        WHEN p.date_hired IS NOT NULL AND p.date_hired <= CURRENT_DATE AND p.date_hired >= '1900-01-01'::date
        THEN (EXTRACT(epoch FROM age(now(), p.date_hired::timestamp with time zone)) / ((60 * 60 * 24)::numeric * 30.4375))::integer
        ELSE NULL::integer
      END AS tenure_months,
      CASE
        WHEN p.date_of_birth IS NOT NULL AND p.date_of_birth <= CURRENT_DATE AND p.date_of_birth >= '1900-01-01'::date
        THEN EXTRACT(year FROM age(p.date_of_birth::timestamp with time zone))::integer
        ELSE NULL::integer
      END AS age,
      COALESCE(p.has_penalty, FALSE) AS has_penalty,
      p.separation_status,
      p.date_of_separation,
      p.created_at,
      p.deactivated_at,
      p.deactivation_reason,
      p.sss_no,
      p.philhealth_no,
      p.pagibig_no,
      CASE
        WHEN p.atm_no IS NULL THEN NULL::text
        WHEN length(p.atm_no) <= 4 THEN '****'::text
        ELSE repeat('*'::text, length(p.atm_no) - 4) || right(p.atm_no, 4)
      END AS atm_no_masked,
      (
        p.deactivated_at IS NULL
        AND p.date_of_separation IS NULL
        AND lower(coalesce(nullif(btrim(p.status), ''), 'active')) NOT IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
        AND lower(coalesce(nullif(btrim(p.separation_status), ''), '')) NOT IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
      ) AS is_active,
      (
        p.deactivated_at IS NOT NULL
        OR p.date_of_separation IS NOT NULL
        OR lower(coalesce(nullif(btrim(p.status), ''), '')) IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
        OR lower(coalesce(nullif(btrim(p.separation_status), ''), '')) IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
      ) AS is_inactive
    FROM public.plantilla p
    LEFT JOIN public.accounts a ON a.id = p.account_id
    LEFT JOIN public.groups g ON g.id = a.group_id
    WHERE
      p.is_deleted = false
      AND (p.is_archived = false OR p.is_archived IS NULL)
      AND p.source_headcount_request_id IS NULL
      AND (
        (
          v_acting.id IS NOT NULL
          AND (
            (
              coalesce(array_length(v_acting.acting_group_ids, 1), 0) = 0
              AND coalesce(array_length(v_acting.acting_account_ids, 1), 0) = 0
            )
            OR p.account_id = ANY (v_acting.acting_account_ids)
            OR a.group_id = ANY (v_acting.acting_group_ids)
          )
        )
        OR (
          v_acting.id IS NULL
          AND (
            COALESCE(v_role_level, 0) >= 90
            OR p.account = ANY (v_allowed_accounts)
            OR EXISTS (
              SELECT 1 FROM public.user_scopes us
              WHERE us.user_id = v_profile_id AND us.account_id = p.account_id
            )
            OR EXISTS (
              SELECT 1 FROM public.user_scopes us JOIN public.accounts ac ON ac.id = p.account_id
              WHERE us.user_id = v_profile_id AND us.account_id IS NULL AND us.group_id = ac.group_id
            )
            OR EXISTS (
              SELECT 1 FROM public.users_profile up_fb JOIN public.accounts ac ON ac.id = p.account_id
              WHERE up_fb.id = v_profile_id
                AND NOT EXISTS (
                  SELECT 1 FROM public.user_scopes us_any
                  WHERE us_any.user_id = v_profile_id
                    AND (us_any.group_id IS NOT NULL OR us_any.account_id IS NOT NULL)
                )
                AND (up_fb.account_id = p.account_id OR up_fb.group_id = ac.group_id)
            )
          )
        )
      )
      AND (p_account_id IS NULL OR p.account_id = p_account_id)
      AND (p_group_id IS NULL OR a.group_id = p_group_id)
      AND (p_store_id IS NULL OR p.store_id = p_store_id)
      AND (p_employment_status IS NULL OR p.status = p_employment_status)
      AND (
        v_deployment_norm IS NULL
        OR (v_deployment_norm = 'roving' AND (COALESCE(p.deployment_type, '') = 'Roving' OR p.roving_assignment_id IS NOT NULL))
        OR (v_deployment_norm = 'stationary' AND NOT (COALESCE(p.deployment_type, '') = 'Roving' OR p.roving_assignment_id IS NOT NULL))
      )
      AND (
        v_active_state = 'all'
        OR (
          v_active_state = 'active'
          AND p.deactivated_at IS NULL
          AND p.date_of_separation IS NULL
          AND lower(coalesce(nullif(btrim(p.status), ''), 'active')) NOT IN (
            'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
          )
          AND lower(coalesce(nullif(btrim(p.separation_status), ''), '')) NOT IN (
            'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
          )
        )
        OR (
          v_active_state = 'inactive'
          AND (
            p.deactivated_at IS NOT NULL
            OR p.date_of_separation IS NOT NULL
            OR lower(coalesce(nullif(btrim(p.status), ''), '')) IN (
              'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
            )
            OR lower(coalesce(nullif(btrim(p.separation_status), ''), '')) IN (
              'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
            )
          )
        )
      )
      AND (
        v_search_pattern IS NULL
        OR p.employee_name ILIKE v_search_pattern
        OR p.employee_no ILIKE v_search_pattern
        OR p.vcode ILIKE v_search_pattern
        OR p."position" ILIKE v_search_pattern
        OR p.store_name ILIKE v_search_pattern
        OR a.account_name ILIKE v_search_pattern
      )
  ),
  counted AS (
    SELECT f.*, count(*) OVER () AS total_count
    FROM filtered f
  ),
  paged AS (
    SELECT c.*
    FROM counted c
    ORDER BY
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'employee_name'  THEN c.employee_name END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'employee_name'  THEN c.employee_name END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'employee_no'    THEN c.employee_no END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'employee_no'    THEN c.employee_no END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'account_name'   THEN c.account_name END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'account_name'   THEN c.account_name END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'group_name'     THEN c.group_name END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'group_name'     THEN c.group_name END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'store_name'     THEN c.store_name END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'store_name'     THEN c.store_name END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'position_title' THEN c.position_title END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'position_title' THEN c.position_title END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'status'         THEN c.status END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'status'         THEN c.status END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'date_hired'     THEN c.date_hired END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'date_hired'     THEN c.date_hired END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'tenure_months'  THEN c.tenure_months END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'tenure_months'  THEN c.tenure_months END DESC NULLS LAST,
      CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'created_at'     THEN c.created_at END ASC NULLS LAST,
      CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'created_at'     THEN c.created_at END DESC NULLS LAST,
      c.employee_name ASC NULLS LAST
    LIMIT v_limit
    OFFSET v_offset
  )
  SELECT
    c.plantilla_id,
    c.employee_name,
    c.employee_no,
    c.account_id,
    c.account_name,
    c.group_id,
    c.group_name,
    c.store_id,
    c.store_name,
    c.province_id,
    c.position_title,
    c.status,
    c.deployment_type,
    c.is_roving,
    COALESCE((
      SELECT count(*)
      FROM public.plantilla_store_links psl
      WHERE psl.plantilla_id = c.plantilla_id
        AND psl.deleted_at IS NULL
        AND psl.status = 'Active'::text
    ), 0)::integer AS roving_store_count,
    c.vcode,
    c.hr_emploc_id,
    c.date_hired,
    c.tenure_months,
    c.age,
    c.has_penalty,
    c.separation_status,
    c.date_of_separation,
    c.is_active,
    c.is_inactive,
    (c.status IN ('Pending Deactivation', 'For Deactivation')) AS is_pending_deactivation,
    (
      c.deactivated_at IS NOT NULL
      OR c.status = 'Deactivated'
      OR lower(coalesce(nullif(btrim(c.separation_status), ''), '')) = 'deactivated'
    ) AS is_deactivated,
    (c.hr_emploc_id IS NOT NULL) AS onboarding_linked,
    (c.sss_no IS NOT NULL OR c.philhealth_no IS NOT NULL
      OR c.pagibig_no IS NOT NULL OR c.atm_no_masked IS NOT NULL) AS has_masked_fields,
    (
      '[]'::jsonb
      || CASE WHEN c.atm_no_masked IS NOT NULL THEN '["atm_no"]'::jsonb ELSE '[]'::jsonb END
      || CASE WHEN c.sss_no IS NOT NULL THEN '["sss_no"]'::jsonb ELSE '[]'::jsonb END
      || CASE WHEN c.philhealth_no IS NOT NULL THEN '["philhealth_no"]'::jsonb ELSE '[]'::jsonb END
      || CASE WHEN c.pagibig_no IS NOT NULL THEN '["pagibig_no"]'::jsonb ELSE '[]'::jsonb END
    ) AS masked_fields,
    jsonb_build_object(
      'is_pending', (c.status IN ('Pending Deactivation', 'For Deactivation')),
      'is_rejected', (c.status = 'Rejected Deactivation'),
      'is_deactivated', (
        c.deactivated_at IS NOT NULL
        OR c.status = 'Deactivated'
        OR lower(coalesce(nullif(btrim(c.separation_status), ''), '')) = 'deactivated'
      ),
      'deactivated_at', c.deactivated_at,
      'deactivation_reason', c.deactivation_reason,
      'display_label', CASE
        WHEN c.status IN ('Pending Deactivation', 'For Deactivation', 'Pending') THEN 'Pending Deactivation'
        WHEN c.status IN ('Rejected Deactivation', 'Rejected') THEN 'Rejected Deactivation'
        WHEN c.deactivated_at IS NOT NULL OR c.status IN ('Deactivated', 'Approved') THEN 'Deactivated'
        ELSE NULL
      END
    ) AS deactivation_overlay,
    jsonb_build_object(
      'can_view_detail', TRUE,
      'can_request_deactivation', (
        c.deactivated_at IS NULL
        AND c.date_of_separation IS NULL
        AND c.status NOT IN ('Pending Deactivation', 'For Deactivation', 'Deactivated')
        AND (v_has_full_access OR v_is_ops)
      ),
      'can_transfer', (
        c.deactivated_at IS NULL
        AND c.date_of_separation IS NULL
        AND lower(coalesce(nullif(btrim(c.status), ''), 'active')) NOT IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
        AND (v_has_full_access OR v_role_name = 'Encoder' OR v_role_level = 30)
      ),
      'can_request_deletion', (
        c.deactivated_at IS NULL
        AND c.date_of_separation IS NULL
        AND lower(coalesce(nullif(btrim(c.status), ''), 'active')) NOT IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
        AND (v_has_full_access OR v_is_ops)
      ),
      'can_update_employment_status', (
        c.deactivated_at IS NULL
        AND c.date_of_separation IS NULL
        AND lower(coalesce(nullif(btrim(c.status), ''), 'active')) NOT IN (
          'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
        )
        AND (v_has_full_access OR v_role_name = 'Encoder' OR v_role_level = 30)
      ),
      'can_archive', (COALESCE(v_role_level, 0) >= 100)
    ) AS row_capabilities,
    c.total_count
  FROM paged c
  ORDER BY
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'employee_name'  THEN c.employee_name END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'employee_name'  THEN c.employee_name END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'employee_no'    THEN c.employee_no END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'employee_no'    THEN c.employee_no END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'account_name'   THEN c.account_name END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'account_name'   THEN c.account_name END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'group_name'     THEN c.group_name END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'group_name'     THEN c.group_name END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'store_name'     THEN c.store_name END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'store_name'     THEN c.store_name END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'position_title' THEN c.position_title END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'position_title' THEN c.position_title END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'status'         THEN c.status END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'status'         THEN c.status END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'date_hired'     THEN c.date_hired END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'date_hired'     THEN c.date_hired END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'tenure_months'  THEN c.tenure_months END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'tenure_months'  THEN c.tenure_months END DESC NULLS LAST,
    CASE WHEN v_sort_dir = 'asc'  AND v_sort_by = 'created_at'     THEN c.created_at END ASC NULLS LAST,
    CASE WHEN v_sort_dir = 'desc' AND v_sort_by = 'created_at'     THEN c.created_at END DESC NULLS LAST,
    c.employee_name ASC NULLS LAST;
END;
$$;

COMMENT ON FUNCTION public.list_web_plantilla_employees(
  text, uuid, uuid, uuid, text, text, text, integer, integer, text, text
) IS 'Lists plantilla employees with client filtering, role-scoped security, masking metadata, and pagination support up to 5000 rows.';

REVOKE ALL ON FUNCTION public.list_web_plantilla_employees(text, uuid, uuid, uuid, text, text, text, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_web_plantilla_employees(text, uuid, uuid, uuid, text, text, text, integer, integer, text, text) TO authenticated, service_role;

COMMIT;
