-- Migration: 20262701000147_optimize_fn_dashboard_metrics.sql
-- Created: 2026-12-16
-- Description:
--   Optimize public.fn_dashboard_metrics(uuid, uuid) to eliminate full-table scans
--   and correlated HRCO/CG subplans inside vw_vacancy_list and consolidate sequential
--   KPI & approval/security queries while preserving 100% identical JSONB output.
--   Base: 20262701000142_align_dashboard_cencom_vacancy_open_counts.sql

BEGIN;

-- ============================================================================
-- 1. Surgical Partial Indexes for Dashboard Hot Paths
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_plantilla_active_live_account
  ON public.plantilla (account_id)
  WHERE status = 'Active'
    AND COALESCE(is_deleted, false) = false
    AND COALESCE(is_archived, false) = false;

CREATE INDEX IF NOT EXISTS idx_plantilla_active_live_vcode
  ON public.plantilla (vcode)
  WHERE status = 'Active'
    AND COALESCE(is_deleted, false) = false
    AND COALESCE(is_archived, false) = false
    AND vcode IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hr_emploc_pending_queue_account
  ON public.hr_emploc (account_id)
  WHERE deleted_at IS NULL
    AND hr_status IN ('Pending', 'For Emploc', 'For Correction', 'For Review');

CREATE INDEX IF NOT EXISTS idx_stores_hrco_user_id
  ON public.stores (id, hrco_user_id)
  WHERE hrco_user_id IS NOT NULL;

