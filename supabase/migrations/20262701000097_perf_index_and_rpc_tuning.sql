-- Migration: 20262701000097_perf_index_and_rpc_tuning.sql
-- Created: 2026-12-12T06:05:00.000Z
-- Description: Performance & index health remediation:
--   1. Add missing gin_trgm_ops indexes on plantilla ("position", store_name,
--      comma-normalized employee_name/employee_no/emploc_no), accounts (account_name),
--      stores (store_name, vcode), and hr_emploc (comma-normalized applicant_name);
--      add partial indexes on plantilla_slots & vacancies; drop unused non-unique indexes.
--   2. Refactor list_web_plantilla_employees to filter/sort/paginate directly over
--      public.plantilla before computing roving_store_count/JSON payloads (eliminating
--      v_plantilla_safe's 11+ per-row correlated subqueries across all 4,980+ rows).
--      Base: 20262701000082_fix_acting_mode_scope_in_hr_emploc_and_plantilla.sql
--   3. Refactor search_global_index to match indexed expressions without redundant
--      upper() wrappers on ILIKE columns while preserving all live dedup/NOT EXISTS logic.
--      Base: live Staging public.search_global_index (20262606000191 + 20262606000212).
--   4. Refactor get_vacancy_penalties to split workforce_assignments 3-way OR into
--      3 targeted EXISTS branches (activating idx_wa_active_*), split vacancies OR
--      lookup, and consolidate slot_history probes into a single scan per slot.
--      Base: 20262701000073_fix_crosscheck_rpcs_rls_initplan_and_perf_indexes.sql

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions;

-- ── 1. Trigram & Partial Indexes + Safe Unused Index Pruning ─────────────────
CREATE INDEX IF NOT EXISTS idx_plantilla_position_trgm
  ON public.plantilla USING gin ("position" extensions.gin_trgm_ops)
  WHERE "position" IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_plantilla_store_name_trgm
  ON public.plantilla USING gin (store_name extensions.gin_trgm_ops)
  WHERE store_name IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_plantilla_emp_name_norm_trgm
  ON public.plantilla USING gin (replace(COALESCE(employee_name, ''), ',', ' ') extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_plantilla_emp_no_norm_trgm
  ON public.plantilla USING gin (replace(COALESCE(employee_no, ''), ',', ' ') extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_plantilla_emploc_no_norm_trgm
  ON public.plantilla USING gin (replace(COALESCE(emploc_no, ''), ',', ' ') extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_accounts_account_name_trgm
  ON public.accounts USING gin (account_name extensions.gin_trgm_ops)
  WHERE account_name IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stores_store_name_trgm
  ON public.stores USING gin (store_name extensions.gin_trgm_ops)
  WHERE store_name IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_stores_vcode_trgm
  ON public.stores USING gin (COALESCE(vcode, '') extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_hr_emploc_applicant_name_norm_trgm
  ON public.hr_emploc USING gin (replace(COALESCE(applicant_name, ''), ',', ' ') extensions.gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_plantilla_slots_active_not_archived
  ON public.plantilla_slots (account_id, slot_status)
  WHERE COALESCE(is_archived, false) = false;

CREATE INDEX IF NOT EXISTS idx_vacancies_store_account_active
  ON public.vacancies (store_id, account_id, COALESCE(is_archived, false), created_at DESC)
  WHERE deleted_at IS NULL;

-- Drop confirmed-unused non-unique indexes not referenced by any RPC or cron
DROP INDEX IF EXISTS public.idx_plantilla_first_name_trgm;
DROP INDEX IF EXISTS public.idx_plantilla_last_name_trgm;
DROP INDEX IF EXISTS public.idx_possible_ghost_employees_is_archived;

-- ── 2. Optimize list_web_plantilla_employees ─────────────────────────────────
-- Base: 20262701000082_fix_acting_mode_scope_in_hr_emploc_and_plantilla.sql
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

-- ── 3. Optimize search_global_index (Trigram-Indexable ILIKE) ────────────────
-- Base: live Staging public.search_global_index
CREATE OR REPLACE FUNCTION public.search_global_index(p_query text, p_limit integer DEFAULT 50)
RETURNS TABLE(
  result_type text,
  record_id text,
  primary_label text,
  secondary_label text,
  status text,
  matched_field text,
  group_name text,
  account_name text,
  created_at timestamp with time zone,
  navigation_target text,
  navigation_id text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  v_uid             uuid;
  v_profile_id      uuid;
  v_role_name       text;
  v_role_norm       text;
  v_has_full_access bool;
  v_query_clean     text;
  v_pattern         text;
  v_allowed_accts   text[];
BEGIN
  -- ── 1. Auth ──────────────────────────────────────────────────────────────
  v_uid := auth.uid();
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  -- ── 2. Resolve caller profile & role ────────────────────────────────────
  SELECT up.id, r.role_name
  INTO v_profile_id, v_role_name
  FROM users_profile up
  JOIN roles r ON r.id = up.role_id
  WHERE up.auth_user_id = v_uid
  LIMIT 1;

  v_role_norm := _ohm_normalize_role(v_role_name);

  -- ── 3. Access gate: Data Team + superAdmin only ──────────────────────────
  IF v_role_norm NOT IN ('superadmin', 'headadmin', 'encoder') THEN
    RAISE EXCEPTION 'Access denied: Global Search is restricted to Data Team and above';
  END IF;

  -- ── 4. Full-access flag ──────────────────────────────────────────────────
  v_has_full_access := v_role_norm IN ('superadmin', 'headadmin');

  -- ── 5. Sanitize query ────────────────────────────────────────────────────
  v_query_clean := trim(regexp_replace(replace(p_query, ',', ' '), '\s+', ' ', 'g'));

  -- Reject N/A, NA, empty, or < 2 chars
  IF lower(v_query_clean) IN ('n/a', 'na', '') OR char_length(v_query_clean) < 2 THEN
    RETURN;
  END IF;

  v_pattern := '%' || v_query_clean || '%';

  -- ── 6. Resolve allowed accounts for encoder (scoped) ────────────────────
  IF NOT v_has_full_access THEN
    SELECT array_agg(DISTINCT a.account_name)
    INTO v_allowed_accts
    FROM user_scopes us
    LEFT JOIN accounts a ON a.id = us.account_id
    WHERE us.user_id = v_profile_id
      AND a.account_name IS NOT NULL;

    -- Also expand group-level scopes
    SELECT array_cat(
      v_allowed_accts,
      array_agg(DISTINCT a2.account_name)
    )
    INTO v_allowed_accts
    FROM user_scopes us2
    JOIN accounts a2 ON a2.group_id = us2.group_id
    WHERE us2.user_id = v_profile_id
      AND us2.group_id IS NOT NULL
      AND a2.account_name IS NOT NULL;

    IF v_allowed_accts IS NULL OR array_length(v_allowed_accts, 1) = 0 THEN
      RETURN;
    END IF;
  END IF;

  -- ── 7. Union search with priority ordering & lifecycle precedence ─────────
  RETURN QUERY
  WITH

  -- Store match (exact VCODE, exact store name, partial store name/VCODE)
  store_match AS (
    SELECT
      'store'::text                                           AS result_type,
      s.id::text                                              AS record_id,
      s.store_name::text                                      AS primary_label,
      (COALESCE(s.vcode,'') || ' · ' || COALESCE(ac.account_name,''))::text AS secondary_label,
      CASE WHEN COALESCE(s.is_archived, false) OR NOT COALESCE(s.is_active, true) THEN 'Archived' ELSE 'Active' END::text AS status,
      CASE
        WHEN upper(COALESCE(s.vcode,'')) = upper(v_query_clean) THEN 'vcode'
        WHEN s.store_name ILIKE v_pattern THEN 'store_name'
        ELSE 'vcode'
      END::text                                               AS matched_field,
      COALESCE(g.group_name,'')::text                        AS group_name,
      COALESCE(ac.account_name,'')::text                     AS account_name,
      s.created_at::timestamptz                               AS created_at,
      'store'::text                                           AS navigation_target,
      COALESCE(s.vcode, s.id::text)::text                     AS navigation_id,
      CASE
        WHEN upper(COALESCE(s.vcode,'')) = upper(v_query_clean) THEN 1
        WHEN upper(s.store_name) = upper(v_query_clean) THEN 1
        ELSE 2
      END::int                                                AS priority,
      'store::' || lower(s.id::text)                          AS dedup_key
    FROM stores s
    LEFT JOIN accounts ac ON ac.id = s.account_id
    LEFT JOIN groups g ON g.id = ac.group_id
    WHERE (
      upper(COALESCE(s.vcode,'')) = upper(v_query_clean)
      OR s.store_name ILIKE v_pattern
      OR COALESCE(s.vcode,'') ILIKE v_pattern
    )
    AND (v_has_full_access OR ac.account_name = ANY(v_allowed_accts))
  ),

  -- Priority 1: exact VCODE match on vacancies
  vac_exact AS (
    SELECT
      'vacancy'::text,
      v.id::text,
      v.vcode::text                                           AS primary_label,
      (COALESCE(v.position,'') || ' · ' || COALESCE(v.account,''))::text AS secondary_label,
      COALESCE(v.status,'')::text,
      'vcode'::text                                           AS matched_field,
      COALESCE(g.group_name,'')::text,
      COALESCE(v.account,'')::text,
      v.created_at::timestamptz,
      'vacancy'::text                                         AS navigation_target,
      v.vcode::text                                           AS navigation_id,
      1::int                                                  AS priority,
      'vacancy::' || lower(v.vcode)                           AS dedup_key
    FROM vacancies v
    LEFT JOIN accounts ac ON lower(ac.account_name) = lower(COALESCE(v.account,''))
    LEFT JOIN groups g ON g.id = ac.group_id
    WHERE upper(v.vcode) = upper(v_query_clean)
      AND (v_has_full_access OR v.account = ANY(v_allowed_accts))
  ),

  -- Priority 2: exact emploc_no match (Active Emploc only - not yet in Plantilla)
  emploc_exact AS (
    SELECT
      'hr_emploc'::text,
      he.id::text,
      COALESCE(he.emploc_no, he.id::text)::text,
      (COALESCE(he.applicant_name,'') || ' · ' || COALESCE(he.account,''))::text,
      COALESCE(he.status,'')::text,
      'emploc_no'::text,
      ''::text,
      COALESCE(he.account,'')::text,
      he.date_requested::timestamptz,
      'hr_emploc'::text,
      he.id::text,
      2::int,
      'person::' || COALESCE(
        NULLIF(upper(trim(he.emploc_no)), ''),
        upper(trim(COALESCE(he.account,''))) || '::' || upper(trim(he.applicant_name))
      ) AS dedup_key
    FROM hr_emploc he
    WHERE upper(COALESCE(he.emploc_no,'')) = upper(v_query_clean)
      AND (v_has_full_access OR he.account = ANY(v_allowed_accts))
      AND he.status != 'Moved to Plantilla'
      AND NOT EXISTS (
        SELECT 1 FROM plantilla p
        WHERE p.hr_emploc_id = he.id
           OR (he.emploc_no IS NOT NULL AND p.emploc_no = he.emploc_no)
           OR (he.applicant_name IS NOT NULL AND upper(trim(p.employee_name)) = upper(trim(he.applicant_name)))
      )
  ),

  -- Priority 3: Current Plantilla employees (Active, On-Leave, Floating, Deactivation)
  plant_current AS (
    SELECT
      'plantilla'::text,
      p.id::text,
      COALESCE(p.employee_name,'')::text,
      (COALESCE(p.employee_no,'') || ' · ' || COALESCE(p.account,''))::text,
      COALESCE(p.status,'Active')::text,
      CASE
        WHEN replace(COALESCE(p.employee_no,''),',',' ') ILIKE v_pattern THEN 'employee_no'
        WHEN replace(COALESCE(p.emploc_no,''),',',' ') ILIKE v_pattern THEN 'emploc_no'
        ELSE 'employee_name'
      END::text,
      ''::text,
      COALESCE(p.account,'')::text,
      p.created_at::timestamptz,
      'plantilla'::text,
      p.id::text,
      CASE
        WHEN upper(COALESCE(p.employee_no,'')) = upper(v_query_clean) THEN 2
        WHEN upper(COALESCE(p.emploc_no,'')) = upper(v_query_clean) THEN 2
        ELSE 3
      END::int,
      'person::' || COALESCE(
        NULLIF(trim(upper(p.employee_no)), ''),
        NULLIF(trim(upper(p.emploc_no)), ''),
        trim(upper(COALESCE(p.account,''))) || '::' || trim(upper(p.employee_name))
      ) AS dedup_key
    FROM plantilla p
    WHERE (p.status IS NULL OR p.status IN ('Active', 'On-Leave', 'On Leave', 'Floating', 'Deactivation', 'Pending Deactivation'))
      AND (
        replace(COALESCE(p.employee_name,''),',',' ') ILIKE v_pattern
        OR replace(COALESCE(p.employee_no,''),',',' ')  ILIKE v_pattern
        OR replace(COALESCE(p.emploc_no,''),',',' ')  ILIKE v_pattern
      )
      AND (v_has_full_access OR p.account = ANY(v_allowed_accts))
  ),

  -- Priority 4: Inactive/Deactivated Plantilla employees (lower priority than active, deduped per person)
  plant_inactive AS (
    SELECT
      'plantilla'::text,
      p.id::text,
      COALESCE(p.employee_name,'')::text,
      (COALESCE(p.employee_no,'') || ' · ' || COALESCE(p.account,''))::text,
      COALESCE(p.status,'Inactive')::text,
      CASE
        WHEN replace(COALESCE(p.employee_no,''),',',' ') ILIKE v_pattern THEN 'employee_no'
        WHEN replace(COALESCE(p.emploc_no,''),',',' ') ILIKE v_pattern THEN 'emploc_no'
        ELSE 'employee_name'
      END::text,
      ''::text,
      COALESCE(p.account,'')::text,
      p.created_at::timestamptz,
      'plantilla'::text,
      p.id::text,
      CASE
        WHEN upper(COALESCE(p.employee_no,'')) = upper(v_query_clean) THEN 4
        WHEN upper(COALESCE(p.emploc_no,'')) = upper(v_query_clean) THEN 4
        ELSE 5
      END::int,
      'person::' || COALESCE(
        NULLIF(trim(upper(p.employee_no)), ''),
        NULLIF(trim(upper(p.emploc_no)), ''),
        trim(upper(COALESCE(p.account,''))) || '::' || trim(upper(p.employee_name))
      ) AS dedup_key
    FROM plantilla p
    WHERE p.status NOT IN ('Active', 'On-Leave', 'On Leave', 'Floating', 'Deactivation', 'Pending Deactivation')
      AND (
        replace(COALESCE(p.employee_name,''),',',' ') ILIKE v_pattern
        OR replace(COALESCE(p.employee_no,''),',',' ')  ILIKE v_pattern
        OR replace(COALESCE(p.emploc_no,''),',',' ')  ILIKE v_pattern
      )
      AND (v_has_full_access OR p.account = ANY(v_allowed_accts))
  ),

  -- Priority 5: HR Emploc active onboarding candidate match (exclude if already in Plantilla)
  emploc_name AS (
    SELECT
      'hr_emploc'::text,
      he.id::text,
      COALESCE(he.applicant_name,'')::text,
      (COALESCE(he.emploc_no,'') || ' · ' || COALESCE(he.account,''))::text,
      COALESCE(he.status,'')::text,
      'applicant_name'::text,
      ''::text,
      COALESCE(he.account,'')::text,
      he.date_requested::timestamptz,
      'hr_emploc'::text,
      he.id::text,
      6::int,
      'person::' || COALESCE(
        NULLIF(upper(trim(he.emploc_no)), ''),
        upper(trim(COALESCE(he.account,''))) || '::' || upper(trim(he.applicant_name))
      ) AS dedup_key
    FROM hr_emploc he
    WHERE replace(COALESCE(he.applicant_name,''),',',' ') ILIKE v_pattern
      AND upper(COALESCE(he.emploc_no,'')) != upper(v_query_clean)
      AND (v_has_full_access OR he.account = ANY(v_allowed_accts))
      AND he.status != 'Moved to Plantilla'
      AND NOT EXISTS (
        SELECT 1 FROM plantilla p
        WHERE p.hr_emploc_id = he.id
           OR (he.emploc_no IS NOT NULL AND p.emploc_no = he.emploc_no)
           OR (he.applicant_name IS NOT NULL AND upper(trim(p.employee_name)) = upper(trim(he.applicant_name)))
      )
  ),

  -- Priority 6: Vacancy VCODE partial match
  vac_partial AS (
    SELECT
      'vacancy'::text,
      v.id::text,
      v.vcode::text,
      (COALESCE(v.position,'') || ' · ' || COALESCE(v.account,''))::text,
      COALESCE(v.status,'')::text,
      'vcode'::text,
      COALESCE(g.group_name,'')::text,
      COALESCE(v.account,'')::text,
      v.created_at::timestamptz,
      'vacancy'::text,
      v.vcode::text,
      6::int,
      'vacancy::' || lower(v.vcode)                           AS dedup_key
    FROM vacancies v
    LEFT JOIN accounts ac ON lower(ac.account_name) = lower(COALESCE(v.account,''))
    LEFT JOIN groups g ON g.id = ac.group_id
    WHERE v.vcode ILIKE v_pattern
      AND upper(v.vcode) != upper(v_query_clean)
      AND (v_has_full_access OR v.account = ANY(v_allowed_accts))
  ),

  -- Priority 7: Pipeline Applicant name match (exclude if already in HR Emploc or Plantilla)
  applicant_match AS (
    SELECT
      'applicant'::text,
      a.id::text,
      trim(
        COALESCE(a.first_name,'') || ' ' ||
        COALESCE(a.middle_name,'') || ' ' ||
        COALESCE(a.last_name,'')
      )::text,
      (a.vacancy_vcode || ' · ' || COALESCE(a.status,''))::text,
      COALESCE(a.status,'')::text,
      'applicant_name'::text,
      ''::text,
      COALESCE(v.account,'')::text,
      a.created_at::timestamptz,
      'vacancy'::text,
      a.vacancy_vcode::text,
      7::int,
      'person::' || trim(upper(COALESCE(a.first_name,'') || ' ' || COALESCE(a.last_name,''))) AS dedup_key
    FROM applicants a
    LEFT JOIN vacancies v ON v.vcode = a.vacancy_vcode
    WHERE replace(
        trim(COALESCE(a.first_name,'') || ' ' || COALESCE(a.middle_name,'') || ' ' || COALESCE(a.last_name,'')),
        ',', ' '
      ) ILIKE v_pattern
      AND (v_has_full_access OR v.account = ANY(v_allowed_accts))
      AND NOT EXISTS (
        SELECT 1 FROM hr_emploc he WHERE he.applicant_id = a.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM plantilla p
        WHERE p.id = a.linked_plantilla_id
           OR p.hr_emploc_id IN (SELECT he2.id FROM hr_emploc he2 WHERE he2.applicant_id = a.id)
           OR upper(trim(p.employee_name)) = upper(trim(COALESCE(a.first_name,'') || ' ' || COALESCE(a.middle_name,'') || ' ' || COALESCE(a.last_name,'')))
           OR upper(trim(p.employee_name)) = upper(trim(COALESCE(a.last_name,'') || ', ' || COALESCE(a.first_name,'') || ' ' || COALESCE(a.middle_name,'')))
           OR upper(trim(p.employee_name)) = upper(trim(COALESCE(a.last_name,'') || ', ' || COALESCE(a.first_name,'')))
      )
  ),

  -- Priority 8: Vacancy position/account partial match (broadest)
  vac_position AS (
    SELECT
      'vacancy'::text,
      v.id::text,
      v.vcode::text,
      (COALESCE(v.position,'') || ' · ' || COALESCE(v.account,''))::text,
      COALESCE(v.status,'')::text,
      CASE
        WHEN COALESCE(v.account,'') ILIKE v_pattern THEN 'account'
        ELSE 'position'
      END::text,
      COALESCE(g.group_name,'')::text,
      COALESCE(v.account,'')::text,
      v.created_at::timestamptz,
      'vacancy'::text,
      v.vcode::text,
      8::int,
      'vacancy::' || lower(v.vcode)                           AS dedup_key
    FROM vacancies v
    LEFT JOIN accounts ac ON lower(ac.account_name) = lower(COALESCE(v.account,''))
    LEFT JOIN groups g ON g.id = ac.group_id
    WHERE (
      COALESCE(v.position,'') ILIKE v_pattern
      OR COALESCE(v.account,'') ILIKE v_pattern
    )
    AND v.vcode NOT ILIKE v_pattern
    AND (v_has_full_access OR v.account = ANY(v_allowed_accts))
  ),

  combined(result_type, record_id, primary_label, secondary_label, status, matched_field, group_name, account_name, created_at, navigation_target, navigation_id, priority, dedup_key) AS (
    SELECT * FROM store_match
    UNION ALL SELECT * FROM vac_exact
    UNION ALL SELECT * FROM emploc_exact
    UNION ALL SELECT * FROM plant_current
    UNION ALL SELECT * FROM plant_inactive
    UNION ALL SELECT * FROM emploc_name
    UNION ALL SELECT * FROM vac_partial
    UNION ALL SELECT * FROM applicant_match
    UNION ALL SELECT * FROM vac_position
  ),

  -- Deduplicate: keep the single highest-priority (current state) match per person/store/vacancy
  deduped AS (
    SELECT DISTINCT ON (c.dedup_key)
      c.result_type,
      c.record_id,
      c.primary_label,
      c.secondary_label,
      c.status,
      c.matched_field,
      c.group_name,
      c.account_name,
      c.created_at,
      c.navigation_target,
      c.navigation_id,
      c.priority
    FROM combined c
    ORDER BY c.dedup_key, c.priority ASC, c.created_at DESC NULLS LAST
  )

  SELECT
    d.result_type,
    d.record_id,
    d.primary_label,
    d.secondary_label,
    d.status,
    d.matched_field,
    d.group_name,
    d.account_name,
    d.created_at,
    d.navigation_target,
    d.navigation_id
  FROM deduped d
  ORDER BY d.priority ASC, d.created_at DESC NULLS LAST
  LIMIT p_limit;
END;
$function$;

REVOKE ALL ON FUNCTION public.search_global_index(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_global_index(text, integer) TO authenticated;

-- ── 4. Optimize get_vacancy_penalties ────────────────────────────────────────
-- Base: 20262701000073_fix_crosscheck_rpcs_rls_initplan_and_perf_indexes.sql
CREATE OR REPLACE FUNCTION public.get_vacancy_penalties(
  p_account_id uuid DEFAULT NULL::uuid,
  p_month text DEFAULT NULL::text,
  p_include_unconfigured boolean DEFAULT false
)
RETURNS TABLE(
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
SET search_path TO 'public'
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
        vc.id,
        vc.vcode,
        vc.store_name,
        vc.position,
        vc.vacant_date,
        vc.source_plantilla_id
      FROM (
        SELECT
          v.id, v.vcode, v.store_name, v.position, v.vacant_date, v.source_plantilla_id,
          v.is_archived, v.created_at
        FROM public.vacancies v
        WHERE ps.legacy_vcode IS NOT NULL
          AND v.deleted_at IS NULL
          AND v.vcode = ps.legacy_vcode
        UNION ALL
        SELECT
          v.id, v.vcode, v.store_name, v.position, v.vacant_date, v.source_plantilla_id,
          v.is_archived, v.created_at
        FROM public.vacancies v
        WHERE ps.legacy_vcode IS NULL
          AND v.deleted_at IS NULL
          AND v.store_id = ps.store_id
          AND v.account_id = ps.account_id
      ) vc
      ORDER BY COALESCE(vc.is_archived, false) ASC, vc.created_at DESC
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
                sh_agg.last_settled_at IS NULL
                OR bs.vacancy_vacant_date >= (sh_agg.last_settled_at AT TIME ZONE 'Asia/Manila')::date
              )
            THEN LEAST(bs.vacancy_vacant_date, COALESCE(sh_agg.first_open_date, bs.vacancy_vacant_date))
            ELSE COALESCE(
              sh_agg.first_open_date,
              GREATEST(
                bs.slot_created_date,
                COALESCE((sh_agg.last_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
              )
            )
          END
        ELSE
          COALESCE(
            sh_agg.open_before_end,
            GREATEST(
              bs.slot_created_date,
              COALESCE((sh_agg.prior_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
            )
          )
      END AS slot_vacant_start,
      CASE
        WHEN bs.slot_status IN ('open', 'pipeline', 'hr_processing') THEN v_m_end
        ELSE LEAST(((sh_agg.end_transition_at AT TIME ZONE 'Asia/Manila')::date - 1), v_m_end)
      END AS slot_vacant_end
    FROM base_slots bs
    LEFT JOIN LATERAL (
      WITH sh_rows AS (
        SELECT sh.created_at, sh.old_value, sh.new_value
        FROM public.slot_history sh
        WHERE sh.slot_id = bs.slot_id
      ),
      settled_calc AS (
        SELECT
          COALESCE(
            MIN(r.created_at) FILTER (
              WHERE bs.slot_status IN ('occupied', 'closed', 'hc_reduced')
                AND r.old_value IN ('open', 'pipeline', 'hr_processing')
                AND r.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
                AND (r.created_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
            ),
            CASE
              WHEN bs.slot_status IN ('closed', 'hc_reduced')
                AND bs.slot_closed_at IS NOT NULL
                AND (bs.slot_closed_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
              THEN bs.slot_closed_at
              ELSE NULL::timestamptz
            END
          ) AS end_transition_at,
          MAX(r.created_at) FILTER (
            WHERE r.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
          ) AS last_settled_at
        FROM sh_rows r
      ),
      prior_calc AS (
        SELECT
          sc.end_transition_at,
          sc.last_settled_at,
          MAX(r.created_at) FILTER (
            WHERE sc.end_transition_at IS NOT NULL
              AND r.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
              AND r.created_at < sc.end_transition_at
          ) AS prior_settled_at
        FROM settled_calc sc
        LEFT JOIN sh_rows r ON true
        GROUP BY sc.end_transition_at, sc.last_settled_at
      )
      SELECT
        pc.end_transition_at,
        pc.last_settled_at,
        pc.prior_settled_at,
        MIN((r.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE bs.slot_status IN ('open', 'pipeline', 'hr_processing')
            AND r.new_value IN ('open', 'pipeline', 'hr_processing')
            AND r.created_at >= COALESCE(pc.last_settled_at, '-infinity'::timestamptz)
        ) AS first_open_date,
        MIN((r.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE pc.end_transition_at IS NOT NULL
            AND r.new_value IN ('open', 'pipeline', 'hr_processing')
            AND r.created_at < pc.end_transition_at
            AND r.created_at >= COALESCE(pc.prior_settled_at, '-infinity'::timestamptz)
        ) AS open_before_end
      FROM prior_calc pc
      LEFT JOIN sh_rows r ON true
      GROUP BY pc.end_transition_at, pc.last_settled_at, pc.prior_settled_at
    ) sh_agg ON true
    WHERE (
      bs.slot_status IN ('open', 'pipeline', 'hr_processing')
      OR sh_agg.end_transition_at IS NOT NULL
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
        AND (
          (vd.vacancy_id IS NOT NULL AND EXISTS (
            SELECT 1
            FROM public.workforce_assignments wa
            WHERE wa.deleted_at IS NULL
              AND wa.status IN ('Active', 'Approved')
              AND wa.covered_vacancy_id IS NOT NULL
              AND wa.covered_vacancy_id = vd.vacancy_id
              AND vd.day_date BETWEEN wa.start_date AND wa.end_date
          ))
          OR (vd.source_plantilla_id IS NOT NULL AND EXISTS (
            SELECT 1
            FROM public.workforce_assignments wa
            WHERE wa.deleted_at IS NULL
              AND wa.status IN ('Active', 'Approved')
              AND wa.covered_plantilla_id IS NOT NULL
              AND wa.covered_plantilla_id = vd.source_plantilla_id
              AND vd.day_date BETWEEN wa.start_date AND wa.end_date
          ))
          OR (vd.store_id IS NOT NULL AND EXISTS (
            SELECT 1
            FROM public.workforce_assignments wa
            WHERE wa.deleted_at IS NULL
              AND wa.status IN ('Active', 'Approved')
              AND wa.covered_vacancy_id IS NULL
              AND wa.deployment_type = 'Reliever'
              AND wa.assigned_store_id = vd.store_id
              AND vd.day_date BETWEEN wa.start_date AND wa.end_date
          ))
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

-- Refresh planner statistics after index changes
ANALYZE public.plantilla;
ANALYZE public.plantilla_slots;
ANALYZE public.slot_history;
ANALYZE public.hr_emploc;
ANALYZE public.workforce_assignments;
ANALYZE public.vacancies;
ANALYZE public.accounts;
ANALYZE public.stores;

COMMIT;
