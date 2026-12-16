-- Migration: 20262701000142_align_dashboard_cencom_vacancy_open_counts.sql
-- Created: 2026-12-16
-- Description:
--   1. Align public.fn_dashboard_metrics Open Vacancies KPI with public.get_web_vacancy_summary
--      (adds is_archived = false, CG pipeline/hr_processing/active exclusion, and open CG dedup).
--   2. Align public.v_account_allocation_kpi (CENCOM) open_hc / slot_vacant_hc with Rule 4 Open
--      Vacancies so Dashboard == Vacancy == CENCOM 1:1 while preserving
--      Actual + Pipeline + Vacant = Required and Floating exclusion.
--   3. Extend public.fn_vacancy_smoke_test() to assert 3-way parity (Dashboard == Vacancy == CENCOM)
--      on every Staging migration push (Gate 6).

BEGIN;

-- ============================================================================
-- 1. Unify public.fn_dashboard_metrics Open Vacancies with get_web_vacancy_summary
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
  v_auth_uid            uuid := auth.uid();
  v_role_level          integer;
  v_is_admin            boolean;
  v_allowed_acc_ids     uuid[];

  v_open_vacancies      bigint := 0;
  v_emploc_pending      bigint := 0;
  v_active_plantilla    bigint := 0;
  v_understaffed_stores bigint := 0;
  v_active_sla_breaches bigint := 0;
  v_pending_approvals   bigint := NULL;
  v_admin_approvals     bigint := NULL;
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

  -- 1. Open Vacancies & Unassigned/Assigned (1:1 parity with get_web_vacancy_summary)
  WITH open_eligible AS (
    SELECT
      vl.id AS vacancy_id,
      vl.vcode,
      vl.hrco_name,
      GREATEST(0, vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count)::bigint AS row_open_hc,
      (
        SELECT cg_o.id
        FROM public.coverage_group_stores cgs_o
        JOIN public.coverage_groups cg_o ON cg_o.id = cgs_o.coverage_group_id
        WHERE vl.store_id IS NOT NULL
          AND cgs_o.store_id = vl.store_id
          AND cgs_o.archived_at IS NULL
          AND cg_o.archived_at IS NULL
        ORDER BY cg_o.created_at DESC
        LIMIT 1
      ) AS open_cg_id
    FROM public.vw_vacancy_list vl
    JOIN public.vacancies v_raw ON v_raw.id = vl.id
    WHERE coalesce(vl.is_archived, false) = false
      AND vl.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
      AND (vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count) > 0
      AND lower(coalesce(vl.derived_status, '')) <> 'hired'
      AND coalesce(vl.has_pending_closure, v_raw.has_pending_closure, false) = false
      AND lower(coalesce(vl.closure_request_status, v_raw.closure_request_status, '')) <> 'pending'
      AND lower(coalesce(vl.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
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
        vl.store_id IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM public.coverage_group_stores cgs_p
          JOIN public.coverage_groups cg_p ON cg_p.id = cgs_p.coverage_group_id
          JOIN public.coverage_slots cs_p ON cs_p.coverage_group_id = cg_p.id
          WHERE cgs_p.store_id = vl.store_id
            AND cgs_p.archived_at IS NULL
            AND cg_p.archived_at IS NULL
            AND cs_p.slot_status IN ('pipeline', 'hr_processing', 'active')
        )
      )
      AND (v_allowed_acc_ids IS NULL OR vl.account_id = ANY(v_allowed_acc_ids))
  ),
  open_dedup AS (
    SELECT
      oe.hrco_name,
      CASE
        WHEN oe.open_cg_id IS NULL THEN oe.row_open_hc
        WHEN ROW_NUMBER() OVER (PARTITION BY oe.open_cg_id ORDER BY oe.vcode) = 1 THEN
          GREATEST(
            1,
            (
              SELECT count(*)::bigint
              FROM public.coverage_slots cs_o
              WHERE cs_o.coverage_group_id = oe.open_cg_id
                AND cs_o.slot_status = 'open'
            )
          )
        ELSE 0::bigint
      END AS effective_open_hc
    FROM open_eligible oe
  )
  SELECT
    COALESCE(SUM(od.effective_open_hc), 0)::bigint,
    COALESCE(SUM(od.effective_open_hc) FILTER (
      WHERE od.hrco_name IS NULL OR TRIM(od.hrco_name) = '' OR od.hrco_name = 'Unassigned'
    ), 0)::bigint
  INTO v_open_vacancies, v_unassigned_vacancies
  FROM open_dedup od;

  v_assigned_vacancies := GREATEST(0, v_open_vacancies - v_unassigned_vacancies);

  -- 2. HR Emploc Pending
  SELECT count(*)::bigint INTO v_emploc_pending
  FROM public.hr_emploc h
  WHERE h.deleted_at IS NULL
    AND h.hr_status IN ('Pending', 'For Emploc', 'For Correction', 'For Review')
    AND (v_allowed_acc_ids IS NULL OR h.account_id = ANY(v_allowed_acc_ids));

  -- 3. Active Plantilla
  SELECT count(*)::bigint INTO v_active_plantilla
  FROM public.plantilla p
  WHERE p.status = 'Active'
    AND COALESCE(p.is_deleted, false) = false
    AND COALESCE(p.is_archived, false) = false
    AND (v_allowed_acc_ids IS NULL OR p.account_id = ANY(v_allowed_acc_ids));

  -- 4. Under-Staffed Stores (stores with open vacancies)
  SELECT count(DISTINCT v.store_id)::bigint INTO v_understaffed_stores
  FROM public.vacancies v
  WHERE v.status = 'Open'
    AND COALESCE(v.is_archived, false) = false
    AND v.deleted_at IS NULL
    AND v.store_id IS NOT NULL
    AND (v_allowed_acc_ids IS NULL OR v.account_id = ANY(v_allowed_acc_ids));

  -- 5. Active SLA Breaches
  IF v_allowed_acc_ids IS NULL THEN
    SELECT count(*)::bigint INTO v_active_sla_breaches
    FROM public.sla_breach_logs;
  ELSE
    SELECT count(*)::bigint INTO v_active_sla_breaches
    FROM public.sla_breach_logs s
    WHERE s.account = ANY(public.get_my_allowed_accounts());
  END IF;

  -- 6. Approvals & Security KPIs
  IF v_is_admin THEN
    SELECT (
      COALESCE((SELECT count(*) FROM public.new_store_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.headcount_requests WHERE is_archived = false AND (status::text ILIKE 'pending' OR status::text ILIKE 'under_review')), 0) +
      COALESCE((SELECT count(*) FROM public.plantilla_approvals WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.account_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.coverage_requests WHERE archived_at IS NULL AND status::text IN ('pending', 'draft')), 0) +
      COALESCE((SELECT count(*) FROM public.v_workforce_assignment_request_queue WHERE status::text ILIKE 'pending' OR status::text ILIKE 'for review'), 0) +
      COALESCE((SELECT count(*) FROM public.vacancy_closure_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.hr_emploc_deletion_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.deactivation_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.applicant_movement_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.account_group_transfer_requests WHERE status::text ILIKE 'pending'), 0)
    )::bigint INTO v_pending_approvals;

    SELECT (
      COALESCE((SELECT count(*) FROM public.account_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.applicant_movement_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.coverage_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.deactivation_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.hr_emploc_deletion_requests WHERE status::text ILIKE 'pending'), 0)
    )::bigint INTO v_admin_approvals;

    SELECT (
      COALESCE((SELECT count(*) FROM public.security_audit_logs WHERE created_at >= CURRENT_DATE), 0) +
      COALESCE((SELECT count(*) FROM public.security_events WHERE happened_at >= CURRENT_DATE), 0)
    )::bigint INTO v_security_event_count;

    SELECT count(*)::bigint INTO v_ghost_employee_count
    FROM public.possible_ghost_employees
    WHERE status NOT IN ('Cleared', 'For Termination');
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