-- ============================================================================
-- 2. Optimize public.fn_dashboard_metrics(uuid, uuid)
--    Base: 20262701000142_align_dashboard_cencom_vacancy_open_counts.sql
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_dashboard_metrics(
  p_account_id uuid DEFAULT NULL::uuid,
  p_group_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_uid             uuid := auth.uid();
  v_role_level           integer;
  v_is_admin             boolean;
  v_allowed_acc_ids      uuid[];
  v_allowed_acc_names    text[];

  v_open_vacancies       bigint := 0;
  v_emploc_pending       bigint := 0;
  v_active_plantilla     bigint := 0;
  v_understaffed_stores  bigint := 0;
  v_active_sla_breaches  bigint := 0;
  v_pending_approvals    bigint := NULL;
  v_admin_approvals      bigint := NULL;
  v_security_event_count bigint := NULL;
  v_ghost_employee_count bigint := 0;
  v_unassigned_vacancies bigint := 0;
  v_assigned_vacancies   bigint := 0;
BEGIN
  IF v_auth_uid IS NULL THEN
    IF (auth.jwt() ->> 'role') = 'service_role' OR session_user = 'postgres' THEN
      v_is_admin := true;
    ELSE
      RAISE EXCEPTION 'unauthenticated: dashboard metrics requires a valid session'
        USING ERRCODE = '42501';
    END IF;
  ELSE
    v_role_level := COALESCE(public.get_my_role_level(), 0);
    v_is_admin := (v_role_level >= 90);

    IF NOT EXISTS (
      SELECT 1 FROM public.users_profile
      WHERE auth_user_id = v_auth_uid
        AND is_active = true
        AND archived_at IS NULL
    ) THEN
      RAISE EXCEPTION 'forbidden: dashboard caller is not authorized'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- Determine account filtering scope
  IF v_is_admin THEN
    IF p_account_id IS NOT NULL THEN
      v_allowed_acc_ids := ARRAY[p_account_id];
    ELSIF p_group_id IS NOT NULL THEN
      SELECT array_agg(id) INTO v_allowed_acc_ids
      FROM public.accounts
      WHERE group_id = p_group_id AND is_active = true;
    ELSE
      v_allowed_acc_ids := NULL; -- All accounts
    END IF;
  ELSE
    v_allowed_acc_ids := public.get_my_allowed_account_ids();
    IF p_account_id IS NOT NULL THEN
      IF NOT (p_account_id = ANY(COALESCE(v_allowed_acc_ids, ARRAY[]::uuid[]))) THEN
        RAISE EXCEPTION 'forbidden: account is out of scope' USING ERRCODE = '42501';
      END IF;
      v_allowed_acc_ids := ARRAY[p_account_id];
    ELSIF p_group_id IS NOT NULL THEN
      SELECT array_agg(a.id) INTO v_allowed_acc_ids
      FROM public.accounts a
      WHERE a.group_id = p_group_id
        AND a.is_active = true
        AND a.id = ANY(COALESCE(v_allowed_acc_ids, ARRAY[]::uuid[]));
    END IF;
  END IF;

  IF v_allowed_acc_ids IS NOT NULL THEN
    v_allowed_acc_names := public.get_my_allowed_accounts();
  END IF;

  -- 1–5. Consolidated Operational KPIs (1:1 parity with vw_vacancy_list / get_web_vacancy_summary)
  --      Eliminates vw_vacancy_list full-table scans & correlated HRCO/CG subplans,
  --      shares a single vacancies scan across Open Vacancies and Under-Staffed Stores,
  --      and combines HR Emploc, Active Plantilla, and SLA Breaches into one SPI query.
  WITH cg_slot_agg AS MATERIALIZED (
    SELECT
      cs.coverage_group_id,
      bool_or(cs.slot_status IN ('pipeline', 'hr_processing', 'active')) AS has_busy_slot,
      count(*) FILTER (WHERE cs.slot_status = 'open')::bigint AS open_slot_cnt
    FROM public.coverage_slots cs
    GROUP BY cs.coverage_group_id
  ),
  store_cg AS (
    SELECT
      cgs.store_id,
      bool_or(lower(coalesce(cg.status, '')) IN ('active', 'approved')) AS has_active_approved_cg,
      bool_or(cgs.archived_at IS NULL AND cg.archived_at IS NULL AND COALESCE(csa.has_busy_slot, false)) AS has_busy_cg_slot,
      (array_agg(cg.id ORDER BY cg.created_at DESC) FILTER (WHERE cgs.archived_at IS NULL AND cg.archived_at IS NULL))[1] AS open_cg_id
    FROM public.coverage_group_stores cgs
    JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
    LEFT JOIN cg_slot_agg csa ON csa.coverage_group_id = cg.id
    WHERE cgs.store_id IS NOT NULL
    GROUP BY cgs.store_id
  ),
  active_vacancies AS MATERIALIZED (
    SELECT
      v.id,
      v.vcode,
      v.account_id,
      v.store_id,
      v.group_id,
      v.status,
      v.required_headcount,
      v.hrco_user_id,
      v.hrco_name,
      v.has_pending_closure,
      v.closure_request_status
    FROM public.vacancies v
    WHERE v.deleted_at IS NULL
      AND COALESCE(v.is_archived, false) = false
      AND (v_allowed_acc_ids IS NULL OR v.account_id = ANY(v_allowed_acc_ids))
  ),
  base_vac AS MATERIALIZED (
    SELECT
      av.id,
      av.vcode,
      av.account_id,
      av.store_id,
      av.group_id,
      av.required_headcount,
      av.hrco_user_id,
      av.hrco_name,
      scg.open_cg_id
    FROM active_vacancies av
    LEFT JOIN store_cg scg ON scg.store_id = av.store_id
    WHERE av.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
      AND COALESCE(av.has_pending_closure, false) = false
      AND lower(COALESCE(av.closure_request_status, '')) <> 'pending'
      AND lower(COALESCE(av.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      AND (
        av.vcode LIKE 'CG-%'
        OR av.store_id IS NULL
        OR COALESCE(scg.has_active_approved_cg, false) = false
      )
      AND (
        av.store_id IS NULL
        OR COALESCE(scg.has_busy_cg_slot, false) = false
      )
  ),
  plantilla_stats AS (
    SELECT p.vcode,
      count(*) AS active_plantilla_count
    FROM public.plantilla p
    WHERE p.status = 'Active'
      AND COALESCE(p.is_deleted, false) = false
      AND COALESCE(p.is_archived, false) = false
      AND p.vcode IS NOT NULL
      AND p.vcode IN (SELECT bv.vcode FROM base_vac bv)
    GROUP BY p.vcode
  ),
  applicant_stats AS (
    SELECT a_1.vacancy_vcode AS vcode,
      count(*) FILTER (WHERE public.fn_is_active_pipeline_status(a_1.status)) AS active_applicant_count,
      count(*) FILTER (WHERE a_1.status = 'Confirmed Onboard') AS confirmed_onboard_count
    FROM public.applicants a_1
    WHERE COALESCE(a_1.is_archived, false) = false
    GROUP BY a_1.vacancy_vcode
  ),
  slot_stats AS (
    SELECT ps.legacy_vcode AS vcode,
      count(*) AS hr_processing_count
    FROM public.plantilla_slots ps
    WHERE ps.slot_status = 'hr_processing'
      AND ps.closed_at IS NULL
      AND ps.legacy_vcode IS NOT NULL
    GROUP BY ps.legacy_vcode
  ),
  hr_emploc_stats AS (
    SELECT he.vcode,
      count(*) AS active_hr_emploc_count
    FROM public.hr_emploc he
    WHERE he.deleted_at IS NULL
      AND he.vcode IS NOT NULL
      AND he.status <> 'Moved to Plantilla'
      AND he.hr_status <> 'Transferred'
      AND COALESCE(he.status, '') <> ALL (ARRAY['Backout', 'Rejected'])
    GROUP BY he.vcode
  ),
  vcr_pending AS (
    SELECT DISTINCT vcr.vacancy_vcode
    FROM public.vacancy_closure_requests vcr
    WHERE lower(vcr.status) = 'pending'
  ),
  open_eligible AS MATERIALIZED (
    SELECT
      bv.vcode,
      bv.account_id,
      bv.store_id,
      bv.group_id,
      bv.hrco_user_id,
      bv.hrco_name AS raw_hrco_name,
      bv.open_cg_id,
      GREATEST(0,
        GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric)::integer
        - COALESCE(ps.active_plantilla_count, 0::bigint)::integer
        - COALESCE(GREATEST(ss.hr_processing_count, ap.confirmed_onboard_count, he.active_hr_emploc_count), 0::bigint)::integer
        - COALESCE(ap.active_applicant_count, 0::bigint)
      )::bigint AS row_open_hc
    FROM base_vac bv
    LEFT JOIN plantilla_stats ps ON ps.vcode = bv.vcode
    LEFT JOIN applicant_stats ap ON ap.vcode = bv.vcode
    LEFT JOIN slot_stats ss ON ss.vcode = bv.vcode
    LEFT JOIN hr_emploc_stats he ON he.vcode = bv.vcode
    LEFT JOIN vcr_pending vcr ON vcr.vacancy_vcode = bv.vcode
    WHERE (
      GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric)::integer
      - COALESCE(ps.active_plantilla_count, 0::bigint)::integer
      - COALESCE(GREATEST(ss.hr_processing_count, ap.confirmed_onboard_count, he.active_hr_emploc_count), 0::bigint)::integer
      - COALESCE(ap.active_applicant_count, 0::bigint)
    ) > 0
      AND lower(
        CASE
          WHEN COALESCE(ps.active_plantilla_count, 0::bigint)::numeric >= GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric) THEN 'Hired'
          WHEN vcr.vacancy_vcode IS NOT NULL THEN 'For Closure'
          WHEN (COALESCE(ps.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(ap.confirmed_onboard_count, 0::bigint), COALESCE(he.active_hr_emploc_count, 0::bigint)))::numeric >= GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric)
               AND COALESCE(ap.active_applicant_count, 0::bigint) = 0 THEN 'Hired'
          WHEN (COALESCE(ps.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(ap.confirmed_onboard_count, 0::bigint), COALESCE(he.active_hr_emploc_count, 0::bigint)) + COALESCE(ap.active_applicant_count, 0::bigint))::numeric < GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric) THEN 'Open'
          WHEN COALESCE(ap.active_applicant_count, 0::bigint) > 0 THEN 'Pipeline'
          WHEN (COALESCE(ps.active_plantilla_count, 0::bigint) + GREATEST(COALESCE(ap.confirmed_onboard_count, 0::bigint), COALESCE(he.active_hr_emploc_count, 0::bigint)))::numeric >= GREATEST(COALESCE(bv.required_headcount, 1::numeric), 1::numeric) THEN 'Hired'
          ELSE 'Open'
        END
      ) <> 'hired'
  ),
  hrco_profiles AS MATERIALIZED (
    SELECT up.id, up.full_name, up.archived_at
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.is_active = true
      AND r.role_name = 'HRCO'
  ),
  hrco_scopes AS MATERIALIZED (
    SELECT us.account_id, us.group_id, us.created_at, hp.full_name
    FROM public.user_scopes us
    JOIN hrco_profiles hp ON hp.id = us.user_id AND hp.archived_at IS NULL
    WHERE us.account_id IS NOT NULL
       OR (us.account_id IS NULL AND us.group_id IS NOT NULL)
  ),
  acc_hrco AS (
    SELECT DISTINCT ON (hs.account_id)
      hs.account_id,
      hs.full_name
    FROM hrco_scopes hs
    WHERE hs.account_id IS NOT NULL
    ORDER BY hs.account_id, hs.created_at
  ),
  grp_hrco AS (
    SELECT DISTINCT ON (hs.group_id)
      hs.group_id,
      hs.full_name
    FROM hrco_scopes hs
    WHERE hs.account_id IS NULL
      AND hs.group_id IS NOT NULL
    ORDER BY hs.group_id, hs.created_at
  ),
  stores_hrco AS (
    SELECT st.id, st.hrco_user_id
    FROM public.stores st
    WHERE st.hrco_user_id IS NOT NULL
  ),
  open_dedup AS (
    SELECT
      COALESCE(
        ah.full_name,
        gh.full_name,
        hp_h.full_name,
        hp_st.full_name,
        hp_a.full_name,
        NULLIF(btrim(oe.raw_hrco_name), '')
      ) AS hrco_name,
      CASE
        WHEN oe.open_cg_id IS NULL THEN oe.row_open_hc
        WHEN ROW_NUMBER() OVER (PARTITION BY oe.open_cg_id ORDER BY oe.vcode) = 1 THEN
          GREATEST(1::bigint, COALESCE(csa.open_slot_cnt, 0::bigint))
        ELSE 0::bigint
      END AS effective_open_hc
    FROM open_eligible oe
    LEFT JOIN cg_slot_agg csa ON csa.coverage_group_id = oe.open_cg_id
    LEFT JOIN public.accounts a ON a.id = oe.account_id
    LEFT JOIN stores_hrco st ON st.id = oe.store_id
    LEFT JOIN acc_hrco ah ON ah.account_id = COALESCE(oe.account_id, a.id)
    LEFT JOIN grp_hrco gh ON gh.group_id = COALESCE(oe.group_id, a.group_id)
    LEFT JOIN hrco_profiles hp_h ON hp_h.id = oe.hrco_user_id
    LEFT JOIN hrco_profiles hp_st ON hp_st.id = st.hrco_user_id
    LEFT JOIN hrco_profiles hp_a ON hp_a.id = a.hrco_user_id
  )
  SELECT
    COALESCE(SUM(od.effective_open_hc), 0)::bigint,
    COALESCE(SUM(od.effective_open_hc) FILTER (
      WHERE od.hrco_name IS NULL OR TRIM(od.hrco_name) = '' OR od.hrco_name = 'Unassigned'
    ), 0)::bigint,
    COALESCE((
      SELECT count(DISTINCT av.store_id)::bigint
      FROM active_vacancies av
      WHERE av.status = 'Open'
        AND av.store_id IS NOT NULL
    ), 0)::bigint,
    COALESCE((
      SELECT count(*)::bigint
      FROM public.hr_emploc h
      WHERE h.deleted_at IS NULL
        AND h.hr_status IN ('Pending', 'For Emploc', 'For Correction', 'For Review')
        AND (v_allowed_acc_ids IS NULL OR h.account_id = ANY(v_allowed_acc_ids))
    ), 0)::bigint,
    COALESCE((
      SELECT count(*)::bigint
      FROM public.plantilla p
      WHERE p.status = 'Active'
        AND COALESCE(p.is_deleted, false) = false
        AND COALESCE(p.is_archived, false) = false
        AND (v_allowed_acc_ids IS NULL OR p.account_id = ANY(v_allowed_acc_ids))
    ), 0)::bigint,
    COALESCE((
      SELECT count(*)::bigint
      FROM public.sla_breach_logs s
      WHERE v_allowed_acc_ids IS NULL
         OR s.account = ANY(COALESCE(v_allowed_acc_names, ARRAY[]::text[]))
    ), 0)::bigint
  INTO
    v_open_vacancies,
    v_unassigned_vacancies,
    v_understaffed_stores,
    v_emploc_pending,
    v_active_plantilla,
    v_active_sla_breaches
  FROM open_dedup od;

  v_assigned_vacancies := GREATEST(0, v_open_vacancies - v_unassigned_vacancies);

  -- 6. Consolidated Approvals, Security & Ghost KPIs (single-pass across 14 tables)
  IF v_is_admin THEN
    SELECT
      COALESCE(SUM(u.w_pending), 0)::bigint,
      COALESCE(SUM(u.w_admin), 0)::bigint,
      COALESCE(SUM(u.w_sec), 0)::bigint,
      COALESCE(SUM(u.w_ghost), 0)::bigint
    INTO
      v_pending_approvals,
      v_admin_approvals,
      v_security_event_count,
      v_ghost_employee_count
    FROM (
      SELECT 1::bigint AS w_pending, 0::bigint AS w_admin, 0::bigint AS w_sec, 0::bigint AS w_ghost
      FROM public.new_store_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 0, 0, 0
      FROM public.headcount_requests WHERE is_archived = false AND (status::text ILIKE 'pending' OR status::text ILIKE 'under_review')
      UNION ALL
      SELECT 1, 0, 0, 0
      FROM public.plantilla_approvals WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 1, 0, 0
      FROM public.account_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT
        CASE WHEN archived_at IS NULL AND status::text IN ('pending', 'draft') THEN 1 ELSE 0 END,
        CASE WHEN status::text ILIKE 'pending' THEN 1 ELSE 0 END,
        0, 0
      FROM public.coverage_requests
      WHERE (archived_at IS NULL AND status::text IN ('pending', 'draft'))
         OR status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 0, 0, 0
      FROM public.workforce_assignment_requests war
      WHERE v_auth_uid IS NOT NULL
        AND (war.status::text ILIKE 'pending' OR war.status::text ILIKE 'for review')
        AND EXISTS (SELECT 1 FROM public.plantilla p WHERE p.id = war.employee_id)
        AND EXISTS (SELECT 1 FROM public.workforce_pool_types wpt WHERE wpt.id = war.pool_type_id)
      UNION ALL
      SELECT 1, 0, 0, 0
      FROM public.vacancy_closure_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 1, 0, 0
      FROM public.hr_emploc_deletion_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 1, 0, 0
      FROM public.deactivation_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 1, 0, 0
      FROM public.applicant_movement_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 1, 0, 0, 0
      FROM public.account_group_transfer_requests WHERE status::text ILIKE 'pending'
      UNION ALL
      SELECT 0, 0, 1, 0
      FROM public.security_audit_logs WHERE created_at >= CURRENT_DATE
      UNION ALL
      SELECT 0, 0, 1, 0
      FROM public.security_events WHERE happened_at >= CURRENT_DATE
      UNION ALL
      SELECT 0, 0, 0, 1
      FROM public.possible_ghost_employees WHERE status NOT IN ('Cleared', 'For Termination')
    ) u;
  ELSE
    v_pending_approvals := NULL;
    v_admin_approvals := NULL;
    v_security_event_count := NULL;
    v_ghost_employee_count := 0;
  END IF;

  RETURN jsonb_build_object(
    'total_open_vacancies', v_open_vacancies,
    'unassigned_vacancies', v_unassigned_vacancies,
    'assigned_vacancies', v_assigned_vacancies,
    'total_hr_emploc_pending', v_emploc_pending,
    'total_active_plantilla', v_active_plantilla,
    'understaffed_stores', v_understaffed_stores,
    'active_sla_breaches', v_active_sla_breaches,
    'pending_approvals', v_pending_approvals,
    'admin_security_approvals', v_admin_approvals,
    'security_event_count', v_security_event_count,
    'ghost_employee_count', v_ghost_employee_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_dashboard_metrics(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_dashboard_metrics(uuid, uuid) TO authenticated, service_role, postgres;

ANALYZE public.plantilla;
ANALYZE public.hr_emploc;
ANALYZE public.stores;
ANALYZE public.vacancies;
ANALYZE public.applicants;

COMMIT;
