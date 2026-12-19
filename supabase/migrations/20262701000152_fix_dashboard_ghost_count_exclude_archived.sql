-- =============================================================================
-- Migration: Optimize fn_dashboard_metrics()
-- Consolidates redundant approval/security count queries in Step 6 while
-- preserving 100% identical JSONB output keys, types, and Rule 4 parity.
-- =============================================================================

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

  v_acc_req_pending     bigint := 0;
  v_app_mov_pending     bigint := 0;
  v_cov_req_pending     bigint := 0;
  v_cov_req_draft       bigint := 0;
  v_deac_req_pending    bigint := 0;
  v_hr_del_req_pending  bigint := 0;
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

  -- 6. Approvals & Security KPIs (single-pass shared counts)
  IF v_is_admin THEN
    SELECT count(*)::bigint INTO v_acc_req_pending FROM public.account_requests WHERE status::text ILIKE 'pending';
    SELECT count(*)::bigint INTO v_app_mov_pending FROM public.applicant_movement_requests WHERE status::text ILIKE 'pending';
    SELECT
      count(*) FILTER (WHERE status::text = 'pending')::bigint,
      count(*) FILTER (WHERE status::text = 'draft')::bigint
    INTO v_cov_req_pending, v_cov_req_draft
    FROM public.coverage_requests
    WHERE archived_at IS NULL AND status::text IN ('pending', 'draft');
    SELECT count(*)::bigint INTO v_deac_req_pending FROM public.deactivation_requests WHERE status::text ILIKE 'pending';
    SELECT count(*)::bigint INTO v_hr_del_req_pending FROM public.hr_emploc_deletion_requests WHERE status::text ILIKE 'pending';

    v_admin_approvals := v_acc_req_pending + v_app_mov_pending + v_cov_req_pending + v_deac_req_pending + v_hr_del_req_pending;

    v_pending_approvals :=
      v_admin_approvals +
      v_cov_req_draft +
      COALESCE((SELECT count(*) FROM public.new_store_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.headcount_requests WHERE is_archived = false AND (status::text ILIKE 'pending' OR status::text ILIKE 'under_review')), 0) +
      COALESCE((SELECT count(*) FROM public.plantilla_approvals WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.v_workforce_assignment_request_queue WHERE status::text ILIKE 'pending' OR status::text ILIKE 'for review'), 0) +
      COALESCE((SELECT count(*) FROM public.vacancy_closure_requests WHERE status::text ILIKE 'pending'), 0) +
      COALESCE((SELECT count(*) FROM public.account_group_transfer_requests WHERE status::text ILIKE 'pending'), 0);

    SELECT (
      COALESCE((SELECT count(*) FROM public.security_audit_logs WHERE created_at >= CURRENT_DATE), 0) +
      COALESCE((SELECT count(*) FROM public.security_events WHERE happened_at >= CURRENT_DATE), 0)
    )::bigint INTO v_security_event_count;

    SELECT count(*)::bigint INTO v_ghost_employee_count
    FROM public.possible_ghost_employees
    WHERE status NOT IN ('Cleared', 'For Termination', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'Archived');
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
GRANT EXECUTE ON FUNCTION public.fn_dashboard_metrics(uuid, uuid) TO authenticated, service_role;