-- ============================================================================
-- 2. Align public.v_account_allocation_kpi (CENCOM) with Rule 4 Open Vacancies
-- ============================================================================
CREATE OR REPLACE VIEW public.v_account_allocation_kpi
  WITH (security_invoker = true)
AS
WITH active_unallocated_plantilla AS (
  SELECT p.account_id,
         count(*)::numeric AS filled_hc,
         count(DISTINCT COALESCE(NULLIF(trim(p.employee_no), ''), p.id::text)) AS actual_hc
  FROM public.plantilla p
  WHERE p.status = 'Active'
    AND COALESCE(p.separation_status, '') <> 'Floating'
    AND (p.date_of_separation IS NULL OR p.date_of_separation > CURRENT_DATE)
    AND COALESCE(p.is_deleted, false) = false
    AND COALESCE(p.is_archived, false) = false
    AND COALESCE(p.is_pool_employee, false) = false
    AND p.account_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.employee_store_allocations esa
      WHERE esa.plantilla_id = p.id
        AND esa.is_active = true
    )
  GROUP BY p.account_id
),
filled AS (
  SELECT a.account_id,
         round(COALESCE(sum(a.filled_hc), 0), 4) AS filled_hc,
         count(DISTINCT a.employee_no)            AS actual_hc
  FROM public.employee_store_allocations a
  JOIN public.plantilla p ON p.id = a.plantilla_id
  WHERE a.is_active
    AND p.status = 'Active'
    AND COALESCE(p.separation_status, '') <> 'Floating'
    AND (p.date_of_separation IS NULL OR p.date_of_separation > CURRENT_DATE)
    AND COALESCE(p.is_deleted, false) = false
    AND COALESCE(p.is_archived, false) = false
  GROUP BY a.account_id
),
leave AS (
  SELECT p.account_id,
         count(*) AS leave_count
  FROM public.plantilla p
  WHERE p.status IN ('On Leave', 'on_leave')
    AND COALESCE(p.separation_status, '') <> 'Floating'
    AND (p.date_of_separation IS NULL OR p.date_of_separation > CURRENT_DATE)
    AND COALESCE(p.is_deleted, false) = false
    AND COALESCE(p.is_archived, false) = false
  GROUP BY p.account_id
),
active_pipeline_candidates AS (
  SELECT he.account_id,
         he.vcode,
         LOWER(TRIM(he.applicant_name)) AS cand_name,
         he.coverage_group_id,
         he.coverage_slot_id
  FROM public.hr_emploc he
  LEFT JOIN public.vacancies v ON v.id = he.vacancy_id
  WHERE he.status <> ALL (ARRAY['Moved to Plantilla'::text, 'Backout'::text])
    AND he.deleted_at IS NULL
    AND COALESCE(v.is_pool_vacancy, false) = false
  UNION
  SELECT v.account_id,
         a.vacancy_vcode AS vcode,
         LOWER(TRIM(a.full_name)) AS cand_name,
         a.coverage_group_id,
         a.coverage_slot_id
  FROM public.applicants a
  JOIN public.vacancies v ON v.vcode = a.vacancy_vcode
  WHERE public.fn_is_active_pipeline_status(a.status)
    AND COALESCE(a.is_archived, false) = false
    AND COALESCE(v.is_pool_vacancy, false) = false
    AND NOT EXISTS (
      SELECT 1 FROM public.plantilla p_act
      WHERE p_act.account_id = v.account_id
        AND p_act.status IN ('Active', 'On Leave', 'on_leave')
        AND (p_act.date_of_separation IS NULL OR p_act.date_of_separation > CURRENT_DATE)
        AND COALESCE(p_act.is_deleted, false) = false
        AND COALESCE(p_act.is_archived, false) = false
        AND (
          (a.coverage_group_id IS NOT NULL AND p_act.coverage_group_id = a.coverage_group_id)
          OR LOWER(TRIM(p_act.employee_name)) = LOWER(TRIM(a.full_name))
        )
    )
),
pipeline AS (
  SELECT account_id,
         count(DISTINCT COALESCE(coverage_slot_id::text, coverage_group_id::text, cand_name)) AS pipeline_count
  FROM active_pipeline_candidates
  GROUP BY account_id
),
active_cg_with_pipeline AS (
  SELECT DISTINCT cgs.coverage_group_id
  FROM public.coverage_group_stores cgs
  JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
  JOIN public.stores s ON s.id = cgs.store_id
  WHERE cgs.archived_at IS NULL
    AND cg.archived_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.coverage_slots cs_act
      WHERE cs_act.coverage_group_id = cg.id
        AND cs_act.slot_status = 'active'
        AND cs_act.current_occupant_plantilla_id IS NOT NULL
    )
    AND (
      cg.id IN (SELECT coverage_group_id FROM active_pipeline_candidates WHERE coverage_group_id IS NOT NULL)
      OR s.vcode IN (SELECT vcode FROM active_pipeline_candidates WHERE vcode IS NOT NULL)
      OR cgs.store_id IN (
        SELECT v.store_id FROM public.vacancies v
        WHERE v.vcode IN (SELECT vcode FROM active_pipeline_candidates WHERE vcode IS NOT NULL)
      )
    )
),
coverage_slot_kpi AS (
  SELECT
    cg.account_id,
    COUNT(*) FILTER (
      WHERE cs.slot_status = 'active'
        AND (
          cs.current_occupant_plantilla_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM public.employee_store_allocations esa
            WHERE esa.plantilla_id = cs.current_occupant_plantilla_id
              AND esa.account_id = cg.account_id
              AND esa.is_active = true
          )
        )
    )::numeric AS filled_hc,
    COUNT(DISTINCT cs.current_occupant_plantilla_id) FILTER (
      WHERE cs.slot_status = 'active'
        AND cs.current_occupant_plantilla_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.employee_store_allocations esa
          WHERE esa.plantilla_id = cs.current_occupant_plantilla_id
            AND esa.account_id = cg.account_id
            AND esa.is_active = true
        )
    ) AS actual_hc,
    COUNT(*) FILTER (
      WHERE cs.slot_status IN ('pipeline', 'hr_processing')
        AND cg.id NOT IN (SELECT coverage_group_id FROM active_cg_with_pipeline)
    ) AS pipeline_count,
    COUNT(*) FILTER (
      WHERE cs.slot_status = 'open'
        AND cg.id NOT IN (SELECT coverage_group_id FROM active_cg_with_pipeline)
        AND NOT EXISTS (
          SELECT 1 FROM public.coverage_slots cs_busy
          WHERE cs_busy.coverage_group_id = cg.id
            AND cs_busy.slot_status IN ('pipeline', 'hr_processing', 'active')
        )
        AND EXISTS (
          SELECT 1
          FROM public.coverage_group_stores cgs_v
          JOIN public.vw_vacancy_list vl_v ON vl_v.store_id = cgs_v.store_id
          JOIN public.vacancies vr_v ON vr_v.id = vl_v.id
          WHERE cgs_v.coverage_group_id = cg.id
            AND cgs_v.archived_at IS NULL
            AND coalesce(vl_v.is_archived, false) = false
            AND vl_v.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
            AND (vl_v.hc_total - vl_v.hc_filled - vl_v.hr_processing_count - vl_v.active_applicant_count) > 0
            AND lower(coalesce(vl_v.derived_status, '')) <> 'hired'
            AND coalesce(vl_v.has_pending_closure, vr_v.has_pending_closure, false) = false
            AND lower(coalesce(vl_v.closure_request_status, vr_v.closure_request_status, '')) <> 'pending'
            AND lower(coalesce(vl_v.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
        )
    )::numeric AS slot_vacant_hc
  FROM public.coverage_slots cs
  JOIN public.coverage_groups cg ON cg.id = cs.coverage_group_id
  LEFT JOIN public.plantilla cp ON cp.id = cs.current_occupant_plantilla_id
  WHERE cg.archived_at IS NULL
    AND (
      cp.id IS NULL
      OR (
        cp.status = 'Active'
        AND COALESCE(cp.separation_status, '') <> 'Floating'
        AND (cp.date_of_separation IS NULL OR cp.date_of_separation > CURRENT_DATE)
        AND COALESCE(cp.is_deleted, false) = false
        AND COALESCE(cp.is_archived, false) = false
      )
    )
  GROUP BY cg.account_id
),
slot_vacant_non_roving AS (
  SELECT
    vl.account_id,
    COALESCE(
      SUM(GREATEST(0, vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count)),
      0
    )::bigint AS vacant_slots
  FROM public.vw_vacancy_list vl
  JOIN public.vacancies v_raw ON v_raw.id = vl.id
  WHERE vl.account_id IS NOT NULL
    AND COALESCE(vl.is_archived, false) = false
    AND COALESCE(vl.is_pool_vacancy, false) = false
    AND vl.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
    AND (vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count) > 0
    AND lower(coalesce(vl.derived_status, '')) <> 'hired'
    AND coalesce(vl.has_pending_closure, v_raw.has_pending_closure, false) = false
    AND lower(coalesce(vl.closure_request_status, v_raw.closure_request_status, '')) <> 'pending'
    AND lower(coalesce(vl.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
    AND (
      vl.store_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.coverage_group_stores cgs_o
        JOIN public.coverage_groups cg_o ON cg_o.id = cgs_o.coverage_group_id
        WHERE cgs_o.store_id = vl.store_id
          AND cgs_o.archived_at IS NULL
          AND cg_o.archived_at IS NULL
      )
    )
  GROUP BY vl.account_id
),
slot_vacant_roving AS (
  -- Roving Coverage Groups are counted canonically in coverage_slot_kpi (csk.slot_vacant_hc).
  -- Keep this CTE strictly for non-CG legacy roving slots (if any) to prevent CG double-counting.
  SELECT
    ps.account_id,
    0.0::numeric AS vacant_hc
  FROM public.plantilla_slots ps
  WHERE false
  GROUP BY ps.account_id
),
base AS (
  SELECT
    a.id          AS account_id,
    a.account_name,
    a.account_code,
    a.group_id,
    g.group_name,
    g.group_code,
    round(
      COALESCE(f.filled_hc, 0)
    + COALESCE(aup.filled_hc, 0)
    + COALESCE(csk.filled_hc, 0)
    + COALESCE(l.leave_count, 0),
    4)::numeric(12,4)                                                                AS filled_hc,
    (
      COALESCE(f.actual_hc, 0)
    + COALESCE(aup.actual_hc, 0)
    + COALESCE(csk.actual_hc, 0)
    + COALESCE(l.leave_count, 0)
    )::bigint                                                                        AS actual_hc,
    (COALESCE(p.pipeline_count, 0) + COALESCE(csk.pipeline_count, 0))::bigint       AS pipeline_count,
    round(
      COALESCE(svn.vacant_slots,     0)::numeric
    + COALESCE(svr.vacant_hc,        0)::numeric
    + COALESCE(csk.slot_vacant_hc,   0)::numeric,
    0)::bigint                                                                       AS open_hc,
    round(
      COALESCE(svn.vacant_slots,     0)::numeric
    + COALESCE(svr.vacant_hc,        0)::numeric
    + COALESCE(csk.slot_vacant_hc,   0)::numeric,
    0)::numeric(12,4)                                                                AS slot_vacant_hc,
    round(
      COALESCE(f.filled_hc,          0)
    + COALESCE(aup.filled_hc,        0)
    + COALESCE(csk.filled_hc,        0)
    + COALESCE(l.leave_count,        0)
    + COALESCE(p.pipeline_count,     0)
    + COALESCE(csk.pipeline_count,   0)
    + COALESCE(svn.vacant_slots,     0)::numeric
    + COALESCE(svr.vacant_hc,        0)::numeric
    + COALESCE(csk.slot_vacant_hc,   0)::numeric,
    0)::numeric(12,4)                                                                AS required_hc,
    COALESCE(l.leave_count, 0)::bigint                                               AS leave_count
  FROM public.accounts a
  LEFT JOIN public.groups                      g    ON g.id           = a.group_id
  LEFT JOIN filled                             f    ON f.account_id   = a.id
  LEFT JOIN active_unallocated_plantilla       aup  ON aup.account_id = a.id
  LEFT JOIN leave                              l    ON l.account_id   = a.id
  LEFT JOIN pipeline                           p    ON p.account_id   = a.id
  LEFT JOIN coverage_slot_kpi                  csk  ON csk.account_id = a.id
  LEFT JOIN slot_vacant_non_roving             svn  ON svn.account_id = a.id
  LEFT JOIN slot_vacant_roving                 svr  ON svr.account_id = a.id
  WHERE a.is_active = true
    AND COALESCE(a.is_pool_account, false) = false
    AND (
         public.i_have_full_access()
      OR a.id = ANY (public.get_my_allowed_account_ids())
    )
)
SELECT
  account_id, account_name, account_code, group_id, group_name, group_code,
  filled_hc,
  actual_hc,
  pipeline_count,
  open_hc,
  required_hc,
  CASE WHEN required_hc = 0 THEN 0.0
       ELSE round(LEAST(1.0, GREATEST(0.0, actual_hc::numeric / required_hc)), 4) END AS mfr,
  CASE WHEN required_hc = 0 THEN 0.0
       ELSE round(LEAST(1.0, GREATEST(0.0, (actual_hc::numeric + pipeline_count) / required_hc)), 4) END AS projected_mfr,
  CASE WHEN required_hc = 0 THEN 0.0
       ELSE round(slot_vacant_hc / required_hc, 4) END                     AS vacancy_rate,
  CASE WHEN required_hc = 0 THEN 0.0
       ELSE round(pipeline_count / required_hc, 4) END                     AS pipeline_coverage,
  CASE WHEN required_hc = 0              THEN 'healthy'::text
       WHEN actual_hc::numeric / required_hc >= 1.0 THEN 'healthy'::text
       WHEN actual_hc::numeric / required_hc >= 0.9 THEN 'at_risk'::text
       ELSE                                   'critical'::text
  END                                                                       AS health_status,
  slot_vacant_hc,
  leave_count
FROM base;

ALTER VIEW public.v_account_allocation_kpi OWNER TO postgres;
GRANT SELECT ON public.v_account_allocation_kpi TO authenticated, service_role;

-- ============================================================================
-- 3. Lock 3-Way Parity (Dashboard == Vacancy == CENCOM) in fn_vacancy_smoke_test
-- ============================================================================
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
  v_dashboard_open bigint;
  v_cencom_open bigint;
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

  -- 1. Execute summary RPC across all filter modes
  SELECT * INTO v_all FROM public.get_web_vacancy_summary(p_employment_type => NULL);
  SELECT * INTO v_roving FROM public.get_web_vacancy_summary(p_employment_type => 'Roving');
  SELECT * INTO v_stationary FROM public.get_web_vacancy_summary(p_employment_type => 'Stationary');

  -- 2. Execute list RPC across filter modes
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

  -- 4. Assert 3-Way Open Vacancy Parity: Dashboard == Vacancy == CENCOM
  SELECT (public.fn_dashboard_metrics()->>'total_open_vacancies')::bigint INTO v_dashboard_open;
  SELECT COALESCE(SUM(slot_vacant_hc), 0)::bigint INTO v_cencom_open FROM public.v_cencom_allocation_kpi;

  IF v_dashboard_open <> v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Dashboard open (%) != Vacancy open (%)',
      v_dashboard_open, v_all.total_open;
  END IF;

  IF v_cencom_open <> v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: CENCOM open (%) != Vacancy open (%)',
      v_cencom_open, v_all.total_open;
  END IF;

  -- 5. Assert Roving/Stationary open counts never exceed All open count
  IF v_roving.total_open > v_all.total_open OR v_stationary.total_open > v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Filtered open count (roving=%, stationary=%) exceeds total_open (%)',
      v_roving.total_open, v_stationary.total_open, v_all.total_open;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'all_open', v_all.total_open,
    'dashboard_open', v_dashboard_open,
    'cencom_open', v_cencom_open,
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
