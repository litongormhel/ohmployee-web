-- ============================================================================
-- Migration: 20262701000073_fix_crosscheck_rpcs_rls_initplan_and_perf_indexes.sql
-- Purpose:   Database Performance & Index Health Remediation (Staging-verified)
--            1. Fix runtime column bug (a.name / acc.name -> account_name) and
--               add scalar InitPlans in rpc_mika_cross_check & rpc_payroll_cross_check
--               (Base: 20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql)
--            2. Fix RLS InitPlan per-row re-evaluation on plantilla_super_admin_select
--               and workforce_assignments (wa_read_scoped, wa_write_data_team)
--            3. Replace unused upper(employee_name) trigram index (5.2 MB, 0 scans)
--               with raw employee_name gin_trgm_ops index for ILIKE searches; add
--               partial indexes for coverage_group_stores & workforce_assignments
--            4. Pre-compute per-call auth/scope flags in list_web_plantilla_employees
--               (Base: 20261028020000_increase_plantilla_list_limit.sql)
--            5. Materialize day_coverage CTE in get_vacancy_penalties to eliminate
--               4x duplicate workforce_assignments EXISTS subplans
--               (Base: 20262701000047_vacancy_penalty_rates_and_report.sql)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- ── 1. Fix rpc_mika_cross_check & rpc_payroll_cross_check (account_name) ────
-- Base: 20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql
CREATE OR REPLACE FUNCTION public.rpc_mika_cross_check(
  p_rows jsonb
)
RETURNS TABLE (
  employee_no text,
  plantilla_id uuid,
  plantilla_status text,
  plantilla_account text,
  plantilla_store_name text,
  plantilla_position text,
  account_exists boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET statement_timeout = '30s'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_have_full_access() OR public.i_can_view_plantilla()) THEN
    RAISE EXCEPTION 'Access denied: insufficient plantilla read privileges' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH input_rows AS (
    SELECT DISTINCT
      NULLIF(trim(r.employee_no), '') AS emp_no,
      NULLIF(trim(r.account), '') AS acct_name
    FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
      employee_no text,
      account text
    )
    WHERE NULLIF(trim(r.employee_no), '') IS NOT NULL
  )
  SELECT
    i.emp_no AS employee_no,
    p.id AS plantilla_id,
    p.status AS plantilla_status,
    a.account_name AS plantilla_account,
    p.store_name AS plantilla_store_name,
    p.position AS plantilla_position,
    EXISTS (
      SELECT 1
      FROM public.accounts acc
      WHERE acc.status = 'Active'
        AND lower(trim(acc.account_name)) = lower(COALESCE(i.acct_name, ''))
        AND (
          (SELECT public.i_have_full_access())
          OR acc.id = ANY((SELECT public.get_my_allowed_account_ids())::uuid[])
        )
    ) AS account_exists
  FROM input_rows i
  LEFT JOIN public.plantilla p
    ON p.employee_no = i.emp_no
   AND COALESCE(p.is_deleted, false) = false
   AND (
     (SELECT public.i_have_full_access())
     OR p.account_id = ANY((SELECT public.get_my_allowed_account_ids())::uuid[])
   )
  LEFT JOIN public.accounts a
    ON a.id = p.account_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_mika_cross_check(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_mika_cross_check(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.rpc_payroll_cross_check(
  p_rows jsonb
)
RETURNS TABLE (
  employee_no text,
  plantilla_id uuid,
  plantilla_full_name text,
  plantilla_status text,
  plantilla_account text,
  plantilla_store_name text,
  plantilla_position text,
  is_matched boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET statement_timeout = '30s'
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_have_full_access() OR public.i_can_view_plantilla()) THEN
    RAISE EXCEPTION 'Access denied: insufficient plantilla read privileges' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH input_rows AS (
    SELECT DISTINCT
      NULLIF(trim(r.employee_no), '') AS emp_no
    FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
      employee_no text
    )
    WHERE NULLIF(trim(r.employee_no), '') IS NOT NULL
  )
  SELECT
    i.emp_no AS employee_no,
    p.id AS plantilla_id,
    concat_ws(' ', p.first_name, NULLIF(p.middle_name, ''), p.last_name) AS plantilla_full_name,
    p.status AS plantilla_status,
    a.account_name AS plantilla_account,
    p.store_name AS plantilla_store_name,
    p.position AS plantilla_position,
    (p.id IS NOT NULL) AS is_matched
  FROM input_rows i
  LEFT JOIN public.plantilla p
    ON p.employee_no = i.emp_no
   AND COALESCE(p.is_deleted, false) = false
   AND (
     (SELECT public.i_have_full_access())
     OR p.account_id = ANY((SELECT public.get_my_allowed_account_ids())::uuid[])
   )
  LEFT JOIN public.accounts a
    ON a.id = p.account_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_payroll_cross_check(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_payroll_cross_check(jsonb) TO authenticated;

-- ── 2. RLS InitPlan Wrapping on plantilla & workforce_assignments ───────────
DROP POLICY IF EXISTS plantilla_super_admin_select ON public.plantilla;
CREATE POLICY plantilla_super_admin_select
  ON public.plantilla
  FOR SELECT
  TO authenticated
  USING ((SELECT public.is_super_admin()));

DROP POLICY IF EXISTS wa_read_scoped ON public.workforce_assignments;
CREATE POLICY wa_read_scoped
  ON public.workforce_assignments
  FOR SELECT
  TO authenticated
  USING (
    ((SELECT public.get_my_role_level()) = ANY (ARRAY[100, 90, 30]))
    OR (SELECT public.i_have_full_access())
    OR (
      (SELECT public.get_my_role_level()) >= 40
      AND (SELECT public.get_my_role_level()) <= 70
      AND assigned_account_id = ANY ((SELECT public.get_my_allowed_account_ids())::uuid[])
      AND public.can_view_pool_employee(employee_id)
    )
  );

DROP POLICY IF EXISTS wa_write_data_team ON public.workforce_assignments;
CREATE POLICY wa_write_data_team
  ON public.workforce_assignments
  FOR ALL
  TO authenticated
  USING (
    ((SELECT public.get_my_role_level()) = ANY (ARRAY[100, 90, 30]))
    OR (SELECT public.i_have_full_access())
  )
  WITH CHECK (
    ((SELECT public.get_my_role_level()) = ANY (ARRAY[100, 90, 30]))
    OR (SELECT public.i_have_full_access())
  );

-- ── 3. Performance Indexes (plantilla trigram, coverage_group_stores, WA) ───
CREATE INDEX IF NOT EXISTS idx_plantilla_employee_name_raw_trgm
  ON public.plantilla USING gin (employee_name extensions.gin_trgm_ops)
  WHERE employee_name IS NOT NULL;

DROP INDEX IF EXISTS public.idx_plantilla_employee_name_trgm;

CREATE INDEX IF NOT EXISTS idx_cgs_store_not_archived
  ON public.coverage_group_stores (store_id)
  WHERE COALESCE(is_archived, false) = false;

CREATE INDEX IF NOT EXISTS idx_wa_active_vacancy
  ON public.workforce_assignments (covered_vacancy_id, start_date, end_date)
  WHERE deleted_at IS NULL
    AND status IN ('Active', 'Approved')
    AND covered_vacancy_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wa_active_plantilla
  ON public.workforce_assignments (covered_plantilla_id, start_date, end_date)
  WHERE deleted_at IS NULL
    AND status IN ('Active', 'Approved')
    AND covered_plantilla_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_wa_active_reliever_store
  ON public.workforce_assignments (assigned_store_id, start_date, end_date)
  WHERE deleted_at IS NULL
    AND status IN ('Active', 'Approved')
    AND covered_vacancy_id IS NULL
    AND deployment_type = 'Reliever';

-- ── 4. Pre-Compute Caller Flags in list_web_plantilla_employees ─────────────
-- Base: 20261028020000_increase_plantilla_list_limit.sql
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
  v_role_name        text;
  v_role_level       integer;
  v_has_full_access  boolean := FALSE;
  v_is_ops           boolean := FALSE;
  v_allowed_accounts text[]  := ARRAY[]::text[];
  v_sort_by          text := lower(coalesce(nullif(btrim(p_sort_by), ''), 'employee_name'));
  v_sort_dir         text := lower(coalesce(nullif(btrim(p_sort_dir), ''), 'asc'));
  v_limit            integer := least(greatest(coalesce(p_limit, 50), 1), 5000);
  v_offset           integer := greatest(coalesce(p_offset, 0), 0);
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated: web plantilla list requires a valid session'
      USING ERRCODE = '42501';
  END IF;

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

  v_has_full_access := public.i_have_full_access();
  v_is_ops := public.i_am_ops();
  IF COALESCE(v_role_level, 0) < 90 THEN
    v_allowed_accounts := COALESCE(public.get_my_allowed_accounts(), ARRAY[]::text[]);
  END IF;

  RETURN QUERY
  WITH scoped AS (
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
      COALESCE(p.roving_store_count, 0) AS roving_store_count,
      p.vcode,
      p.hr_emploc_id,
      p.date_hired,
      p.tenure_months,
      p.age,
      COALESCE(p.has_penalty, FALSE) AS has_penalty,
      p.separation_status,
      p.date_of_separation,
      p.created_at,
      p.deactivated_at,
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
      ) AS is_inactive,
      (p.status IN ('Pending Deactivation', 'For Deactivation')) AS is_pending_deactivation,
      (
        p.deactivated_at IS NOT NULL
        OR p.status = 'Deactivated'
        OR lower(coalesce(nullif(btrim(p.separation_status), ''), '')) = 'deactivated'
      ) AS is_deactivated,
      (p.hr_emploc_id IS NOT NULL) AS onboarding_linked,
      (p.sss_no IS NOT NULL OR p.philhealth_no IS NOT NULL
        OR p.pagibig_no IS NOT NULL OR p.atm_no_masked IS NOT NULL) AS has_masked_fields,
      (
        '[]'::jsonb
        || CASE WHEN p.atm_no_masked IS NOT NULL THEN '["atm_no"]'::jsonb ELSE '[]'::jsonb END
        || CASE WHEN p.sss_no IS NOT NULL THEN '["sss_no"]'::jsonb ELSE '[]'::jsonb END
        || CASE WHEN p.philhealth_no IS NOT NULL THEN '["philhealth_no"]'::jsonb ELSE '[]'::jsonb END
        || CASE WHEN p.pagibig_no IS NOT NULL THEN '["pagibig_no"]'::jsonb ELSE '[]'::jsonb END
      ) AS masked_fields,
      jsonb_build_object(
        'is_pending', (p.status IN ('Pending Deactivation', 'For Deactivation')),
        'is_rejected', (p.status = 'Rejected Deactivation'),
        'is_deactivated', (
          p.deactivated_at IS NOT NULL
          OR p.status = 'Deactivated'
          OR lower(coalesce(nullif(btrim(p.separation_status), ''), '')) = 'deactivated'
        ),
        'deactivated_at', p.deactivated_at,
        'deactivation_reason', p.deactivation_reason,
        'display_label', CASE
          WHEN p.status IN ('Pending Deactivation', 'For Deactivation', 'Pending') THEN 'Pending Deactivation'
          WHEN p.status IN ('Rejected Deactivation', 'Rejected') THEN 'Rejected Deactivation'
          WHEN p.deactivated_at IS NOT NULL OR p.status IN ('Deactivated', 'Approved') THEN 'Deactivated'
          ELSE NULL
        END
      ) AS deactivation_overlay,
      jsonb_build_object(
        'can_view_detail', TRUE,
        'can_request_deactivation', (
          p.deactivated_at IS NULL
          AND p.date_of_separation IS NULL
          AND p.status NOT IN ('Pending Deactivation', 'For Deactivation', 'Deactivated')
          AND (v_has_full_access OR v_is_ops)
        ),
        'can_transfer', (
          p.deactivated_at IS NULL
          AND p.date_of_separation IS NULL
          AND lower(coalesce(nullif(btrim(p.status), ''), 'active')) NOT IN (
            'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
          )
          AND (v_has_full_access OR v_role_name = 'Encoder' OR v_role_level = 30)
        ),
        'can_request_deletion', (
          p.deactivated_at IS NULL
          AND p.date_of_separation IS NULL
          AND lower(coalesce(nullif(btrim(p.status), ''), 'active')) NOT IN (
            'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
          )
          AND (v_has_full_access OR v_is_ops)
        ),
        'can_update_employment_status', (
          p.deactivated_at IS NULL
          AND p.date_of_separation IS NULL
          AND lower(coalesce(nullif(btrim(p.status), ''), 'active')) NOT IN (
            'inactive', 'deactivated', 'resigned', 'separated', 'endo', 'terminated'
          )
          AND (v_has_full_access OR v_role_name = 'Encoder' OR v_role_level = 30)
        ),
        'can_archive', (COALESCE(v_role_level, 0) >= 100)
      ) AS row_capabilities
    FROM public.v_plantilla_safe p
    LEFT JOIN public.accounts a ON a.id = p.account_id
    LEFT JOIN public.groups g ON g.id = a.group_id
    WHERE
      p.source_headcount_request_id IS NULL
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
  ),
  filtered AS (
    SELECT s.*
    FROM scoped s
    WHERE
      (p_account_id IS NULL OR s.account_id = p_account_id)
      AND (p_group_id IS NULL OR s.group_id = p_group_id)
      AND (p_store_id IS NULL OR s.store_id = p_store_id)
      AND (p_employment_status IS NULL OR s.status = p_employment_status)
      AND (
        p_deployment IS NULL
        OR (lower(p_deployment) = 'roving' AND s.is_roving)
        OR (lower(p_deployment) = 'stationary' AND NOT s.is_roving)
      )
      AND (
        p_active_state IS NULL
        OR nullif(btrim(p_active_state), '') IS NULL
        OR lower(btrim(p_active_state)) = 'all'
        OR (lower(btrim(p_active_state)) = 'active' AND s.is_active)
        OR (lower(btrim(p_active_state)) = 'inactive' AND s.is_inactive)
      )
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR s.employee_name ILIKE '%' || btrim(p_search) || '%'
        OR s.employee_no ILIKE '%' || btrim(p_search) || '%'
        OR s.vcode ILIKE '%' || btrim(p_search) || '%'
        OR s.position_title ILIKE '%' || btrim(p_search) || '%'
        OR s.store_name ILIKE '%' || btrim(p_search) || '%'
        OR s.account_name ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  counted AS (
    SELECT f.*, count(*) OVER () AS total_count
    FROM filtered f
  )
  SELECT
    c.plantilla_id, c.employee_name, c.employee_no, c.account_id, c.account_name,
    c.group_id, c.group_name, c.store_id, c.store_name, c.province_id,
    c.position_title, c.status, c.deployment_type, c.is_roving, c.roving_store_count,
    c.vcode, c.hr_emploc_id, c.date_hired, c.tenure_months, c.age, c.has_penalty,
    c.separation_status, c.date_of_separation, c.is_active, c.is_inactive,
    c.is_pending_deactivation, c.is_deactivated, c.onboarding_linked,
    c.has_masked_fields, c.masked_fields, c.deactivation_overlay, c.row_capabilities,
    c.total_count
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
  OFFSET v_offset;
END;
$$;

COMMENT ON FUNCTION public.list_web_plantilla_employees(
  text, uuid, uuid, uuid, text, text, text, integer, integer, text, text
) IS 'Lists plantilla employees with client filtering, role-scoped security, masking metadata, and pagination support up to 5000 rows.';

REVOKE ALL ON FUNCTION public.list_web_plantilla_employees(text, uuid, uuid, uuid, text, text, text, integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_web_plantilla_employees(text, uuid, uuid, uuid, text, text, text, integer, integer, text, text) TO authenticated, service_role;

-- ── 5. Materialize day_coverage CTE in get_vacancy_penalties ────────────────
-- Base: 20262701000047_vacancy_penalty_rates_and_report.sql
CREATE OR REPLACE FUNCTION public.get_vacancy_penalties(
  p_account_id uuid DEFAULT NULL,
  p_month text DEFAULT NULL,
  p_include_unconfigured boolean DEFAULT false
)
RETURNS TABLE (
  account_id uuid,
  account_name text,
  store_id uuid,
  store_name text,
  vcode text,
  "position" text,
  daily_rate numeric,
  total_vacant_days bigint,
  covered_days bigint,
  uncovered_days bigint,
  total_penalty numeric,
  mother_account text,
  slot_id uuid,
  slot_ordinal smallint,
  slot_status text,
  is_roving boolean,
  hc_share numeric,
  grace_days bigint,
  billable_days bigint,
  effective_daily_rate numeric,
  rate_source text,
  vacant_start date,
  vacant_end date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date;
  v_month text := COALESCE(NULLIF(trim(p_month), ''), to_char(v_today, 'YYYY-MM'));
  v_m_start date;
  v_m_end date;
  v_is_data_team boolean;
  v_allowed_account_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.auth_user_id = auth.uid()
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
      AND COALESCE(up.is_active, true) = true
      AND up.archived_at IS NULL
  )
  INTO v_is_data_team;

  v_allowed_account_ids := public.get_my_allowed_account_ids();

  v_m_start := to_date(v_month || '-01', 'YYYY-MM-DD');
  v_m_end := LEAST((v_m_start + INTERVAL '1 month - 1 day')::date, v_today);

  IF v_m_end < v_m_start THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH base_slots AS (
    SELECT
      ps.id AS slot_id,
      ps.account_id,
      a.account_name,
      ps.store_id,
      COALESCE(NULLIF(TRIM(s.store_name), ''), NULLIF(TRIM(vac.store_name), ''), 'Unknown Store') AS store_name,
      UPPER(TRIM(COALESCE(s.mother_account, ''))) AS norm_mother_account,
      COALESCE(NULLIF(TRIM(ps.legacy_vcode), ''), NULLIF(TRIM(vac.vcode), ''), 'UNASSIGNED') AS vcode,
      COALESCE(NULLIF(TRIM(ps.position), ''), NULLIF(TRIM(vac.position), ''), 'Unassigned Position') AS "position",
      COALESCE(ps.slot_ordinal, 1)::smallint AS slot_ordinal,
      ps.slot_status,
      COALESCE(ps.is_roving, false) AS is_roving,
      CASE
        WHEN COALESCE(ps.is_roving, false) THEN COALESCE(cg_share.hc_share, 1.00)::numeric
        ELSE 1.00::numeric
      END AS hc_share,
      (ps.created_at AT TIME ZONE 'Asia/Manila')::date AS slot_created_date,
      ps.closed_at AS slot_closed_at,
      vac.id AS vacancy_id,
      vac.vacant_date::date AS vacancy_vacant_date,
      vac.source_plantilla_id
    FROM public.plantilla_slots ps
    JOIN public.accounts a ON a.id = ps.account_id
    LEFT JOIN public.stores s ON s.id = ps.store_id
    LEFT JOIN LATERAL (
      SELECT
        v.id,
        v.vcode,
        v.store_name,
        v.position,
        v.vacant_date,
        v.source_plantilla_id
      FROM public.vacancies v
      WHERE v.deleted_at IS NULL
        AND (
          (ps.legacy_vcode IS NOT NULL AND v.vcode = ps.legacy_vcode)
          OR (ps.legacy_vcode IS NULL AND v.store_id = ps.store_id AND v.account_id = ps.account_id)
        )
      ORDER BY COALESCE(v.is_archived, false) ASC, v.created_at DESC
      LIMIT 1
    ) vac ON true
    LEFT JOIN LATERAL (
      SELECT cgs.hc_share
      FROM public.coverage_group_stores cgs
      JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
      WHERE COALESCE(ps.is_roving, false) = true
        AND cgs.store_id = ps.store_id
        AND COALESCE(cgs.is_archived, false) = false
        AND COALESCE(cg.is_archived, false) = false
        AND COALESCE(cg.status, 'open') NOT IN ('closed', 'dissolved', 'archived')
      ORDER BY (CASE WHEN cg.account_id = ps.account_id THEN 0 ELSE 1 END) ASC, cg.created_at DESC
      LIMIT 1
    ) cg_share ON true
    WHERE COALESCE(ps.is_archived, false) = false
      AND COALESCE(a.is_active, true) = true
      AND (v_is_data_team OR ps.account_id = ANY(v_allowed_account_ids))
      AND (p_account_id IS NULL OR ps.account_id = p_account_id)
  ),
  slot_windows AS (
    SELECT
      bs.*,
      CASE
        WHEN bs.slot_status IN ('open', 'pipeline', 'hr_processing') THEN
          CASE
            WHEN bs.vacancy_vacant_date IS NOT NULL
              AND (
                open_hist.last_settled_at IS NULL
                OR bs.vacancy_vacant_date >= (open_hist.last_settled_at AT TIME ZONE 'Asia/Manila')::date
              )
            THEN LEAST(bs.vacancy_vacant_date, COALESCE(open_hist.first_open_date, bs.vacancy_vacant_date))
            ELSE COALESCE(
              open_hist.first_open_date,
              GREATEST(
                bs.slot_created_date,
                COALESCE((open_hist.last_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
              )
            )
          END
        ELSE
          COALESCE(
            settled_open.open_before_end,
            GREATEST(
              bs.slot_created_date,
              COALESCE((settled_open.prior_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
            )
          )
      END AS slot_vacant_start,
      CASE
        WHEN bs.slot_status IN ('open', 'pipeline', 'hr_processing') THEN v_m_end
        ELSE LEAST(((settled_hist.end_transition_at AT TIME ZONE 'Asia/Manila')::date - 1), v_m_end)
      END AS slot_vacant_end
    FROM base_slots bs
    LEFT JOIN LATERAL (
      SELECT
        MAX(sh.created_at) FILTER (WHERE sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')) AS last_settled_at,
        MIN((sh.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE sh.new_value IN ('open', 'pipeline', 'hr_processing')
            AND sh.created_at >= COALESCE(
              (
                SELECT MAX(sh2.created_at)
                FROM public.slot_history sh2
                WHERE sh2.slot_id = bs.slot_id
                  AND sh2.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
              ),
              '-infinity'::timestamptz
            )
        ) AS first_open_date
      FROM public.slot_history sh
      WHERE bs.slot_status IN ('open', 'pipeline', 'hr_processing')
        AND sh.slot_id = bs.slot_id
    ) open_hist ON bs.slot_status IN ('open', 'pipeline', 'hr_processing')
    LEFT JOIN LATERAL (
      SELECT end_ts AS end_transition_at
      FROM (
        SELECT sh.created_at AS end_ts
        FROM public.slot_history sh
        WHERE bs.slot_status IN ('occupied', 'closed', 'hc_reduced')
          AND sh.slot_id = bs.slot_id
          AND sh.old_value IN ('open', 'pipeline', 'hr_processing')
          AND sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
          AND (sh.created_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
        UNION ALL
        SELECT bs.slot_closed_at AS end_ts
        WHERE bs.slot_status IN ('closed', 'hc_reduced')
          AND bs.slot_closed_at IS NOT NULL
          AND (bs.slot_closed_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
          AND NOT EXISTS (
            SELECT 1
            FROM public.slot_history sh_any
            WHERE sh_any.slot_id = bs.slot_id
              AND sh_any.old_value IN ('open', 'pipeline', 'hr_processing')
              AND sh_any.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
              AND (sh_any.created_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
          )
      ) candidates
      ORDER BY end_ts ASC
      LIMIT 1
    ) settled_hist ON bs.slot_status IN ('occupied', 'closed', 'hc_reduced')
    LEFT JOIN LATERAL (
      SELECT
        MAX(sh.created_at) FILTER (
          WHERE sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
            AND sh.created_at < settled_hist.end_transition_at
        ) AS prior_settled_at,
        MIN((sh.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE sh.new_value IN ('open', 'pipeline', 'hr_processing')
            AND sh.created_at < settled_hist.end_transition_at
            AND sh.created_at >= COALESCE(
              (
                SELECT MAX(sh2.created_at)
                FROM public.slot_history sh2
                WHERE sh2.slot_id = bs.slot_id
                  AND sh2.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
                  AND sh2.created_at < settled_hist.end_transition_at
              ),
              '-infinity'::timestamptz
            )
        ) AS open_before_end
      FROM public.slot_history sh
      WHERE settled_hist.end_transition_at IS NOT NULL
        AND sh.slot_id = bs.slot_id
    ) settled_open ON settled_hist.end_transition_at IS NOT NULL
    WHERE (
      bs.slot_status IN ('open', 'pipeline', 'hr_processing')
      OR settled_hist.end_transition_at IS NOT NULL
    )
  ),
  active_slot_windows AS (
    SELECT *
    FROM slot_windows sw
    WHERE sw.slot_vacant_start IS NOT NULL
      AND sw.slot_vacant_end IS NOT NULL
      AND sw.slot_vacant_start <= sw.slot_vacant_end
      AND sw.slot_vacant_start <= v_m_end
      AND sw.slot_vacant_end >= v_m_start
  ),
  vacant_days AS (
    SELECT
      asw.*,
      gs::date AS day_date,
      COALESCE(rate_pick.daily_penalty, 0::numeric) AS day_rate,
      COALESCE(rate_pick.grace_period_days, 0) AS day_grace_period,
      COALESCE(rate_pick.rate_source, 'unconfigured') AS day_rate_source
    FROM active_slot_windows asw
    CROSS JOIN LATERAL generate_series(
      GREATEST(asw.slot_vacant_start, v_m_start),
      LEAST(asw.slot_vacant_end, v_m_end),
      INTERVAL '1 day'
    ) AS gs
    LEFT JOIN LATERAL (
      SELECT
        r.daily_penalty,
        r.grace_period_days,
        CASE
          WHEN r.mother_account = asw.norm_mother_account AND asw.norm_mother_account <> '' THEN 'account_mother'
          ELSE 'account_default'
        END AS rate_source
      FROM public.vacancy_penalty_rates r
      WHERE r.account_id = asw.account_id
        AND r.is_active = true
        AND r.effective_date <= gs::date
        AND (
          r.mother_account = ''
          OR (asw.norm_mother_account <> '' AND r.mother_account = asw.norm_mother_account)
        )
      ORDER BY
        (CASE WHEN r.mother_account = asw.norm_mother_account AND asw.norm_mother_account <> '' THEN 0 ELSE 1 END) ASC,
        r.effective_date DESC,
        r.updated_at DESC
      LIMIT 1
    ) rate_pick ON true
  ),
  day_coverage AS MATERIALIZED (
    SELECT
      vd.*,
      ((vd.day_date - vd.slot_vacant_start) < vd.day_grace_period) AS is_grace,
      (
        NOT ((vd.day_date - vd.slot_vacant_start) < vd.day_grace_period)
        AND EXISTS (
          SELECT 1
          FROM public.workforce_assignments wa
          WHERE wa.deleted_at IS NULL
            AND wa.status IN ('Active', 'Approved')
            AND vd.day_date BETWEEN wa.start_date AND wa.end_date
            AND (
              (vd.vacancy_id IS NOT NULL AND wa.covered_vacancy_id = vd.vacancy_id)
              OR (vd.source_plantilla_id IS NOT NULL AND wa.covered_plantilla_id = vd.source_plantilla_id)
              OR (
                wa.covered_vacancy_id IS NULL
                AND vd.store_id IS NOT NULL
                AND wa.assigned_store_id = vd.store_id
                AND wa.deployment_type = 'Reliever'
              )
            )
        )
      ) AS is_covered
    FROM vacant_days vd
  ),
  day_billed AS (
    SELECT
      dc.*,
      CASE
        WHEN dc.is_grace OR dc.is_covered THEN 0::numeric
        ELSE ROUND(dc.day_rate * dc.hc_share, 2)
      END AS day_penalty
    FROM day_coverage dc
  )
  SELECT
    db.account_id,
    db.account_name,
    db.store_id,
    db.store_name,
    db.vcode,
    db."position",
    (ARRAY_AGG(db.day_rate ORDER BY db.day_date DESC))[1]::numeric AS daily_rate,
    COUNT(*)::bigint AS total_vacant_days,
    COUNT(*) FILTER (WHERE db.is_covered)::bigint AS covered_days,
    COUNT(*) FILTER (WHERE NOT db.is_grace AND NOT db.is_covered)::bigint AS uncovered_days,
    COALESCE(SUM(db.day_penalty), 0)::numeric AS total_penalty,
    NULLIF(db.norm_mother_account, '') AS mother_account,
    db.slot_id,
    db.slot_ordinal,
    db.slot_status,
    db.is_roving,
    db.hc_share,
    COUNT(*) FILTER (WHERE db.is_grace)::bigint AS grace_days,
    COUNT(*) FILTER (WHERE NOT db.is_grace AND NOT db.is_covered)::bigint AS billable_days,
    ROUND(COALESCE((ARRAY_AGG(db.day_rate ORDER BY db.day_date DESC))[1], 0) * db.hc_share, 2)::numeric AS effective_daily_rate,
    (ARRAY_AGG(db.day_rate_source ORDER BY db.day_date DESC))[1]::text AS rate_source,
    db.slot_vacant_start AS vacant_start,
    LEAST(db.slot_vacant_end, v_m_end) AS vacant_end
  FROM day_billed db
  GROUP BY
    db.slot_id,
    db.account_id,
    db.account_name,
    db.norm_mother_account,
    db.store_id,
    db.store_name,
    db.vcode,
    db."position",
    db.slot_ordinal,
    db.slot_status,
    db.is_roving,
    db.hc_share,
    db.slot_vacant_start,
    db.slot_vacant_end
  HAVING (p_include_unconfigured = true OR COALESCE(MAX(db.day_rate), 0) > 0)
  ORDER BY
    db.account_name ASC,
    COALESCE(NULLIF(db.norm_mother_account, ''), 'ZZZZ') ASC,
    db.store_name ASC,
    db.vcode ASC,
    db.slot_ordinal ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_vacancy_penalties(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_vacancy_penalties(uuid, text, boolean) TO authenticated, service_role;
