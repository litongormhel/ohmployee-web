-- ============================================================================
-- Migration: 20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql
-- Purpose  : Security Audit Wave 7 — Critical/High/Medium RPC AuthZ, Account
--            Scoping, Acting-Session Awareness, OHMni Atomic Daily Quota,
--            and ADR-001 Slot Authority Remediation.
-- Base     : Surgical diffs from latest definitions in 000054, 000055, 000059,
--            000065, 000067, 000069, and 000071.
-- ============================================================================

BEGIN;

-- ── 1. OHMni Daily Quota: Atomic Server-Side RPC + Lock Down Direct Inserts ─
REVOKE INSERT ON TABLE public.ohmni_usage_logs FROM authenticated;

CREATE OR REPLACE FUNCTION public.check_and_consume_ohmni_daily_quota(
  p_daily_cap integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid            uuid := auth.uid();
  v_role_name      text;
  v_cap            integer;
  v_now_utc        timestamptz := now();
  v_day_start_utc  timestamptz;
  v_next_day_utc   timestamptz;
  v_used           integer := 0;
  v_retry_seconds  integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_role_name := COALESCE(NULLIF(btrim(public.get_my_role()), ''), 'User');
  v_cap := GREATEST(1, LEAST(COALESCE(p_daily_cap, 20), 100));

  -- Serialize concurrent requests for the same caller to prevent TOCTOU bypass
  PERFORM pg_advisory_xact_lock(hashtext('ohmni_daily:' || v_uid::text));

  v_day_start_utc := date_trunc('day', v_now_utc AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_next_day_utc  := v_day_start_utc + interval '1 day';

  SELECT count(*)::integer
    INTO v_used
    FROM public.ohmni_usage_logs
   WHERE user_id = v_uid
     AND created_at >= v_day_start_utc;

  IF v_used >= v_cap THEN
    v_retry_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_next_day_utc - v_now_utc)))::integer);
    RETURN jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', v_retry_seconds,
      'remaining', 0,
      'used', v_used,
      'cap', v_cap
    );
  END IF;

  INSERT INTO public.ohmni_usage_logs (user_id, role, created_at)
  VALUES (v_uid, v_role_name, v_now_utc);

  RETURN jsonb_build_object(
    'allowed', true,
    'retry_after_seconds', 0,
    'remaining', GREATEST(0, v_cap - v_used - 1),
    'used', v_used + 1,
    'cap', v_cap
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.check_and_consume_ohmni_daily_quota(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_and_consume_ohmni_daily_quota(integer) TO authenticated;

-- ── 2. Critical: Lock Down Internal / Trigger SECURITY DEFINER Functions ────
REVOKE ALL ON FUNCTION public.fn_generate_cencom_weekly_snapshot(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_generate_cencom_weekly_snapshot(date) TO service_role;

REVOKE ALL ON FUNCTION public.fn_backfill_vacancy_source_from_request(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_backfill_vacancy_source_from_request(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) TO service_role;

REVOKE ALL ON FUNCTION public.expire_temp_overrides() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_temp_overrides() TO service_role;

REVOKE ALL ON FUNCTION public.fn_reopen_vacancy_on_slot_open() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_trg_store_closure_cascade_vacancies() FROM PUBLIC, anon, authenticated;

-- ── 3. High: Harden Cross-Tenant Plantilla & Payroll Cross-Check RPCs ───────
-- Base: 20262701000059_scale_15k_indexes_and_crosscheck_rpcs.sql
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
    a.name AS plantilla_account,
    p.store_name AS plantilla_store_name,
    p.position AS plantilla_position,
    EXISTS (
      SELECT 1
      FROM public.accounts acc
      WHERE acc.status = 'Active'
        AND lower(trim(acc.name)) = lower(COALESCE(i.acct_name, ''))
        AND (
          public.i_have_full_access()
          OR acc.id = ANY(public.get_my_allowed_account_ids())
        )
    ) AS account_exists
  FROM input_rows i
  LEFT JOIN public.plantilla p
    ON p.employee_no = i.emp_no
   AND COALESCE(p.is_deleted, false) = false
   AND (
     public.i_have_full_access()
     OR p.account_id = ANY(public.get_my_allowed_account_ids())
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
    a.name AS plantilla_account,
    p.store_name AS plantilla_store_name,
    p.position AS plantilla_position,
    (p.id IS NOT NULL) AS is_matched
  FROM input_rows i
  LEFT JOIN public.plantilla p
    ON p.employee_no = i.emp_no
   AND COALESCE(p.is_deleted, false) = false
   AND (
     public.i_have_full_access()
     OR p.account_id = ANY(public.get_my_allowed_account_ids())
   )
  LEFT JOIN public.accounts a
    ON a.id = p.account_id;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_payroll_cross_check(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_payroll_cross_check(jsonb) TO authenticated;

-- ── 4. High: Auth & RBAC Guards on CENCOM Delta & Reliever Conflict RPCs ────
-- Base: 20262701000067_sync_prod_rpc_hashes_and_data.sql
CREATE OR REPLACE FUNCTION public.fn_cencom_weekly_delta(p_reference_date date DEFAULT CURRENT_DATE)
 RETURNS TABLE(current_snapshot_date date, previous_snapshot_date date, snapshot_type text, group_id uuid, group_name text, group_code text, current_hc bigint, previous_hc bigint, hc_delta bigint, current_mfr numeric, previous_mfr numeric, mfr_delta numeric, current_pipeline bigint, previous_pipeline bigint, pipeline_delta bigint, current_vacant bigint, previous_vacant bigint, vacant_delta bigint, current_required bigint, previous_required bigint, required_delta bigint, current_health_status text, previous_health_status text, health_changed boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- CENCOM visibility matches RBAC: SA(100), HA(90), OM(70), ATL(42), TL(41/40), Encoder(30), Viewer(10)
  IF NOT (
    public.i_have_full_access()
    OR COALESCE(public.get_my_role_level(), 0) IN (70, 42, 41, 40, 30, 10)
  ) THEN
    RAISE EXCEPTION 'forbidden: CENCOM access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH ordered_dates AS (
    SELECT DISTINCT snapshot_date
    FROM   public.cencom_weekly_snapshots
    WHERE  snapshot_date <= p_reference_date
    ORDER  BY snapshot_date DESC
    LIMIT  2
  ),
  latest_date   AS (SELECT MAX(snapshot_date) AS d FROM ordered_dates),
  previous_date AS (SELECT MIN(snapshot_date) AS d FROM ordered_dates),
  current_snap  AS (
    SELECT * FROM public.cencom_weekly_snapshots
    WHERE  snapshot_date = (SELECT d FROM latest_date)
  ),
  previous_snap AS (
    SELECT * FROM public.cencom_weekly_snapshots
    WHERE  snapshot_date = (SELECT d FROM previous_date)
      AND  snapshot_date < (SELECT d FROM latest_date)
  )
  SELECT
    (SELECT d FROM latest_date)::date          AS current_snapshot_date,
    (SELECT d FROM previous_date
      WHERE d < (SELECT d FROM latest_date))::date AS previous_snapshot_date,
    c.snapshot_type,
    c.group_id,
    c.group_name,
    c.group_code,
    c.actual_hc                                AS current_hc,
    p.actual_hc                                AS previous_hc,
    c.actual_hc - COALESCE(p.actual_hc, 0)    AS hc_delta,
    c.mfr                                      AS current_mfr,
    p.mfr                                      AS previous_mfr,
    c.mfr - COALESCE(p.mfr, 0)                AS mfr_delta,
    c.pipeline_count                           AS current_pipeline,
    p.pipeline_count                           AS previous_pipeline,
    c.pipeline_count - COALESCE(p.pipeline_count, 0) AS pipeline_delta,
    c.vacant_count                             AS current_vacant,
    p.vacant_count                             AS previous_vacant,
    c.vacant_count - COALESCE(p.vacant_count, 0) AS vacant_delta,
    c.required_hc                              AS current_required,
    p.required_hc                              AS previous_required,
    c.required_hc - COALESCE(p.required_hc, 0) AS required_delta,
    c.health_status                            AS current_health_status,
    p.health_status                            AS previous_health_status,
    (c.health_status IS DISTINCT FROM p.health_status) AS health_changed
  FROM current_snap c
  LEFT JOIN previous_snap p
    ON p.group_id IS NOT DISTINCT FROM c.group_id
   AND p.snapshot_type = c.snapshot_type
  ORDER BY
    c.snapshot_type DESC,
    c.group_code NULLS FIRST;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_cencom_weekly_delta(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cencom_weekly_delta(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_reliever_request_conflict(p_employee_id uuid)
 RETURNS TABLE(has_pending_request boolean, pending_request_id uuid, requested_account text, requested_store text, requested_by text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_have_full_access() OR COALESCE(public.get_my_role_level(), 0) >= 20) THEN
    RAISE EXCEPTION 'forbidden: insufficient role privileges' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    TRUE                      AS has_pending_request,
    war.id                    AS pending_request_id,
    a.account_name            AS requested_account,
    s.store_name              AS requested_store,
    war.requested_by          AS requested_by,
    war.created_at            AS created_at
  FROM workforce_assignment_requests war
  LEFT JOIN accounts a ON a.id = war.requested_account_id
  LEFT JOIN stores   s ON s.id = war.requested_store_id
  WHERE war.employee_id = p_employee_id
    AND war.status = 'Pending'
    AND (
      public.i_have_full_access()
      OR war.requested_account_id = ANY(public.get_my_allowed_account_ids())
      OR EXISTS (
        SELECT 1
        FROM public.plantilla p
        WHERE p.id = war.employee_id
          AND (
            p.account_id = ANY(public.get_my_allowed_account_ids())
            OR p.requesting_account_id = ANY(public.get_my_allowed_account_ids())
          )
      )
    )
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_reliever_request_conflict(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_reliever_request_conflict(uuid) TO authenticated;

-- ── 5. High: Enforce RBAC, Account Scope & Slot Checks on Vacancy/Coverage/Plantilla RPCs ─
-- Base: 20262701000067_sync_prod_rpc_hashes_and_data.sql
CREATE OR REPLACE FUNCTION public.close_vacancy_request(p_vacancy_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id uuid := public.get_my_profile_id();
  v_role       text := public.get_my_role();
  v_role_lvl   int  := COALESCE(public.get_my_role_level(), 0);
  v            public.vacancies;
BEGIN
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='28000'; END IF;
  IF NOT (public.i_have_full_access() OR v_role_lvl IN (70, 45, 42, 41, 40, 30)) THEN
    RAISE EXCEPTION 'Role % cannot close vacancies', v_role USING ERRCODE='42501';
  END IF;
  IF p_reason IS NULL OR btrim(p_reason) = '' THEN
    RAISE EXCEPTION 'Closure reason is required';
  END IF;

  SELECT * INTO v FROM public.vacancies WHERE id = p_vacancy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vacancy not found: %', p_vacancy_id; END IF;

  IF NOT (public.i_have_full_access() OR public.i_have_account_scope(v.account_id)) THEN
    RAISE EXCEPTION 'Vacancy % is outside your scope', p_vacancy_id USING ERRCODE='42501';
  END IF;

  IF v.status NOT IN ('Draft','Pending Approval','Open','On Hold') THEN
    RAISE EXCEPTION 'Cannot close vacancy in status %', v.status USING ERRCODE='check_violation';
  END IF;

  IF v.vcode IS NOT NULL THEN
    PERFORM public.fn_assert_vacancy_closeable(v.vcode);
  END IF;

  UPDATE public.vacancies
     SET status = 'Closed',
         closure_request_status = 'Approved',
         has_pending_closure = false,
         remarks = COALESCE(remarks,'') ||
                   CASE WHEN remarks IS NULL OR remarks='' THEN '' ELSE E'\n' END ||
                   '[CLOSED] ' || p_reason,
         updated_by = v_profile_id, updated_at = now()
   WHERE id = p_vacancy_id;

  PERFORM public.log_audit_event(
    'vacancies','UPDATE', p_vacancy_id,
    jsonb_build_object('status', v.status),
    jsonb_build_object('status','Closed','semantic_action','CLOSE_VACANCY','reason', p_reason,'actor_role', v_role)
  );
  RETURN jsonb_build_object('id', p_vacancy_id, 'status','Closed');
END;
$function$;

REVOKE ALL ON FUNCTION public.close_vacancy_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_vacancy_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.assign_applicant_to_vacancy(p_vacancy_id uuid, p_applicant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id     uuid := public.get_my_profile_id();
  v_role           text := public.get_my_role();
  v_role_lvl       int  := public.get_my_role_level();
  v                public.vacancies;
  v_app            public.applicants;
  v_src_account_id uuid;
BEGIN
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='28000'; END IF;

  IF v_role_lvl < 20 OR v_role = 'Viewer' OR v_role = 'Back Office' THEN
    RAISE EXCEPTION 'Role % cannot assign applicants', v_role USING ERRCODE='42501';
  END IF;

  SELECT * INTO v FROM public.vacancies WHERE id = p_vacancy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vacancy not found: %', p_vacancy_id; END IF;
  IF v.status <> 'Open' THEN
    RAISE EXCEPTION 'Can only assign applicants to Open vacancies (current: %)', v.status
      USING ERRCODE='check_violation';
  END IF;
  IF NOT (public.i_have_full_access() OR public.i_have_account_scope(v.account_id)) THEN
    RAISE EXCEPTION 'Vacancy outside your scope' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v_app FROM public.applicants WHERE id = p_applicant_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Applicant not found: %', p_applicant_id; END IF;

  IF COALESCE(v_app.is_archived, false) = true THEN
    RAISE EXCEPTION 'Cannot assign archived applicant %', p_applicant_id USING ERRCODE = '22023';
  END IF;
  IF lower(COALESCE(v_app.status, '')) IN (
    'hired', 'backout', 'failed', 'withdrew', 'rejected',
    'rejected_by_ops', 'rejected_by_hr', 'did_not_report'
  ) THEN
    RAISE EXCEPTION 'Cannot assign applicant in terminal status %', v_app.status USING ERRCODE = '22023';
  END IF;

  IF v_app.vacancy_vcode IS NOT NULL THEN
    SELECT src.account_id INTO v_src_account_id
    FROM public.vacancies src
    WHERE src.vcode = v_app.vacancy_vcode
    LIMIT 1;

    IF v_src_account_id IS NOT NULL
       AND NOT (public.i_have_full_access() OR public.i_have_account_scope(v_src_account_id)) THEN
      RAISE EXCEPTION 'Applicant outside your scope' USING ERRCODE='42501';
    END IF;
  END IF;

  UPDATE public.applicants
     SET vacancy_vcode = v.vcode,
         updated_by    = v_profile_id,
         updated_at    = now()
   WHERE id = p_applicant_id;

  PERFORM public.log_audit_event(
    'applicants','UPDATE', p_applicant_id,
    to_jsonb(v_app),
    jsonb_build_object('vacancy_vcode', v.vcode, 'vacancy_id', v.id,
                       'semantic_action','ASSIGN_APPLICANT_TO_VACANCY', 'actor_role', v_role)
  );
  RETURN jsonb_build_object('vacancy_id', v.id, 'applicant_id', p_applicant_id, 'vacancy_vcode', v.vcode);
END;
$function$;

REVOKE ALL ON FUNCTION public.assign_applicant_to_vacancy(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_applicant_to_vacancy(uuid, uuid) TO authenticated;

-- Base: 20262701000067_sync_prod_rpc_hashes_and_data.sql
CREATE OR REPLACE FUNCTION public._review_coverage_request_phase3(p_coverage_request_id uuid, p_decision request_status, p_reviewer_remarks text DEFAULT NULL::text, p_rejection_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor                   record;
  v_request                 public.coverage_requests%ROWTYPE;
  v_artifacts               jsonb;
  v_summary                 jsonb;
  v_execution_result        jsonb;
  v_structural_supported    boolean;
  v_executed_event_payload  jsonb;
  v_executed_at             timestamptz;
BEGIN

  -- ── Actor Resolution ───────────────────────────────────────────────────────
  SELECT * INTO v_actor FROM public._coverage_request_actor();
  IF v_actor.profile_id IS NULL THEN
    RAISE EXCEPTION 'forbidden: active profile not found'
      USING ERRCODE = '42501';
  END IF;

  -- ── Input validation ──────────────────────────────────────────────────────
  IF p_decision NOT IN ('approved'::public.request_status, 'rejected'::public.request_status) THEN
    RAISE EXCEPTION 'decision must be approved or rejected'
      USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'rejected'::public.request_status
     AND NULLIF(TRIM(COALESCE(p_rejection_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'rejection_reason is required'
      USING ERRCODE = '22023';
  END IF;

  -- ── Load request ─────────────────────────────────────────────────────────
  SELECT * INTO v_request
  FROM public.coverage_requests
  WHERE id = p_coverage_request_id
    AND archived_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'coverage request not found' USING ERRCODE = 'P0002';
  END IF;

  -- ── Self-Approval Guard ───────────────────────────────────────────────────
  IF v_request.requested_by = v_actor.profile_id THEN
    RAISE EXCEPTION 'forbidden: self-approval is not permitted'
      USING ERRCODE = '42501';
  END IF;

  -- ── Tiered Review Authorization ──────────────────────────────────────────
  IF NOT public.i_have_full_access() THEN
    IF public.get_my_role() = 'Encoder' THEN
      IF v_request.requested_by_role NOT IN ('Operations Manager', 'OM', 'TL', 'ATL', 'ATL/TL', 'HRCO') THEN
        RAISE EXCEPTION 'forbidden: Encoders may only review Coverage Requests submitted by Operations roles'
          USING ERRCODE = '42501';
      END IF;
      IF v_request.account_id IS NOT NULL AND NOT public.i_have_account_scope(v_request.account_id) THEN
        RAISE EXCEPTION 'forbidden: coverage request is outside your assigned account scope'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      RAISE EXCEPTION 'forbidden: only Head Admin, Super Admin, or Encoders (for Ops requests) can approve or reject Coverage Requests'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_request.status <> 'pending'::public.request_status THEN
    RAISE EXCEPTION 'coverage request can only be approved or rejected from pending status'
      USING ERRCODE = '22023';
  END IF;

  -- ── Payload validation ───────────────────────────────────────────────────
  PERFORM public._validate_coverage_request_payload(
    v_request.request_type,
    v_request.payload,
    v_request.account_id,
    v_request.position_id,
    v_request.employment_type,
    v_request.target_coverage_group_id,
    v_request.source_coverage_group_id,
    v_request.destination_coverage_group_id,
    p_coverage_request_id
  );

  -- ── Determine structural support ─────────────────────────────────────────
  v_structural_supported := v_request.request_type IN (
    'create_coverage_group'::public.request_type,
    'add_store'::public.request_type,
    'remove_store'::public.request_type,
    'convert_roving_to_stationary'::public.request_type,
    'dissolve_coverage_group'::public.request_type,
    'merge_coverage_groups'::public.request_type
  );

  v_artifacts := public._coverage_request_review_artifacts(v_request);
  v_summary := jsonb_build_object(
    'phase',                         'coverage_request_approval_phase_4',
    'generated_at',                   now(),
    'generated_by',                   v_actor.profile_id,
    'generated_by_name',              v_actor.full_name,
    'decision',                       p_decision,
    'structural_execution_enabled',   v_structural_supported
                                      AND p_decision = 'approved'::public.request_status
  ) || v_artifacts;

  IF p_decision = 'approved'::public.request_status THEN

    IF v_structural_supported THEN
      v_execution_result := public._execute_approved_coverage_request(
        v_request,
        v_actor.profile_id,
        v_actor.full_name,
        v_actor.role_name
      );
    ELSE
      v_execution_result := jsonb_build_object(
        'structural_execution_enabled', false,
        'request_type',                  v_request.request_type,
        'note',                          'Structural execution for this request type is deferred.'
      );
    END IF;

    v_summary := v_summary || jsonb_build_object('execution_result', v_execution_result);
    v_executed_at := CASE WHEN v_structural_supported THEN now() ELSE NULL END;

    UPDATE public.coverage_requests
    SET status           = 'approved'::public.request_status,
        approved_by      = v_actor.profile_id,
        approved_by_name = v_actor.full_name,
        approved_by_role = v_actor.role_name,
        approved_at      = now(),
        executed_at      = v_executed_at,
        reviewer_remarks = NULLIF(TRIM(COALESCE(p_reviewer_remarks, '')), ''),
        review_summary   = v_summary,
        updated_at       = now(),
        updated_by       = v_actor.profile_id
    WHERE id = p_coverage_request_id;

    v_executed_event_payload := jsonb_build_object(
      'event',         'coverage_request_approved',
      'request_type',  v_request.request_type,
      'executed',      v_structural_supported,
      'actor_role',    v_actor.role_name
    );

    PERFORM public.log_audit_event(
      'coverage_requests',
      'APPROVAL',
      p_coverage_request_id,
      jsonb_build_object('status', v_request.status),
      v_executed_event_payload || jsonb_build_object('status', 'approved')
    );

    RETURN jsonb_build_object(
      'request_id',    p_coverage_request_id,
      'status',        'approved',
      'executed',      v_structural_supported,
      'execution',     v_execution_result,
      'review_summary', v_summary
    );

  ELSE
    UPDATE public.coverage_requests
    SET status           = 'rejected'::public.request_status,
        rejected_by      = v_actor.profile_id,
        rejected_by_name = v_actor.full_name,
        rejected_by_role = v_actor.role_name,
        rejected_at      = now(),
        rejection_reason = TRIM(p_rejection_reason),
        reviewer_remarks = NULLIF(TRIM(COALESCE(p_reviewer_remarks, '')), ''),
        review_summary   = v_summary,
        updated_at       = now(),
        updated_by       = v_actor.profile_id
    WHERE id = p_coverage_request_id;

    PERFORM public.log_audit_event(
      'coverage_requests',
      'REJECTION',
      p_coverage_request_id,
      jsonb_build_object('status', v_request.status),
      jsonb_build_object('status', 'rejected', 'rejection_reason', TRIM(p_rejection_reason), 'actor_role', v_actor.role_name)
    );

    RETURN jsonb_build_object(
      'request_id',       p_coverage_request_id,
      'status',           'rejected',
      'rejection_reason', TRIM(p_rejection_reason),
      'review_summary',   v_summary
    );
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public._review_coverage_request_phase3(uuid, request_status, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._review_coverage_request_phase3(uuid, request_status, text, text) TO authenticated;

-- Fix self-review profile ID comparison & restore service_role-only lock (check-sql-contracts.mjs)
CREATE OR REPLACE FUNCTION public.fn_can_review_coverage_request(p_coverage_request_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req        record;
  v_profile_id uuid := public.get_my_profile_id();
BEGIN
  IF public.i_have_full_access() THEN
    RETURN TRUE;
  END IF;

  IF public.get_my_role() = 'Encoder' THEN
    IF p_coverage_request_id IS NULL THEN
      RETURN TRUE;
    END IF;

    SELECT requested_by, requested_by_role, account_id INTO v_req
    FROM public.coverage_requests
    WHERE id = p_coverage_request_id;

    IF NOT FOUND THEN
      RETURN FALSE;
    END IF;

    IF v_req.requested_by = v_profile_id THEN
      RETURN FALSE;
    END IF;

    IF v_req.account_id IS NOT NULL AND NOT public.i_have_account_scope(v_req.account_id) THEN
      RETURN FALSE;
    END IF;

    RETURN v_req.requested_by_role IN ('Operations Manager', 'OM', 'TL', 'ATL', 'ATL/TL', 'HRCO');
  END IF;

  RETURN FALSE;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_can_review_coverage_request(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_can_review_coverage_request(uuid) TO service_role;

-- Base: 20262701000067_sync_prod_rpc_hashes_and_data.sql
CREATE OR REPLACE FUNCTION public.update_deployed_employee_id(p_hr_emploc_id uuid, p_new_employee_no text, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor_profile_id uuid := public.get_my_profile_id();
  v_actor_name       text := public.get_my_full_name();
  v_clean_id         text := btrim(coalesce(p_new_employee_no, ''));
  v_reason           text := btrim(coalesce(p_reason, ''));
  v_emp              public.hr_emploc;
  v_old_id           text;
  v_check            jsonb;
BEGIN
  IF v_clean_id = '' THEN
    RAISE EXCEPTION 'New Employee ID is required' USING ERRCODE = '22023';
  END IF;
  IF v_reason = '' THEN
    RAISE EXCEPTION 'Reason for edit is required' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_edit_deployed_hr_emploc() THEN
    RAISE EXCEPTION 'forbidden: Super Admin or Data Team (Encoder, Head Admin) required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_emp FROM public.hr_emploc WHERE id = p_hr_emploc_id FOR UPDATE;
  IF NOT FOUND OR v_emp.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Record not found or archived' USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account_id = ANY(public.get_my_allowed_account_ids()))
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'forbidden: record is outside your account scope' USING ERRCODE = '42501';
  END IF;

  v_old_id := v_emp.employee_no;

  v_check := public.check_ecosystem_employee_id_unique(v_clean_id, p_hr_emploc_id);
  IF (v_check->>'is_unique')::boolean = false THEN
    RAISE EXCEPTION '%', (v_check->>'message') USING ERRCODE = '23505';
  END IF;

  UPDATE public.hr_emploc
  SET employee_no = v_clean_id,
      emploc_no   = v_clean_id,
      updated_at  = now(),
      updated_by  = v_actor_profile_id
  WHERE id = p_hr_emploc_id;

  UPDATE public.plantilla
  SET employee_no = v_clean_id,
      emploc_no   = v_clean_id,
      updated_at  = now(),
      updated_by  = v_actor_profile_id
  WHERE hr_emploc_id = p_hr_emploc_id
     OR (v_old_id IS NOT NULL AND employee_no = v_old_id);

  PERFORM public.log_audit_event(
    'hr_emploc',
    'UPDATE',
    p_hr_emploc_id,
    jsonb_build_object('employee_no', v_old_id),
    jsonb_build_object(
      'employee_no', v_clean_id,
      'reason', v_reason,
      'log_message', format('Updated Employee ID from %s to %s (Reason: %s) by %s', coalesce(v_old_id, 'None'), v_clean_id, v_reason, v_actor_name)
    )
  );

  RETURN jsonb_build_object(
    'status', 'ok',
    'old_id', v_old_id,
    'new_id', v_clean_id,
    'message', format('Updated Employee ID from %s to %s', coalesce(v_old_id, 'None'), v_clean_id)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.update_deployed_employee_id(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_deployed_employee_id(uuid, text, text) TO authenticated;

-- ── 6. High & ADR-001: move_to_plantilla Scope Guard, Lock & Slot Authority ──
-- Base: 20262701000067_sync_prod_rpc_hashes_and_data.sql
CREATE OR REPLACE FUNCTION public.move_to_plantilla(p_id uuid)
 RETURNS plantilla
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_emp             public.hr_emploc;
  v_pl              public.plantilla;
  v_actor           uuid := get_my_profile_id();
  v_is_pool         boolean := false;
  v_pool_type_id    uuid;
  v_home_account_id uuid;
  v_home_acct       public.accounts;
  v_slot_id         uuid := NULL;
  v_slot_auth       jsonb;
  v_pool_slot_id    uuid := NULL;
BEGIN
  IF NOT (i_have_full_access() OR get_my_role() = 'Encoder') THEN
    RAISE EXCEPTION 'forbidden: Data Team role required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_emp FROM hr_emploc WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_emp.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'hr_emploc % not found or archived', p_id USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account_id = ANY(public.get_my_allowed_account_ids()))
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'forbidden: hr_emploc % is outside your account scope', p_id
      USING ERRCODE = '42501';
  END IF;

  IF v_emp.status <> 'Ready for Plantilla' THEN
    RAISE EXCEPTION 'cannot move: status is "%", expected "Ready for Plantilla"', v_emp.status
      USING ERRCODE = '22023';
  END IF;
  IF v_emp.employee_no IS NULL THEN
    RAISE EXCEPTION 'cannot move: employee_no is null' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent deployments for the same employee_no
  PERFORM pg_advisory_xact_lock(hashtext('plantilla_emp_no:' || btrim(v_emp.employee_no)));

  IF EXISTS (
    SELECT 1
      FROM public.plantilla
     WHERE hr_emploc_id              = p_id
       AND COALESCE(is_deleted, false) = false
  ) THEN
    RAISE EXCEPTION 'hr_emploc % already moved to plantilla', p_id USING ERRCODE = '23505';
  END IF;

  IF v_emp.moved_to_plantilla_at IS NOT NULL THEN
    RAISE EXCEPTION
      'hr_emploc % already has moved_to_plantilla_at set', p_id USING ERRCODE = '23505';
  END IF;

  IF v_emp.vacancy_id IS NOT NULL THEN
    SELECT v.is_pool_vacancy, v.pool_type_id, v.home_account_id
      INTO v_is_pool, v_pool_type_id, v_home_account_id
      FROM vacancies v
     WHERE v.id = v_emp.vacancy_id;
  END IF;
  v_is_pool := COALESCE(v_is_pool, false);

  IF NOT v_is_pool AND COALESCE(v_emp.assignment_type, 'Stationary') <> 'Roving' AND v_emp.coverage_slot_id IS NULL THEN
    SELECT id INTO v_slot_id
    FROM public.plantilla_slots
    WHERE legacy_vcode = v_emp.vcode
      AND slot_status = 'open'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_slot_id IS NULL THEN
      IF v_emp.slot_id IS NOT NULL THEN
        SELECT id INTO v_slot_id
        FROM public.plantilla_slots
        WHERE id = v_emp.slot_id
          AND slot_status IN ('open', 'hr_processing')
        FOR UPDATE SKIP LOCKED;
      END IF;

      IF v_slot_id IS NULL THEN
        RAISE EXCEPTION 'No available headcount for this VCode.' USING ERRCODE = '22023';
      END IF;
    END IF;

    v_slot_auth := public.fn_set_slot_status(
      p_slot_id      => v_slot_id,
      p_new_status   => 'hr_processing',
      p_reason_code  => NULL,
      p_performed_by => v_actor,
      p_remarks      => 'move_to_plantilla: slot reserved for hr_emploc ' || p_id::text
    );
    IF (v_slot_auth->>'status') NOT IN ('ok', 'no_op') THEN
      RAISE EXCEPTION 'move_to_plantilla: slot % reservation blocked: %',
        v_slot_id, COALESCE(v_slot_auth->>'blocked_reason', 'unknown')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_is_pool THEN
    IF v_home_account_id IS NULL THEN
      RAISE EXCEPTION 'pool vacancy % has no home_account_id — cannot route to pool',
        v_emp.vcode USING ERRCODE = '22023';
    END IF;

    SELECT * INTO v_home_acct FROM accounts WHERE id = v_home_account_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'home account % not found', v_home_account_id USING ERRCODE = 'P0002';
    END IF;

    IF EXISTS (
      SELECT 1 FROM plantilla
       WHERE employee_no = v_emp.employee_no
         AND account_id  = v_home_account_id
         AND is_deleted  = false
         AND status IN ('Active', 'For Deactivation', 'On Leave')
    ) THEN
      RAISE EXCEPTION
        'pool plantilla already has active record for employee_no % under home account',
        v_emp.employee_no USING ERRCODE = '23505';
    END IF;

    SELECT id INTO v_pool_slot_id
      FROM public.workforce_pool_slots
     WHERE vcode = v_emp.vcode
       AND deleted_at IS NULL
       AND is_active = true
       AND status = 'open'
     ORDER BY created_at ASC
     LIMIT 1
     FOR UPDATE SKIP LOCKED;

    IF v_pool_slot_id IS NULL THEN
      RAISE EXCEPTION 'No available pool slot for VCode %.', v_emp.vcode USING ERRCODE = '22023';
    END IF;

    INSERT INTO plantilla (
      account,              account_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      civil_status,         date_of_birth,
      sss_no,               philhealth_no,          pagibig_no,
      date_hired,           vacancy_id,              vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      is_pool_employee,     pool_type_id,
      requesting_account,   requesting_account_id,   requesting_store_id,
      status,               tagged_at,
      moved_by_user_id,     created_by,              updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_home_acct.account_name, v_home_acct.id,
      NULL, NULL,
      v_emp.position,           v_emp.position_id_snapshot,
      v_emp.employee_no,        v_emp.employee_no,
      COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
      COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_emp.sss_snapshot,       v_emp.philhealth_snapshot,    v_emp.pagibig_snapshot,
      v_emp.hired_date,         v_emp.vacancy_id,             v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name,          v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot,  v_emp.area_name_snapshot,
      v_emp.id,
      true,                     v_pool_type_id,
      v_emp.account,            v_emp.account_id,             v_emp.store_id,
      'Active',                 CURRENT_DATE,
      v_actor, v_actor, v_actor,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_emp.vacancy_id IS NOT NULL THEN
      UPDATE vacancies
         SET status     = 'Filled',
             updated_at = NOW(),
             updated_by = v_actor
       WHERE id = v_emp.vacancy_id
         AND NOT EXISTS (
           SELECT 1 FROM public.workforce_pool_slots wps
           WHERE wps.vcode = v_emp.vcode
             AND wps.deleted_at IS NULL
             AND wps.is_active = true
             AND wps.status = 'open'
         );
    END IF;

    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_actor
     WHERE vcode      = v_emp.vcode
       AND status     IN ('Open', 'For Sourcing')
       AND COALESCE(is_archived, false) = false
       AND deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.workforce_pool_slots wps
         WHERE wps.vcode = v_emp.vcode
           AND wps.deleted_at IS NULL
           AND wps.is_active = true
           AND wps.status = 'open'
       );

    UPDATE public.workforce_pool_slots
       SET status               = 'filled',
           occupant_employee_id = v_pl.id,
           updated_at           = NOW()
     WHERE id = v_pool_slot_id;

  ELSIF v_emp.assignment_type = 'Roving' THEN

    IF EXISTS (
      SELECT 1 FROM plantilla
       WHERE roving_assignment_id = v_emp.roving_assignment_id
         AND is_deleted = false
    ) THEN
      RAISE EXCEPTION
        'roving plantilla master already exists for roving_assignment_id %. '
        'Use link_late_store_to_plantilla for new store additions.',
        v_emp.roving_assignment_id USING ERRCODE = '23505';
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM hr_emploc_store_links
       WHERE hr_emploc_id = p_id
         AND status       = 'Confirmed'
         AND deleted_at   IS NULL
    ) THEN
      RAISE EXCEPTION 'no confirmed store links found for roving hr_emploc %', p_id
        USING ERRCODE = '22023';
    END IF;

    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      civil_status,         date_of_birth,
      sss_no,               philhealth_no,         pagibig_no,
      date_hired,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      roving_assignment_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,            updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
      v_emp.position, v_emp.position_id_snapshot,
      v_emp.employee_no, v_emp.employee_no,
      COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
      COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.roving_assignment_id,
      'Roving',
      'Active', CURRENT_DATE,
      v_actor, v_actor, v_actor,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    INSERT INTO public.plantilla_store_links (
      plantilla_id,
      roving_assignment_id,
      hr_emploc_store_link_id,
      vacancy_id,
      vcode,
      store_name,
      account,
      status,
      linked_at,
      linked_by,
      created_by,
      updated_by
    )
    SELECT
      v_pl.id,
      sl.roving_assignment_id,
      sl.id,
      sl.vacancy_id,
      sl.vcode,
      sl.store_name,
      sl.account,
      'Active',
      NOW(),
      v_actor,
      v_actor,
      v_actor
    FROM public.hr_emploc_store_links sl
    WHERE sl.hr_emploc_id = p_id
      AND sl.status       = 'Confirmed'
      AND sl.deleted_at   IS NULL;

    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_actor
     WHERE id IN (
       SELECT vacancy_id
         FROM public.hr_emploc_store_links
        WHERE hr_emploc_id = p_id
          AND status       = 'Confirmed'
          AND deleted_at   IS NULL
          AND vacancy_id   IS NOT NULL
     )
     AND status NOT IN ('Filled', 'Closed', 'Archived');

    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_actor
     WHERE vcode      = v_emp.vcode
       AND status     IN ('Open', 'For Sourcing')
       AND COALESCE(is_archived, false) = false
       AND deleted_at IS NULL;

  ELSE

    IF v_emp.coverage_slot_id IS NOT NULL THEN
      INSERT INTO plantilla (
        account,              account_id,           chain_id,             province_id,
        position,             position_id,
        employee_no,          emploc_no,
        employee_name,        employee_name_snapshot,
        civil_status,         date_of_birth,
        sss_no,               philhealth_no,         pagibig_no,
        date_hired,           vacancy_id,            vacancy_code_snapshot,
        vcode,
        hrco_name,            hrco_user_id_snapshot,
        om_user_id_snapshot,  atl_user_id_snapshot,
        area,                 area_name_snapshot,
        hr_emploc_id,
        coverage_slot_id,     coverage_group_id,
        deployment_type,
        status,               tagged_at,
        moved_by_user_id,     created_by,            updated_by,
        created_at,           updated_at
      )
      VALUES (
        v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
        v_emp.position, v_emp.position_id_snapshot,
        v_emp.employee_no, v_emp.employee_no,
        COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
        COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
        v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
        v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
        v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
        v_emp.vcode,
        v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
        v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
        v_emp.area_name_snapshot, v_emp.area_name_snapshot,
        v_emp.id,
        v_emp.coverage_slot_id, v_emp.coverage_group_id,
        'Roving',
        'Active', CURRENT_DATE,
        v_actor, v_actor, v_actor,
        NOW(), NOW()
      )
      RETURNING * INTO v_pl;

      IF v_emp.vacancy_id IS NOT NULL THEN
        UPDATE vacancies
           SET status     = 'Filled',
               updated_at = NOW(),
               updated_by = v_actor
         WHERE id = v_emp.vacancy_id;
      END IF;

      UPDATE public.vacancies
         SET status     = 'Filled',
             updated_at = NOW(),
             updated_by = v_actor
       WHERE vcode      = v_emp.vcode
         AND status     IN ('Open', 'For Sourcing')
         AND COALESCE(is_archived, false) = false
         AND deleted_at IS NULL;

    ELSE
      IF EXISTS (
        SELECT 1 FROM plantilla
         WHERE employee_no = v_emp.employee_no
           AND is_deleted  = false
           AND status IN ('Active', 'For Deactivation', 'On Leave')
      ) THEN
        RAISE EXCEPTION 'plantilla already has active record for employee_no %',
          v_emp.employee_no USING ERRCODE = '23505';
      END IF;

      INSERT INTO plantilla (
        account,              account_id,            chain_id,             store_id,
        store_name,           position,              position_id,
        province_id,
        employee_no,          emploc_no,
        employee_name,        employee_name_snapshot,
        civil_status,         date_of_birth,
        sss_no,               philhealth_no,          pagibig_no,
        date_hired,           vacancy_id,              vacancy_code_snapshot,
        vcode,
        hrco_name,            hrco_user_id_snapshot,
        om_user_id_snapshot,  atl_user_id_snapshot,
        area,                 area_name_snapshot,
        hr_emploc_id,
        status,               tagged_at,
        moved_by_user_id,     created_by,              updated_by,
        created_at,           updated_at
      )
      VALUES (
        v_emp.account,        v_emp.account_id,       v_emp.chain_id,       v_emp.store_id,
        v_emp.store_name,     v_emp.position,         v_emp.position_id_snapshot,
        v_emp.province_id,
        v_emp.employee_no,    v_emp.employee_no,
        COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
        COALESCE(v_emp.employee_name_snapshot, v_emp.applicant_name),
        v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
        v_emp.sss_snapshot,   v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
        v_emp.hired_date,     v_emp.vacancy_id,        v_emp.vacancy_code_snapshot,
        v_emp.vcode,
        v_emp.hrco_name,      v_emp.hrco_user_id_snapshot,
        v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
        v_emp.area_name_snapshot, v_emp.area_name_snapshot,
        v_emp.id,
        'Active',             CURRENT_DATE,
        v_actor, v_actor, v_actor, NOW(), NOW()
      )
      RETURNING * INTO v_pl;

    END IF;

  END IF;

  IF v_slot_id IS NOT NULL THEN
    v_slot_auth := public.fn_set_slot_status(
      p_slot_id               => v_slot_id,
      p_new_status            => 'filled',
      p_reason_code           => NULL,
      p_performed_by          => v_actor,
      p_remarks               => 'move_to_plantilla: slot filled by plantilla ' || v_pl.id::text,
      p_occupant_plantilla_id => v_pl.id
    );
    IF (v_slot_auth->>'status') NOT IN ('ok', 'no_op') THEN
      RAISE EXCEPTION 'move_to_plantilla: slot % finalization blocked: %',
        v_slot_id, COALESCE(v_slot_auth->>'blocked_reason', 'unknown')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF NOT v_is_pool AND COALESCE(v_emp.assignment_type, 'Stationary') <> 'Roving' AND v_emp.coverage_slot_id IS NULL THEN
    IF v_emp.vacancy_id IS NOT NULL THEN
      UPDATE vacancies
         SET status     = 'Filled',
             updated_at = NOW(),
             updated_by = v_actor
       WHERE id = v_emp.vacancy_id
         AND NOT EXISTS (
           SELECT 1 FROM public.plantilla_slots ps
           WHERE ps.legacy_vcode = v_emp.vcode
             AND ps.is_roving    = false
             AND ps.slot_status IN ('open', 'pipeline', 'hr_processing')
         );
    END IF;

    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_actor
     WHERE vcode      = v_emp.vcode
       AND status     IN ('Open', 'For Sourcing')
       AND COALESCE(is_archived, false) = false
       AND deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM public.plantilla_slots ps
         WHERE ps.legacy_vcode = v_emp.vcode
           AND ps.is_roving    = false
           AND ps.slot_status IN ('open', 'pipeline', 'hr_processing')
       );
  END IF;

  UPDATE hr_emploc
     SET status                = 'Moved to Plantilla',
         hr_status             = 'Transferred',
         moved_to_plantilla_at = NOW(),
         moved_to_plantilla_by = v_actor,
         updated_at            = NOW(),
         updated_by            = v_actor
   WHERE id = p_id;

  PERFORM log_audit_event('plantilla', 'INSERT', v_pl.id, NULL, to_jsonb(v_pl));
  PERFORM log_audit_event('hr_emploc', 'UPDATE', p_id, to_jsonb(v_emp),
                          to_jsonb((SELECT h FROM hr_emploc h WHERE h.id = p_id)));

  IF v_emp.coverage_slot_id IS NOT NULL THEN
    PERFORM public.fn_sync_coverage_slot_to_active(
      p_coverage_slot_id => v_emp.coverage_slot_id,
      p_plantilla_id     => v_pl.id,
      p_performed_by     => v_actor,
      p_source_fn        => 'move_to_plantilla'
    );
  END IF;

  RETURN v_pl;
END
$function$;

REVOKE ALL ON FUNCTION public.move_to_plantilla(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_to_plantilla(uuid) TO authenticated;

-- ── 7. High: New Store, AMR, Vacancy Closure & HR Emploc Scope/RBAC Hardening ─
-- Base: 20262701000065_fix_new_store_approval_reviewer_name.sql
CREATE OR REPLACE FUNCTION public.approve_new_store_request(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reviewer_id         uuid;
  v_reviewer_name       text;
  v_reviewer_role       text;
  v_req                 public.new_store_requests;
  v_new_store_id        uuid;
  v_requester_auth      uuid;
  v_requester_role      text;
  v_vcode               text;
  v_vacancy_id          uuid;
  v_existing_vacancy_id uuid;
  v_existing_slot_id    uuid;
  v_account_name        text;
  v_group_id            uuid;
  v_group_name          text;
  v_position_id         uuid;
  v_position_name       text;
  v_hrco_user_id        uuid;
  v_hrco_name           text;
  v_requester_name      text;
  v_om_user_id          uuid;
  v_om_auth_id          uuid;
  v_om_role             text;
  v_next_ordinal        integer;
  v_ordinal             integer;
BEGIN
  -- Auth guard: Data Team (Encoder=30) or Full Access (Head Admin=90, Super Admin=100)
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_have_full_access() OR public.get_my_role() = 'Encoder') THEN
    RAISE EXCEPTION 'Insufficient permissions — Data Team, Head Admin, or Super Admin required'
      USING ERRCODE = '42501';
  END IF;

  v_reviewer_id := public.get_current_profile_id();
  IF v_reviewer_id IS NULL THEN
    RAISE EXCEPTION 'No active profile found for authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(
      NULLIF(CONCAT_WS(', ', NULLIF(TRIM(up.last_name), ''), NULLIF(TRIM(up.first_name), '')), ''),
      NULLIF(TRIM(up.full_name), ''),
      'Unknown'
    ),
    COALESCE(ro.role_name, 'admin')
  INTO v_reviewer_name, v_reviewer_role
  FROM public.users_profile up
  LEFT JOIN public.roles ro ON ro.id = up.role_id
  WHERE up.id = v_reviewer_id;

  SELECT * INTO v_req
  FROM public.new_store_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'New store request not found: %', p_request_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status NOT IN ('pending', 'pending_super_admin') THEN
    RAISE EXCEPTION 'Request is not in pending status (current: %)', v_req.status
      USING ERRCODE = 'P0001';
  END IF;

  IF v_req.account_id IS NULL THEN
    RAISE EXCEPTION 'MOTHER_ACCOUNT_UNRESOLVED: Mother account must be standardized by Data Team before approval.'
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_req.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: new store request is outside your assigned account scope'
      USING ERRCODE = '42501';
  END IF;

  SELECT a.account_name, COALESCE(v_req.group_id, a.group_id), a.hrco_user_id, a.om_user_id
  INTO v_account_name, v_group_id, v_hrco_user_id, v_om_user_id
  FROM public.accounts a
  WHERE a.id = v_req.account_id;

  IF v_group_id IS NOT NULL THEN
    SELECT group_name INTO v_group_name
    FROM public.groups WHERE id = v_group_id;
  END IF;

  IF v_hrco_user_id IS NOT NULL THEN
    SELECT full_name INTO v_hrco_name
    FROM public.users_profile WHERE id = v_hrco_user_id;
  END IF;

  SELECT p.id, p.position_name
  INTO v_position_id, v_position_name
  FROM public.positions p
  WHERE lower(trim(p.position_name)) = lower(trim(COALESCE(v_req.position, 'Merchandiser')))
  ORDER BY p.created_at ASC
  LIMIT 1;

  SELECT COALESCE(NULLIF(TRIM(v_req.requested_by_name), ''), up.full_name, v_reviewer_name)
  INTO v_requester_name
  FROM public.users_profile up
  WHERE up.id = v_req.requested_by;

  IF COALESCE(v_req.request_type, 'new_store') = 'reactivation' THEN
    v_new_store_id := v_req.store_id;

    SELECT vcode INTO v_vcode
    FROM public.stores
    WHERE id = v_new_store_id;

    IF v_vcode IS NULL OR TRIM(v_vcode) = '' THEN
      v_vcode := public.generate_vcode_for_account(v_req.account_id);
    END IF;

    UPDATE public.stores
    SET
      is_active   = true,
      is_archived = false,
      status      = 'active',
      archived_at = NULL,
      vcode       = v_vcode,
      approved_by = v_reviewer_id,
      approved_at = NOW(),
      updated_at  = NOW()
    WHERE id = v_new_store_id;

    SELECT id INTO v_existing_vacancy_id
    FROM public.vacancies
    WHERE vcode = v_vcode
    LIMIT 1;

    IF v_existing_vacancy_id IS NOT NULL THEN
      UPDATE public.vacancies
      SET
        status               = 'Open',
        is_archived          = false,
        required_headcount   = 1,
        vacant_date          = CURRENT_DATE,
        position             = COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
        position_id          = v_position_id,
        store_id             = v_new_store_id,
        account_id           = v_req.account_id,
        group_id             = v_group_id,
        store_name           = v_req.store_name,
        area_name            = v_req.province,
        area_city            = v_req.city,
        province             = v_req.province,
        chain                = v_group_name,
        chain_id             = v_group_id,
        vacancy_type         = 'New',
        employment_type      = 'Stationary',
        urgency_level        = 'Medium',
        triggered_by_user_id = COALESCE(v_req.requested_by, v_reviewer_id),
        triggered_by_name    = COALESCE(v_requester_name, v_reviewer_name),
        hrco_user_id         = v_hrco_user_id,
        hrco_name            = v_hrco_name,
        source               = 'hc_request',
        updated_at           = NOW(),
        updated_by           = v_reviewer_id
      WHERE id = v_existing_vacancy_id
      RETURNING id INTO v_vacancy_id;
    ELSE
      INSERT INTO public.vacancies (
        vcode, account, position, status,
        account_id, store_id, position_id, group_id,
        area_name, store_name, vacant_date,
        required_headcount, source_plantilla_id,
        vacancy_type, employment_type, urgency_level,
        triggered_by_user_id, triggered_by_name,
        hrco_user_id, hrco_name,
        source, area_city, province,
        chain, chain_id,
        created_by, updated_by
      ) VALUES (
        v_vcode,
        COALESCE(v_account_name, v_req.account_name),
        COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
        'Open',
        v_req.account_id,
        v_new_store_id,
        v_position_id,
        v_group_id,
        v_req.province,
        v_req.store_name,
        CURRENT_DATE,
        1,
        NULL,
        'New',
        'Stationary',
        'Medium',
        COALESCE(v_req.requested_by, v_reviewer_id),
        COALESCE(v_requester_name, v_reviewer_name),
        v_hrco_user_id,
        v_hrco_name,
        'hc_request',
        v_req.city,
        v_req.province,
        v_group_name,
        v_group_id,
        v_reviewer_id,
        v_reviewer_id
      )
      RETURNING id INTO v_vacancy_id;
    END IF;

    SELECT id INTO v_existing_slot_id
    FROM public.plantilla_slots
    WHERE (store_id = v_new_store_id OR legacy_vcode = v_vcode)
      AND slot_status = 'open'
      AND closed_at IS NULL
    LIMIT 1;

    IF v_existing_slot_id IS NULL THEN
      SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
      FROM public.plantilla_slots
      WHERE store_id = v_new_store_id OR legacy_vcode = v_vcode;

      IF NOT EXISTS (
        SELECT 1 FROM public.plantilla_slots
        WHERE legacy_vcode = v_vcode
          AND slot_ordinal = v_next_ordinal::smallint
      ) THEN
        INSERT INTO public.plantilla_slots (
          store_id, account_id, group_id,
          position, employment_type, is_roving,
          slot_status, slot_ordinal, legacy_vcode,
          current_occupant_plantilla_id,
          created_at, updated_at, created_by, updated_by
        ) VALUES (
          v_new_store_id, v_req.account_id, v_group_id,
          COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
          'stationary', false,
          'open', v_next_ordinal::smallint, v_vcode,
          NULL,
          NOW(), NOW(), v_reviewer_id, v_reviewer_id
        );
      END IF;
    END IF;

  ELSE
    INSERT INTO public.stores (
      account_id,
      group_id,
      store_name,
      area_city,
      province,
      is_active,
      status,
      created_by,
      approved_by,
      approved_at
    ) VALUES (
      v_req.account_id,
      v_req.group_id,
      v_req.store_name,
      v_req.city,
      v_req.province,
      true,
      'active',
      v_req.requested_by,
      v_reviewer_id,
      NOW()
    )
    RETURNING id INTO v_new_store_id;

    IF COALESCE(v_req.requested_hc, 0) >= 1
       AND NULLIF(TRIM(COALESCE(v_req.position, '')), '') IS NOT NULL
    THEN
      v_vcode := public.generate_vcode_for_account(v_req.account_id);

      UPDATE public.stores
      SET vcode = v_vcode
      WHERE id = v_new_store_id
        AND (vcode IS NULL OR trim(vcode) = '');

      INSERT INTO public.vacancies (
        vcode, account, position, status,
        account_id, store_id, position_id, group_id,
        area_name, store_name, vacant_date,
        required_headcount, source_plantilla_id,
        vacancy_type, employment_type, urgency_level,
        triggered_by_user_id, triggered_by_name,
        hrco_user_id, hrco_name,
        source, area_city, province,
        chain, chain_id,
        created_by, updated_by
      ) VALUES (
        v_vcode,
        COALESCE(v_account_name, v_req.account_name),
        COALESCE(v_position_name, trim(v_req.position)),
        'Open',
        v_req.account_id,
        v_new_store_id,
        v_position_id,
        v_group_id,
        v_req.province,
        v_req.store_name,
        CURRENT_DATE,
        v_req.requested_hc,
        NULL,
        'New',
        'Stationary',
        'Medium',
        COALESCE(v_req.requested_by, v_reviewer_id),
        COALESCE(v_requester_name, v_reviewer_name),
        v_hrco_user_id,
        v_hrco_name,
        'hc_request',
        v_req.city,
        v_req.province,
        v_group_name,
        v_group_id,
        v_reviewer_id,
        v_reviewer_id
      )
      RETURNING id INTO v_vacancy_id;

      FOR v_ordinal IN 1 .. GREATEST(COALESCE(v_req.requested_hc, 1), 1) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.plantilla_slots
          WHERE legacy_vcode = v_vcode
            AND slot_ordinal = v_ordinal::smallint
        ) THEN
          INSERT INTO public.plantilla_slots (
            store_id, account_id, group_id,
            position, employment_type, is_roving,
            slot_status, slot_ordinal, legacy_vcode,
            current_occupant_plantilla_id,
            created_at, updated_at, created_by, updated_by
          ) VALUES (
            v_new_store_id, v_req.account_id, v_group_id,
            COALESCE(v_position_name, trim(v_req.position)),
            'stationary', false,
            'open', v_ordinal::smallint, v_vcode,
            NULL,
            NOW(), NOW(), v_reviewer_id, v_reviewer_id
          );
        END IF;
      END LOOP;
    END IF;
  END IF;

  UPDATE public.new_store_requests
  SET
    status           = 'approved',
    reviewed_by      = v_reviewer_id,
    reviewed_by_name = v_reviewer_name,
    reviewed_at      = NOW(),
    created_store_id = v_new_store_id,
    updated_at       = NOW()
  WHERE id = p_request_id;

  IF v_req.requested_by IS NOT NULL THEN
    SELECT auth_user_id, role_id::text
    INTO v_requester_auth, v_requester_role
    FROM public.users_profile
    WHERE id = v_req.requested_by;

    SELECT COALESCE(r.role_name, 'requester')
    INTO v_requester_role
    FROM public.users_profile up
    LEFT JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = v_req.requested_by;

    IF v_requester_auth IS NOT NULL THEN
      PERFORM public.notify_user(
        p_recipient_user_id => v_requester_auth,
        p_recipient_role => COALESCE(v_requester_role, 'requester'),
        p_title          => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'Store Reactivation Approved'
                              ELSE 'New Store Request Approved'
                            END,
        p_message        => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN format(
                                  'Your reactivation request for %s (%s) under %s has been approved. Original VCode %s preserved with 1 Open Vacancy.',
                                  v_req.store_name, v_req.city, COALESCE(v_account_name, v_req.account_name), v_vcode
                                )
                              ELSE format(
                                'Your new store request for %s (%s, %s) under %s has been approved by %s.',
                                v_req.store_name, v_req.city, v_req.province, COALESCE(v_account_name, v_req.account_name), v_reviewer_name
                              )
                            END,
        p_notification_type => 'approval',
        p_event_type     => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'store_reactivation_approved'
                              ELSE 'new_store_approved'
                            END,
        p_reference_type => 'new_store_request',
        p_reference_id   => p_request_id::text,
        p_deep_link_route => '/approvals?tab=new_stores'
      );
    END IF;
  END IF;

  IF v_om_user_id IS NOT NULL AND v_om_user_id IS DISTINCT FROM v_req.requested_by THEN
    SELECT up.auth_user_id, COALESCE(r.role_name, 'OM')
    INTO v_om_auth_id, v_om_role
    FROM public.users_profile up
    LEFT JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = v_om_user_id;

    IF v_om_auth_id IS NOT NULL THEN
      PERFORM public.notify_user(
        p_recipient_user_id => v_om_auth_id,
        p_recipient_role => COALESCE(v_om_role, 'OM'),
        p_title          => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'Store Reactivated'
                              ELSE 'New Store Approved'
                            END,
        p_message        => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN format(
                                  'Store %s under %s has been reactivated (VCode: %s) with 1 Open Vacancy for %s.',
                                  v_req.store_name, COALESCE(v_account_name, v_req.account_name), v_vcode, COALESCE(v_position_name, trim(v_req.position), 'Merchandiser')
                                )
                              ELSE format(
                                'New store %s (%s, %s) under %s has been approved.',
                                v_req.store_name, v_req.city, v_req.province, COALESCE(v_account_name, v_req.account_name)
                              )
                            END,
        p_notification_type => 'approval',
        p_event_type     => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'store_reactivation_approved'
                              ELSE 'new_store_approved'
                            END,
        p_reference_type => 'new_store_request',
        p_reference_id   => p_request_id::text,
        p_deep_link_route => '/approvals?tab=new_stores'
      );
    END IF;
  END IF;

  PERFORM public.log_audit_event(
    p_module    => 'new_store_requests',
    p_action    => 'UPDATE',
    p_record_id => p_request_id,
    p_old_data  => jsonb_build_object('status', v_req.status),
    p_new_data  => jsonb_build_object(
      'status',         'approved',
      'event',          CASE WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation' THEN 'STORE_REACTIVATION_APPROVED' ELSE 'NEW_STORE_APPROVED' END,
      'request_type',   COALESCE(v_req.request_type, 'new_store'),
      'store_id',       v_new_store_id,
      'store_name',     v_req.store_name,
      'account_id',     v_req.account_id,
      'vcode',          v_vcode,
      'vacancy_id',     v_vacancy_id,
      'requested_hc',   v_req.requested_hc,
      'reviewed_by',    v_reviewer_name
    )
  );

  RETURN jsonb_build_object(
    'ok',           true,
    'request_id',   p_request_id,
    'store_id',     v_new_store_id,
    'vcode',        v_vcode,
    'vacancy_id',   v_vacancy_id,
    'request_type', COALESCE(v_req.request_type, 'new_store')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_new_store_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_new_store_request(uuid) TO authenticated;

-- Base: 20262701000055_security_audit_wave2_concurrency_and_leases.sql
CREATE OR REPLACE FUNCTION public.approve_applicant_movement_request(
  p_request_id uuid,
  p_note       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_me              public.users_profile%ROWTYPE;
  v_me_role_level   int;
  v_req             public.applicant_movement_requests%ROWTYPE;
  v_stages          text[];
  v_current_idx     int;
  v_next_stage      text;
  v_is_final        bool;
  v_next_approver   public.users_profile%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.users_profile
  WHERE auth_user_id = auth.uid() AND is_active = true AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: User not found' USING ERRCODE = '42501';
  END IF;

  SELECT r.role_level INTO v_me_role_level
  FROM public.roles r WHERE r.id = v_me.role_id;

  SELECT * INTO v_req FROM public.applicant_movement_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_NOT_FOUND: Request % not found', p_request_id
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_req.status = 'approved' AND v_req.execution_error IS NOT NULL THEN
    IF NOT (
      i_have_full_access()
      OR v_me.id = COALESCE(v_req.sa_approved_by, v_req.ha_approved_by, v_req.encoder_approved_by, v_req.requested_by)
    ) THEN
      RAISE EXCEPTION 'AMR_FORBIDDEN: Only SA/HA or the original approver can re-execute'
        USING ERRCODE = '42501';
    END IF;

    UPDATE public.applicant_movement_requests
    SET execution_error = NULL, updated_at = now()
    WHERE id = p_request_id
      AND status = 'approved'
      AND execution_error IS NOT NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % is no longer eligible for retry.', p_request_id
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      IF v_req.movement_type = 'TRANSFER' THEN
        PERFORM public.fn_amr_execute_transfer(p_request_id);
      ELSE
        PERFORM public.fn_amr_execute_swap(p_request_id);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.applicant_movement_requests
      SET execution_error = SQLERRM, updated_at = now()
      WHERE id = p_request_id;

      INSERT INTO public.applicant_movement_request_history (
        request_id, from_status, to_status, action,
        actor_id, actor_name, note
      ) VALUES (
        p_request_id, 'approved', 'approved', 'execution_failed',
        v_me.id, v_me.full_name,
        'Re-execution failed: ' || SQLERRM
      );
    END;

    PERFORM public.fn_amr_release_reservation(p_request_id, 'approved');

    RETURN jsonb_build_object(
      'request_id',   p_request_id,
      'status',       'approved',
      'next_stage',   NULL,
      'is_final',     true,
      're_executed',  true
    );
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'AMR_INVALID: Request is not in pending status (current: %)', v_req.status
      USING ERRCODE = 'check_violation';
  END IF;

  CASE v_req.approval_stage
    WHEN 'encoder' THEN
      IF v_me_role_level <> 30 THEN
        IF NOT i_have_full_access() THEN
          RAISE EXCEPTION 'AMR_FORBIDDEN: Encoder stage requires Encoder role (or SA/HA override)'
            USING ERRCODE = '42501';
        END IF;
      ELSIF NOT (
        v_req.source_account_id = ANY(public.get_my_allowed_account_ids())
        OR v_req.target_account_id = ANY(public.get_my_allowed_account_ids())
      ) THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: Movement request is outside your assigned account scope'
          USING ERRCODE = '42501';
      END IF;
    WHEN 'ha' THEN
      IF NOT i_have_full_access() THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: HA stage requires Head Admin or Super Admin'
          USING ERRCODE = '42501';
      END IF;
    WHEN 'sa' THEN
      IF NOT (v_me_role_level >= 100) THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: SA stage requires Super Admin'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      IF NOT i_have_full_access() THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: This request was submitted as direct approval — only SA/HA can confirm'
          USING ERRCODE = '42501';
      END IF;
  END CASE;

  v_stages := public.fn_amr_determine_stages(
    v_req.requested_by_role_level,
    v_req.source_group_id,
    v_req.target_group_id,
    v_req.source_account_id,
    v_req.target_account_id
  );

  v_current_idx := array_position(v_stages, v_req.approval_stage);

  IF v_current_idx IS NULL OR v_current_idx >= array_length(v_stages, 1) THEN
    v_next_stage := NULL;
    v_is_final   := true;
  ELSE
    v_next_stage := v_stages[v_current_idx + 1];
    v_is_final   := false;
  END IF;

  IF array_length(v_stages, 1) IS NULL THEN
    v_next_stage := NULL;
    v_is_final   := true;
  END IF;

  UPDATE public.applicant_movement_requests
  SET
    approval_stage           = v_next_stage,
    status                   = CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    encoder_approved_by      = CASE WHEN v_req.approval_stage = 'encoder' THEN v_me.id ELSE encoder_approved_by END,
    encoder_approved_at      = CASE WHEN v_req.approval_stage = 'encoder' THEN now() ELSE encoder_approved_at END,
    ha_approved_by           = CASE WHEN v_req.approval_stage = 'ha' OR (v_req.approval_stage IS NULL AND i_have_full_access() AND NOT (v_me_role_level >= 100)) THEN v_me.id ELSE ha_approved_by END,
    ha_approved_at           = CASE WHEN v_req.approval_stage = 'ha' OR (v_req.approval_stage IS NULL AND i_have_full_access() AND NOT (v_me_role_level >= 100)) THEN now() ELSE ha_approved_at END,
    sa_approved_by           = CASE WHEN v_req.approval_stage = 'sa' OR (v_req.approval_stage IS NULL AND v_me_role_level >= 100) THEN v_me.id ELSE sa_approved_by END,
    sa_approved_at           = CASE WHEN v_req.approval_stage = 'sa' OR (v_req.approval_stage IS NULL AND v_me_role_level >= 100) THEN now() ELSE sa_approved_at END,
    updated_at               = now()
  WHERE id = p_request_id
    AND status = 'pending'
    AND approval_stage IS NOT DISTINCT FROM v_req.approval_stage;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % was already updated.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.applicant_movement_request_history (
    request_id, from_status, to_status, from_stage, to_stage,
    action, actor_id, actor_name, actor_role, actor_role_level, note
  ) VALUES (
    p_request_id,
    'pending',
    CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    v_req.approval_stage,
    v_next_stage,
    CASE WHEN v_is_final THEN 'approved_final' ELSE 'approved_stage' END,
    v_me.id,
    v_me.full_name,
    (SELECT role_name FROM public.roles WHERE id = v_me.role_id),
    v_me_role_level,
    COALESCE(p_note, 'Stage approved by ' || v_me.full_name)
  );

  IF v_is_final THEN
    BEGIN
      IF v_req.movement_type = 'TRANSFER' THEN
        PERFORM public.fn_amr_execute_transfer(p_request_id);
      ELSE
        PERFORM public.fn_amr_execute_swap(p_request_id);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE public.applicant_movement_requests
      SET execution_error = SQLERRM, updated_at = now()
      WHERE id = p_request_id;

      INSERT INTO public.applicant_movement_request_history (
        request_id, from_status, to_status, action,
        actor_id, actor_name, note
      ) VALUES (
        p_request_id, 'approved', 'approved', 'execution_failed',
        v_me.id, v_me.full_name,
        'Execution failed: ' || SQLERRM
      );
    END;

    PERFORM public.fn_amr_release_reservation(p_request_id, 'approved');

    PERFORM public.notify_user(
      (SELECT auth_user_id FROM public.users_profile WHERE id = v_req.requested_by),
      v_req.requested_by_role,
      'Applicant Movement Request Approved — ' || v_req.request_number,
      'Your ' || v_req.movement_type || ' request for vacancy ' || v_req.target_vacancy_vcode || ' has been approved and executed.',
      'approved',
      'applicant_movement',
      'applicant_movement',
      p_request_id::text,
      '/requests/applicant-movement/' || p_request_id::text,
      NULL
    );

  ELSE
    DECLARE
      v_next_role text := CASE v_next_stage
        WHEN 'encoder' THEN 'Encoder'
        WHEN 'ha'      THEN 'Head Admin'
        WHEN 'sa'      THEN 'Super Admin'
      END;
    BEGIN
      FOR v_next_approver IN
        SELECT up.* FROM public.users_profile up
        JOIN public.roles r ON r.id = up.role_id
        WHERE r.role_name = v_next_role
          AND up.is_active = true
          AND up.auth_user_id IS NOT NULL
          AND (v_next_role NOT IN ('Encoder') OR (
            up.group_id = v_req.source_group_id
            OR up.group_id = v_req.target_group_id
          ))
      LOOP
        PERFORM public.notify_user(
          v_next_approver.auth_user_id,
          v_next_role,
          'Action Required: Applicant Movement Request — ' || v_req.request_number,
          'Encoder has approved stage. Your review is now required for ' || v_req.movement_type || ' request.',
          'approval_required',
          'applicant_movement',
          'applicant_movement',
          p_request_id::text,
          '/requests/applicant-movement/' || p_request_id::text,
          NULL
        );
      END LOOP;
    END;
  END IF;

  RETURN jsonb_build_object(
    'request_id',   p_request_id,
    'status',       CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    'next_stage',   v_next_stage,
    'is_final',     v_is_final
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_applicant_movement_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_applicant_movement_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_applicant_movement_request(
  p_request_id uuid,
  p_reason     text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_me            public.users_profile%ROWTYPE;
  v_me_role_level int;
  v_req           public.applicant_movement_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.users_profile
  WHERE auth_user_id = auth.uid() AND is_active = true AND archived_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: User not found' USING ERRCODE = '42501';
  END IF;

  SELECT r.role_level INTO v_me_role_level
  FROM public.roles r WHERE r.id = v_me.role_id;

  SELECT * INTO v_req FROM public.applicant_movement_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_NOT_FOUND: Request % not found', p_request_id
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'AMR_INVALID: Only pending requests can be rejected (current: %)', v_req.status
      USING ERRCODE = 'check_violation';
  END IF;

  IF NOT (
    i_have_full_access()
    OR (
      v_req.approval_stage = 'encoder'
      AND v_me_role_level = 30
      AND (
        v_req.source_account_id = ANY(public.get_my_allowed_account_ids())
        OR v_req.target_account_id = ANY(public.get_my_allowed_account_ids())
      )
    )
    OR (v_req.approval_stage = 'ha' AND i_have_full_access())
    OR (v_req.approval_stage = 'sa' AND v_me_role_level >= 100)
    OR (v_req.approval_stage IS NULL AND i_have_full_access())
  ) THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: You do not have permission to reject this request at stage %', v_req.approval_stage
      USING ERRCODE = '42501';
  END IF;

  IF nullif(trim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'AMR_INVALID: Rejection reason is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.applicant_movement_requests
  SET status           = 'rejected',
      rejected_by      = v_me.id,
      rejected_at      = now(),
      rejection_reason = p_reason,
      updated_at       = now()
  WHERE id = p_request_id
    AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % was already processed.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  PERFORM public.fn_amr_release_reservation(p_request_id, 'rejected');

  INSERT INTO public.applicant_movement_request_history (
    request_id, from_status, to_status, from_stage, to_stage,
    action, actor_id, actor_name, actor_role, actor_role_level, note
  ) VALUES (
    p_request_id, 'pending', 'rejected', v_req.approval_stage, NULL,
    'rejected', v_me.id, v_me.full_name,
    (SELECT role_name FROM public.roles WHERE id = v_me.role_id),
    v_me_role_level,
    'Rejected: ' || p_reason
  );

  PERFORM public.notify_user(
    (SELECT auth_user_id FROM public.users_profile WHERE id = v_req.requested_by),
    v_req.requested_by_role,
    'Applicant Movement Request Rejected — ' || v_req.request_number,
    'Your ' || v_req.movement_type || ' request for vacancy ' || v_req.target_vacancy_vcode || ' was rejected. Reason: ' || p_reason,
    'rejected',
    'applicant_movement',
    'applicant_movement',
    p_request_id::text,
    '/requests/applicant-movement/' || p_request_id::text,
    NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_applicant_movement_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_applicant_movement_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_vacancy_closure_request(
  p_request_id   uuid,
  p_status       text,
  p_reviewed_by  text,
  p_remarks      text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_req            RECORD;
  v_vac_account_id uuid;
  v_reviewer_name  text;
  v_has_perm       boolean := false;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF p_status NOT IN ('Approved', 'Rejected') THEN
    RAISE EXCEPTION 'VALIDATION: Status must be either Approved or Rejected.' USING ERRCODE = '22023';
  END IF;

  v_has_perm := (
    public.is_super_admin()
    OR public.fn_current_user_can('vacancy', 'vacancy', 'approve_closure')
    OR public.fn_current_user_can('approvals', 'vacancy', 'approve_closure')
  );

  IF NOT v_has_perm THEN
    RAISE EXCEPTION 'FORBIDDEN: Insufficient permission to review vacancy closure requests.' USING ERRCODE = '42501';
  END IF;

  SELECT id, vacancy_vcode, status
  INTO v_req
  FROM public.vacancy_closure_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Vacancy closure request % not found.', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status != 'Pending' THEN
    RAISE EXCEPTION 'VALIDATION: Closure request % is already %.', p_request_id, v_req.status USING ERRCODE = '22023';
  END IF;

  SELECT vac.account_id
  INTO v_vac_account_id
  FROM public.vacancies vac
  WHERE vac.vcode = v_req.vacancy_vcode
    AND vac.deleted_at IS NULL
  LIMIT 1;

  IF v_vac_account_id IS NOT NULL
     AND NOT (
       public.i_have_full_access()
       OR v_vac_account_id = ANY(public.get_my_allowed_account_ids())
     ) THEN
    RAISE EXCEPTION 'FORBIDDEN: Vacancy closure request % is outside your account scope.', p_request_id
      USING ERRCODE = '42501';
  END IF;

  v_reviewer_name := COALESCE(
    NULLIF(trim(public.get_my_full_name()), ''),
    NULLIF(trim(p_reviewed_by), ''),
    'Reviewer'
  );

  UPDATE public.vacancy_closure_requests
  SET status = p_status,
      reviewed_by = v_reviewer_name,
      reviewed_at = NOW(),
      reviewer_remarks = p_remarks
  WHERE id = p_request_id
    AND status = 'Pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Closure request % was already reviewed.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'vacancy_vcode', v_req.vacancy_vcode,
    'status', p_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_vacancy_closure_request(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_vacancy_closure_request(uuid, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public._assign_and_deploy_emploc_core(
  p_hr_emploc_id uuid,
  p_employee_no text,
  p_confirm_reuse boolean DEFAULT false,
  p_reuse_reason text DEFAULT NULL::text,
  p_actor_profile_id uuid DEFAULT NULL::uuid,
  p_source_fn text DEFAULT 'assign_and_deploy_core'::text
)
 RETURNS plantilla
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor_profile_id uuid := COALESCE(p_actor_profile_id, public.get_my_profile_id());
  v_actor_name       text := public.get_my_full_name();
  v_clean_id         text := btrim(COALESCE(p_employee_no, ''));
  v_emp              public.hr_emploc;
  v_app              public.applicants;
  v_pl               public.plantilla;
  v_existing_pl      public.plantilla;
  v_slot_id          uuid := NULL;
  v_slot_auth        jsonb;
  v_pool_slot_id     uuid := NULL;
  v_is_pool          boolean := false;
  v_pool_type_id     uuid;
  v_home_account_id  uuid;
  v_home_acct        public.accounts;
  v_formatted_name   text;
  v_norm_name        text;
  v_reg              public.employee_number_registry;
  v_match            jsonb;
  v_is_rehire        boolean := false;
  v_dup_reg          public.employee_number_registry;
  v_dup_match        jsonb;
  r_cand             RECORD;
  r_link             RECORD;
  v_contact_number   text;
BEGIN
  IF v_clean_id = '' OR upper(v_clean_id) = '(PENDING)' OR v_clean_id !~ '^[A-Za-z0-9._-]+$' THEN
    RAISE EXCEPTION 'INVALID_EMPLOYEE_ID: Employee number "%" is invalid.', v_clean_id
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_emp
  FROM public.hr_emploc
  WHERE id = p_hr_emploc_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HR_RECORD_NOT_FOUND: HR record % does not exist.', p_hr_emploc_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_emp.status = 'Moved to Plantilla' THEN
    SELECT * INTO v_existing_pl FROM public.plantilla WHERE hr_emploc_id = p_hr_emploc_id LIMIT 1;
    IF v_existing_pl.id IS NOT NULL THEN
      RETURN v_existing_pl;
    END IF;
  END IF;

  -- RBAC Check: requires minimum role_level >= 25 (blocks Viewer=10, Back Office=15, Recruitment=20)
  IF NOT (
    public.i_have_full_access()
    OR public.get_my_role_level() IN (90, 25)
    OR (
      public.get_my_role_level() = 30
      AND v_emp.status = 'Pending Emploc'
    )
    OR (
      v_emp.status IN ('Pending', 'Pending Emploc')
      AND public.get_my_role_level() >= 25
      AND (
        public.i_have_full_access()
        OR v_emp.account = ANY(public.get_my_allowed_accounts())
        OR v_emp.account_id = ANY(public.get_my_allowed_account_ids())
      )
    )
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: You do not have permission to assign employee numbers and deploy.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts()))
     AND NOT (v_emp.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'OUT_OF_SCOPE: Account % is outside your scope.', v_emp.account
      USING ERRCODE = '42501';
  END IF;

  IF v_emp.applicant_id IS NOT NULL THEN
    SELECT * INTO v_app FROM public.applicants WHERE id = v_emp.applicant_id;
  END IF;

  v_contact_number := COALESCE(
    NULLIF(trim(v_emp.contact_number_snapshot), ''),
    NULLIF(trim(v_app.contact_number), '')
  );

  IF v_app.id IS NOT NULL AND (v_app.last_name IS NOT NULL OR v_app.first_name IS NOT NULL) THEN
    v_formatted_name := public.fn_format_employee_name_full(
      v_app.last_name,
      v_app.first_name,
      v_app.middle_name
    );
  ELSE
    v_formatted_name := COALESCE(NULLIF(trim(v_emp.employee_name_snapshot), ''), NULLIF(trim(v_emp.applicant_name), ''));
  END IF;

  v_is_pool := (COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Pool');
  IF v_is_pool THEN
    SELECT wpr.pool_type_id, wpr.requesting_account_id
      INTO v_pool_type_id, v_home_account_id
    FROM public.workforce_pool_requests wpr
    WHERE wpr.id = v_emp.pool_request_id;
  ELSE
    IF v_emp.slot_id IS NOT NULL THEN
      SELECT id INTO v_slot_id
      FROM public.plantilla_slots
      WHERE id = v_emp.slot_id
        AND closed_at IS NULL
        AND slot_status IN ('hr_processing', 'open', 'pipeline')
      FOR UPDATE;

      IF v_slot_id IS NULL THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE: Target slot % is already occupied, closed, or unavailable.', v_emp.slot_id
          USING ERRCODE = '22023';
      END IF;
    ELSIF v_emp.vcode IS NOT NULL THEN
      SELECT id INTO v_slot_id
      FROM public.plantilla_slots
      WHERE legacy_vcode = v_emp.vcode
        AND closed_at IS NULL
        AND slot_status IN ('hr_processing', 'open', 'pipeline')
      ORDER BY slot_ordinal ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED;
    END IF;
  END IF;

  IF v_is_pool THEN
    SELECT * INTO v_home_acct FROM accounts WHERE id = COALESCE(v_home_account_id, v_emp.account_id);

    INSERT INTO plantilla (
      account,              account_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,             last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,          pagibig_no,
      date_hired,           vacancy_id,              vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      is_pool_employee,     pool_type_id,
      requesting_account,   requesting_account_id,   requesting_store_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,              updated_by,
      created_at,           updated_at
    )
    VALUES (
      COALESCE(v_home_acct.account_name, v_emp.account), COALESCE(v_home_acct.id, v_emp.account_id),
      NULL, NULL,
      v_emp.position,           v_emp.position_id_snapshot,
      v_clean_id,               v_clean_id,
      v_formatted_name,         v_formatted_name,
      v_app.first_name,         v_app.middle_name,       v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot,       v_emp.philhealth_snapshot,    v_emp.pagibig_snapshot,
      v_emp.hired_date,         v_emp.vacancy_id,             v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name,          v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot,  v_emp.area_name_snapshot,
      v_emp.id,
      true,                     v_pool_type_id,
      v_emp.account,            v_emp.account_id,             v_emp.store_id,
      'Pool',
      'Active',                 CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

  ELSIF v_emp.coverage_slot_id IS NOT NULL OR COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Coverage' THEN
    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,         pagibig_no,
      date_hired,           vacancy_id,            vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      coverage_slot_id,     coverage_group_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,            updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
      v_emp.store_id, v_emp.store_name,
      v_emp.position, v_emp.position_id_snapshot,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.coverage_slot_id, v_emp.coverage_group_id,
      'Coverage',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_emp.coverage_slot_id IS NOT NULL THEN
      PERFORM public.fn_occupy_coverage_slot(
        p_coverage_slot_id => v_emp.coverage_slot_id,
        p_plantilla_id     => v_pl.id,
        p_performed_by     => v_actor_profile_id,
        p_source_fn        => p_source_fn
      );
    END IF;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);

  ELSIF COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Roving' THEN
    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,         pagibig_no,
      date_hired,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      roving_assignment_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,            updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
      v_emp.position, v_emp.position_id_snapshot,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.roving_assignment_id,
      'Roving',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    INSERT INTO public.plantilla_store_links (
      plantilla_id, roving_assignment_id, hr_emploc_store_link_id,
      vacancy_id, vcode, store_name, account,
      status, linked_at, linked_by, created_by, updated_by
    )
    SELECT
      v_pl.id, sl.roving_assignment_id, sl.id,
      sl.vacancy_id, sl.vcode, sl.store_name, sl.account,
      'Active', NOW(), v_actor_profile_id, v_actor_profile_id, v_actor_profile_id
    FROM public.hr_emploc_store_links sl
    WHERE sl.hr_emploc_id = v_emp.id
      AND sl.status = 'Confirmed'
      AND sl.deleted_at IS NULL
      AND sl.vcode IS NOT NULL
    ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL) DO NOTHING;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);

  ELSE
    INSERT INTO plantilla (
      account,              account_id,            chain_id,             store_id,
      store_name,           position,              position_id,
      province_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,           last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,          pagibig_no,
      date_hired,           vacancy_id,              vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,             updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.store_id,
      v_emp.store_name, v_emp.position, v_emp.position_id_snapshot,
      v_emp.province_id,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      'Stationary',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_slot_id IS NOT NULL THEN
      v_slot_auth := public.fn_set_slot_status(
        p_slot_id               => v_slot_id,
        p_new_status            => 'occupied',
        p_reason_code           => NULL,
        p_performed_by          => v_actor_profile_id,
        p_remarks               => 'Occupied by employee ' || v_clean_id,
        p_occupant_plantilla_id => v_pl.id
      );

      IF COALESCE(v_slot_auth->>'status', '') = 'blocked' THEN
        RAISE EXCEPTION 'SLOT_TRANSITION_BLOCKED: %',
          COALESCE(v_slot_auth->>'blocked_reason', v_slot_auth->>'reason', 'Slot transition blocked')
          USING ERRCODE = '22023';
      END IF;
    END IF;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);
  END IF;

  UPDATE public.hr_emploc
  SET
    status                = 'Moved to Plantilla',
    emploc_no             = v_clean_id,
    moved_to_plantilla_at = NOW(),
    moved_to_plantilla_by = v_actor_profile_id,
    updated_at            = NOW()
  WHERE id = p_hr_emploc_id;

  RETURN v_pl;
END;
$function$;

REVOKE ALL ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) TO authenticated;

-- ============================================================================
-- 8. get_web_vacancy_summary — Enforce acting-session resolution & i_have_full_access()
-- Base: 20262701000069_global_vacancy_badge_and_orphan_cleanup.sql (L9-279)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_web_vacancy_summary(
  p_status text DEFAULT NULL::text,
  p_account_id uuid DEFAULT NULL::uuid,
  p_group_id uuid DEFAULT NULL::uuid,
  p_position text DEFAULT NULL::text,
  p_urgency text DEFAULT NULL::text,
  p_search text DEFAULT NULL::text,
  p_vacant_from date DEFAULT NULL::date,
  p_vacant_to date DEFAULT NULL::date
)
RETURNS TABLE(
  total_open bigint,
  with_applicant bigint,
  rejected bigint,
  backout bigint,
  failed_backout bigint,
  aging_0_7 bigint,
  aging_8_14 bigint,
  aging_15_30 bigint,
  aging_31_plus bigint,
  aging_unknown bigint,
  critical_urgency bigint,
  high_urgency bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_uid     uuid := auth.uid();
  v_profile_id   uuid;
  v_role_name    text;
  v_role_level   integer;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated: web vacancy summary requires a valid session'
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

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  -- Respect active Switch Role / acting session role & level
  v_role_name  := COALESCE(NULLIF(btrim(public.get_my_role()), ''), v_role_name);
  v_role_level := COALESCE(public.get_my_role_level(), v_role_level);

  IF coalesce(v_role_level, 0) <= 0 THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF coalesce(v_role_name, '') = 'HR Personnel' THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH scoped_all AS (
    SELECT
      vl.id AS vacancy_id,
      vl.vcode,
      vl.account_id,
      vl.account AS account_name,
      vl.group_id,
      vl.group_name,
      vl.store_name,
      vl.position AS position_title,
      vl.status AS vacancy_status,
      vl.derived_status AS pipeline_status,
      coalesce(vl.is_archived, false) AS is_archived,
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
      vl.urgency_level AS urgency,
      vl.active_applicant_count,
      vl.hc_filled,
      vl.hc_total,
      vl.hr_processing_count
    FROM public.vw_vacancy_list vl
    JOIN public.vacancies v_raw ON v_raw.id = vl.id
    WHERE
      (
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
  ),
  scoped AS (
    SELECT *
    FROM scoped_all
    WHERE is_archived = false
      AND vacancy_status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
  ),
  filtered AS (
    SELECT s.*
    FROM scoped s
    WHERE
      (
        p_status IS NULL
        OR CASE
             WHEN lower(btrim(p_status)) = 'open' THEN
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
      AND (p_vacant_from IS NULL OR s.vacant_date >= p_vacant_from)
      AND (p_vacant_to IS NULL OR s.vacant_date <= p_vacant_to)
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR s.vcode ILIKE '%' || btrim(p_search) || '%'
        OR s.account_name ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(s.group_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(s.store_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR s.position_title ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  terminal_applicants AS (
    SELECT
      count(a.id) FILTER (
        WHERE replace(lower(btrim(coalesce(a.status, ''))), ' ', '_') IN ('rejected', 'rejected_by_ops', 'rejected_by_hr')
      ) AS rejected_count,
      count(a.id) FILTER (
        WHERE replace(lower(btrim(coalesce(a.status, ''))), ' ', '_') IN ('backout', 'failed', 'did_not_report', 'withdrew')
      ) AS backout_count
    FROM public.applicants a
    JOIN scoped_all sa ON sa.vcode = a.vacancy_vcode
    WHERE
      coalesce(a.is_archived, false) = false
      AND (p_account_id IS NULL OR sa.account_id = p_account_id)
      AND (p_group_id IS NULL OR sa.group_id = p_group_id)
      AND (p_position IS NULL OR lower(sa.position_title) = lower(btrim(p_position)))
      AND (p_urgency IS NULL OR lower(coalesce(sa.urgency, '')) = lower(btrim(p_urgency)))
      AND (p_vacant_from IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) >= p_vacant_from)
      AND (p_vacant_to IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) <= p_vacant_to)
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR sa.vcode ILIKE '%' || btrim(p_search) || '%'
        OR sa.account_name ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(sa.group_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(sa.store_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR sa.position_title ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.full_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.first_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.last_name, '') ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  agg AS (
    SELECT
      coalesce(sum(GREATEST(0, f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count)) FILTER (
        WHERE (f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count) > 0
          AND lower(f.pipeline_status) <> 'hired'
          AND f.vacancy_status <> 'Filled'
          AND f.has_pending_closure = false
          AND lower(coalesce(f.closure_request_status, '')) <> 'pending'
          AND lower(coalesce(f.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      ), 0)::bigint AS total_open,
      coalesce(sum(f.active_applicant_count) FILTER (
        WHERE (
          f.active_applicant_count > 0
          OR f.pipeline_status = 'Pipeline'
        )
          AND f.has_pending_closure = false
          AND lower(coalesce(f.closure_request_status, '')) <> 'pending'
          AND lower(coalesce(f.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      ), 0)::bigint AS with_applicant,
      count(*) FILTER (WHERE f.aging_bucket = '0_7')::bigint AS aging_0_7,
      count(*) FILTER (WHERE f.aging_bucket = '8_14')::bigint AS aging_8_14,
      count(*) FILTER (WHERE f.aging_bucket = '15_30')::bigint AS aging_15_30,
      count(*) FILTER (WHERE f.aging_bucket = '31_plus')::bigint AS aging_31_plus,
      count(*) FILTER (WHERE f.aging_bucket = 'unknown')::bigint AS aging_unknown,
      count(*) FILTER (WHERE lower(coalesce(f.urgency, '')) = 'critical')::bigint AS critical_urgency,
      count(*) FILTER (WHERE lower(coalesce(f.urgency, '')) = 'high')::bigint AS high_urgency
    FROM filtered f
  )
  SELECT
    agg.total_open,
    agg.with_applicant,
    coalesce(ta.rejected_count, 0)::bigint AS rejected,
    coalesce(ta.backout_count, 0)::bigint AS backout,
    coalesce(ta.rejected_count, 0)::bigint + coalesce(ta.backout_count, 0)::bigint AS failed_backout,
    agg.aging_0_7,
    agg.aging_8_14,
    agg.aging_15_30,
    agg.aging_31_plus,
    agg.aging_unknown,
    agg.critical_urgency,
    agg.high_urgency
  FROM agg
  CROSS JOIN terminal_applicants ta;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, date, date) TO authenticated, service_role, postgres;

-- ============================================================================
-- 9. User Management RPCs — Require active, unarchived caller profile
--    & remove hardcoded email backdoor in start_acting_session
-- Base: 20262701000055_security_audit_wave2_concurrency_and_leases.sql
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_user_active(p_profile_id uuid, p_is_active boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id    UUID;
  v_caller_level INT;
  v_target_name  TEXT;
  v_target_role  TEXT;
  v_old_state    BOOLEAN;
  v_sync_acc     RECORD;
BEGIN
  v_caller_id := auth.uid();

  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level
    INTO v_caller_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_caller_id
     AND up.is_active = TRUE
     AND up.archived_at IS NULL;

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Fetch target (locked FOR UPDATE) ──────────────────────────────────────
  SELECT up.full_name, r.role_name, up.is_active
    INTO v_target_name, v_target_role, v_old_state
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = p_profile_id
   FOR UPDATE OF up;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user profile not found: %', p_profile_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard: self-action blocked ─────────────────────────────────────────────
  IF EXISTS (
    SELECT 1 FROM public.users_profile
     WHERE id = p_profile_id AND auth_user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'cannot change your own active status'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: Head Admin cannot deactivate a Super Admin ─────────────────────
  IF NOT p_is_active
     AND v_target_role IN ('Super Admin', 'superAdmin', 'super_admin')
     AND COALESCE(v_caller_level, 0) < 100 THEN
    RAISE EXCEPTION 'only Super Admin can deactivate another Super Admin'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: cannot deactivate the last active Super Admin (serialized) ─────
  IF NOT p_is_active AND v_target_role IN ('Super Admin', 'superAdmin', 'super_admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

    IF (
      SELECT COUNT(*) FROM public.users_profile up2
      JOIN public.roles r2 ON r2.id = up2.role_id
      WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
        AND up2.is_active = TRUE
        AND up2.archived_at IS NULL
        AND up2.id <> p_profile_id
    ) = 0 THEN
      RAISE EXCEPTION 'cannot deactivate the last active Super Admin'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── Apply ─────────────────────────────────────────────────────────────────
  UPDATE public.users_profile
     SET is_active   = p_is_active,
         archived_at = CASE WHEN p_is_active THEN NULL ELSE archived_at END,
         archived_by = CASE WHEN p_is_active THEN NULL ELSE archived_by END,
         updated_at  = NOW()
   WHERE id = p_profile_id;

  -- ── Audit — fixed: explicit ::audit_action cast ───────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_id,
    'User Management',
    (CASE WHEN p_is_active THEN 'ACTIVATE_USER' ELSE 'DEACTIVATE_USER' END)::audit_action,
    p_profile_id,
    jsonb_build_object('is_active', v_old_state, 'full_name', v_target_name),
    jsonb_build_object('is_active', p_is_active, 'full_name', v_target_name)
  );

  -- ── Re-evaluate HRCO auto tags if target was/is HRCO ─────────────────────
  IF v_target_role = 'HRCO' THEN
    FOR v_sync_acc IN
      SELECT DISTINCT a.id AS account_id
        FROM public.user_scopes us
        JOIN public.accounts a ON (a.id = us.account_id OR (us.account_id IS NULL AND a.group_id = us.group_id))
       WHERE us.user_id = p_profile_id
    LOOP
      PERFORM public.fn_reevaluate_hrco_auto_tags(v_sync_acc.account_id);
    END LOOP;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_active(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_archive_user_account(
  p_profile_id UUID
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id    UUID;
  v_caller_level INT;
  v_target_name  TEXT;
  v_target_role  TEXT;
  v_target_active BOOLEAN;
BEGIN
  v_caller_id := auth.uid();

  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level
    INTO v_caller_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_caller_id
     AND up.is_active = TRUE
     AND up.archived_at IS NULL;

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Fetch target (locked FOR UPDATE) ──────────────────────────────────────
  SELECT up.full_name, r.role_name, up.is_active
    INTO v_target_name, v_target_role, v_target_active
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = p_profile_id
   FOR UPDATE OF up;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user profile not found: %', p_profile_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard: self-archive blocked ───────────────────────────────────────────
  IF EXISTS (
    SELECT 1 FROM public.users_profile
     WHERE id = p_profile_id AND auth_user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'cannot archive your own account'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: Head Admin cannot archive a Super Admin ────────────────────────
  IF v_target_role IN ('Super Admin', 'superAdmin', 'super_admin')
     AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'only Super Admin can archive another Super Admin account'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: cannot archive the last active Super Admin (serialized) ────────
  IF v_target_role IN ('Super Admin', 'superAdmin', 'super_admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

    IF (
      SELECT COUNT(*) FROM public.users_profile up2
      JOIN public.roles r2 ON r2.id = up2.role_id
      WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
        AND up2.is_active = TRUE
        AND up2.archived_at IS NULL
        AND up2.id <> p_profile_id
    ) = 0 THEN
      RAISE EXCEPTION 'cannot archive the last active Super Admin'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── Apply (soft archive only — no hard delete) ────────────────────────────
  UPDATE public.users_profile
     SET is_active   = FALSE,
         archived_at = NOW(),
         archived_by = v_caller_id,
         updated_at  = NOW()
   WHERE id = p_profile_id;

  -- ── Audit ─────────────────────────────────────────────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_id,
    'User Management',
    'ARCHIVE_USER'::audit_action,
    p_profile_id,
    jsonb_build_object('is_active', v_target_active, 'full_name', v_target_name),
    jsonb_build_object('is_active', FALSE, 'archived_at', NOW(), 'full_name', v_target_name)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_archive_user_account(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_user_account(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_user_profile_and_scopes(
  p_full_name   TEXT,
  p_email       TEXT,
  p_role_id     UUID,
  p_group_ids   UUID[],
  p_account_ids UUID[] DEFAULT '{}',
  p_profile_id  UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_level  INT;
  v_caller_role   TEXT;
  v_target_level  INT;
  v_target_role   TEXT;
  v_profile_id    UUID := p_profile_id;
  v_gid           UUID;
  v_old_data      jsonb;
  v_old_role_name TEXT;
  v_has_accounts  BOOLEAN;
  v_sync_acc      RECORD;
BEGIN
  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level, r.role_name
    INTO v_caller_level, v_caller_role
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = auth.uid()
     AND up.is_active = TRUE
     AND up.archived_at IS NULL;

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard (a): Head Admin cannot create new users ─────────────────────────
  IF p_profile_id IS NULL AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'only Super Admin can create new user accounts'
      USING ERRCODE = '42501';
  END IF;

  -- ── Risk Control Gate (Phase 1) ────────────────────────────────────────────
  PERFORM public.fn_assert_risk_control_enabled('risk_role_editing');

  -- ── Resolve target role ───────────────────────────────────────────────────
  SELECT role_name, role_level
    INTO v_target_role, v_target_level
    FROM public.roles
   WHERE id = p_role_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'role not found: %', p_role_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard (b): cannot assign a role at or above own level ─────────────────
  IF COALESCE(v_target_level, 0) >= COALESCE(v_caller_level, 0)
     AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'cannot assign a role at or above your own level (your level: %, role level: %)',
      v_caller_level, v_target_level
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard (c): every account in p_account_ids must belong to selected groups ──
  IF EXISTS (
    SELECT 1 FROM public.accounts a
    WHERE a.id = ANY(p_account_ids)
      AND NOT (a.group_id = ANY(p_group_ids))
  ) THEN
    RAISE EXCEPTION 'one or more accounts do not belong to selected groups'
      USING ERRCODE = '22023';
  END IF;

  -- ── Update or insert users_profile ────────────────────────────────────────
  IF v_profile_id IS NOT NULL THEN
    SELECT to_jsonb(up.*), r.role_name
      INTO v_old_data, v_old_role_name
      FROM public.users_profile up
      LEFT JOIN public.roles r ON r.id = up.role_id
     WHERE up.id = v_profile_id
     FOR UPDATE OF up;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'user profile not found: %', v_profile_id
        USING ERRCODE = 'P0002';
    END IF;

    -- Guard: cannot demote the last active Super Admin (serialized)
    IF v_old_role_name IN ('Super Admin', 'superAdmin', 'super_admin')
       AND v_target_role NOT IN ('Super Admin', 'superAdmin', 'super_admin') THEN
      PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

      IF (
        SELECT COUNT(*) FROM public.users_profile up2
        JOIN public.roles r2 ON r2.id = up2.role_id
        WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
          AND up2.is_active = TRUE
          AND up2.archived_at IS NULL
          AND up2.id <> v_profile_id
      ) = 0 THEN
        RAISE EXCEPTION 'cannot demote the last active Super Admin'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- When updating user role/scopes, restore active status and clear archived flags
    UPDATE public.users_profile
       SET full_name   = p_full_name,
           email       = p_email,
           role_id     = p_role_id,
           is_active   = TRUE,
           archived_at = NULL,
           archived_by = NULL,
           updated_at  = NOW()
     WHERE id = v_profile_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'user profile not found: %', v_profile_id
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    -- Only reachable by Super Admin (guard (a) above)
    INSERT INTO public.users_profile (full_name, email, role_id, is_active)
    VALUES (p_full_name, p_email, p_role_id, TRUE)
    RETURNING id INTO v_profile_id;
  END IF;

  -- ── Replace permanent scopes only (preserve active temp_override_id scopes) ─
  DELETE FROM public.user_scopes
   WHERE user_id = v_profile_id
     AND temp_override_id IS NULL;

  FOREACH v_gid IN ARRAY p_group_ids LOOP
    -- Check if this group has specific account restrictions in p_account_ids
    SELECT EXISTS (
      SELECT 1 FROM public.accounts WHERE id = ANY(p_account_ids) AND group_id = v_gid
    ) INTO v_has_accounts;

    IF v_has_accounts THEN
      -- Specific account scopes (promote any overlapping temp override scope to permanent)
      INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
      SELECT v_profile_id, v_gid, a.id, NULL
      FROM public.accounts a
      WHERE a.id = ANY(p_account_ids) AND a.group_id = v_gid
      ON CONFLICT (user_id, group_id, account_id)
      DO UPDATE SET temp_override_id = NULL;
    ELSE
      -- Only create group-level row if NO specific accounts were provided across the entire payload.
      -- If specific accounts WERE provided, do NOT create an un-pruned group-wide wildcard row!
      IF COALESCE(array_length(p_account_ids, 1), 0) = 0 THEN
        UPDATE public.user_scopes
           SET temp_override_id = NULL
         WHERE user_id    = v_profile_id
           AND group_id   = v_gid
           AND account_id IS NULL;

        IF NOT FOUND THEN
          INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
          VALUES (v_profile_id, v_gid, NULL, NULL);
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- ── Audit — explicit ::audit_action cast ──────────────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    auth.uid(),
    'User Management',
    (CASE WHEN p_profile_id IS NULL THEN 'CREATE_USER' ELSE 'UPDATE_USER_ROLE' END)::audit_action,
    v_profile_id,
    v_old_data,
    jsonb_build_object(
      'full_name', p_full_name,
      'email',     p_email,
      'role_id',   p_role_id,
      'role_name', v_target_role,
      'group_ids', p_group_ids,
      'account_ids', p_account_ids
    )
  );

  -- ── Re-evaluate HRCO auto tags for affected accounts ───────────────────────
  FOR v_sync_acc IN
    SELECT DISTINCT a.id AS account_id
      FROM public.accounts a
     WHERE (a.id = ANY(p_account_ids))
        OR (a.group_id = ANY(p_group_ids))
  LOOP
    PERFORM public.fn_reevaluate_hrco_auto_tags(v_sync_acc.account_id);
  END LOOP;

  RETURN v_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_profile_and_scopes(text, text, uuid, uuid[], uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_user_profile_and_scopes(text, text, uuid, uuid[], uuid[], uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.start_acting_session(
    p_acting_role text,
    p_group_ids uuid[] DEFAULT '{}'::uuid[],
    p_account_ids uuid[] DEFAULT '{}'::uuid[],
    p_reason text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_session_id uuid;
    v_is_real_sa boolean := false;
BEGIN
    -- Verify caller is physically an active, unarchived Super Admin on users_profile
    SELECT EXISTS (
        SELECT 1
        FROM public.users_profile up
        JOIN public.roles r ON r.id = up.role_id
        WHERE up.auth_user_id = auth.uid()
          AND r.role_level >= 100
          AND up.is_active = TRUE
          AND up.archived_at IS NULL
    ) INTO v_is_real_sa;

    IF NOT v_is_real_sa THEN
        RAISE EXCEPTION 'Only Super Admin can start acting sessions'
          USING ERRCODE = '42501';
    END IF;

    -- Serialize concurrent role switches for the same Super Admin
    PERFORM pg_advisory_xact_lock(hashtext('acting_session:' || auth.uid()::text));

    -- Deactivate any existing active session for this user
    UPDATE public.acting_sessions
    SET
        is_active = false,
        ended_at = now(),
        ended_by = auth.uid(),
        updated_at = now()
    WHERE user_id = auth.uid()
      AND is_active = true;

    -- Create new acting session
    INSERT INTO public.acting_sessions (
        user_id,
        acting_role,
        acting_group_ids,
        acting_account_ids,
        reason,
        created_by
    )
    VALUES (
        auth.uid(),
        p_acting_role,
        coalesce(p_group_ids, '{}'),
        coalesce(p_account_ids, '{}'),
        p_reason,
        auth.uid()
    )
    RETURNING id INTO v_session_id;

    PERFORM public.log_audit_event(
        'Switch Role',
        'START_ACTING_SESSION',
        v_session_id,
        null,
        jsonb_build_object(
            'acting_role', p_acting_role,
            'group_count', coalesce(array_length(p_group_ids, 1), 0),
            'account_count', coalesce(array_length(p_account_ids, 1), 0),
            'reason', p_reason
        )
    );

    RETURN v_session_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.start_acting_session(text, uuid[], uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_acting_session(text, uuid[], uuid[], text) TO authenticated;

-- ============================================================================
-- 10. trg_enforce_user_hierarchy — Reject NULL / invalid role_id & role text desync
-- Base: 20262701000054_security_audit_wave1_rls_rpc_view_hardening.sql (L76-159)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.trg_enforce_user_hierarchy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor_level    INT;
  v_target_level   INT;
  v_new_role_level INT;
  v_new_role_name  TEXT;
BEGIN
  -- Allow service-role operations (background jobs, migrations)
  -- auth.uid() is NULL when called via service role key
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_actor_level  := get_my_role_level();
  v_target_level := get_target_role_level(OLD.id);

  -- ── Self-update: strictly block privilege, scope, identity, & archive tampering ──
  IF OLD.auth_user_id = auth.uid() THEN
    IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own role.' USING ERRCODE = '42501';
    END IF;
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own role.' USING ERRCODE = '42501';
    END IF;
    IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own active status.' USING ERRCODE = '42501';
    END IF;
    IF NEW.account_id IS DISTINCT FROM OLD.account_id
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
       OR (to_jsonb(NEW)->>'hrco_global_visibility') IS DISTINCT FROM (to_jsonb(OLD)->>'hrco_global_visibility') THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot modify your own scope or visibility.' USING ERRCODE = '42501';
    END IF;
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot reassign your own auth_user_id.' USING ERRCODE = '42501';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email AND COALESCE(v_actor_level, 0) < 100 THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin can change a user email.' USING ERRCODE = '42501';
    END IF;
    IF NEW.archived_at IS DISTINCT FROM OLD.archived_at
       OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot modify your own archive status.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- ── Editing another user: must strictly outrank target (unless Super Admin >= 100) ──
  IF v_actor_level IS NULL OR (v_actor_level < 100 AND v_actor_level <= COALESCE(v_target_level, 0)) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Insufficient role level to modify this user. '
      'Your level: %, Target level: %', v_actor_level, v_target_level;
  END IF;

  -- ── Role change: reject NULL/invalid role_id, role text desync, or level >= actor ─
  IF NEW.role_id IS DISTINCT FROM OLD.role_id OR NEW.role IS DISTINCT FROM OLD.role THEN
    IF NEW.role_id IS NULL THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: role_id cannot be null.' USING ERRCODE = '42501';
    END IF;

    SELECT r.role_name, r.role_level
    INTO v_new_role_name, v_new_role_level
    FROM public.roles r
    WHERE r.id = NEW.role_id;

    IF v_new_role_level IS NULL THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Invalid role_id.' USING ERRCODE = '42501';
    END IF;

    IF NEW.role IS DISTINCT FROM OLD.role
       AND coalesce(lower(btrim(NEW.role)), '') <> coalesce(lower(btrim(v_new_role_name)), '') THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: role text must match role_id.' USING ERRCODE = '42501';
    END IF;

    IF v_new_role_level > v_actor_level OR (v_actor_level < 100 AND v_new_role_level >= v_actor_level) THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot assign a role at or above your own level. '
        'Your level: %, Attempted: %', v_actor_level, v_new_role_level
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- ── Email change: Super Admin only ───────────────────────────
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF v_actor_level < 100 THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin can change a user email.';
    END IF;
  END IF;

  -- ── Reactivation guard ────────────────────────────────────────
  IF NEW.is_active = true AND OLD.is_active = false THEN
    IF v_actor_level < 100 AND v_actor_level <= COALESCE(v_target_level, 0) THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot reactivate a user at or above your role level.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ============================================================================
-- 11. Lock down temporary_overrides table (if present) with RLS
-- ============================================================================
DO $$
BEGIN
  IF to_regclass('public.temporary_overrides') IS NOT NULL THEN
    ALTER TABLE public.temporary_overrides ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.temporary_overrides FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.temporary_overrides TO service_role;
  END IF;
END $$;

COMMIT;
