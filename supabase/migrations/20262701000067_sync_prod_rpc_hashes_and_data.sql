-- Idempotent remediation migration: sync PROD pg_proc bodies with Staging, drop 10 stale PROD-only functions, and backfill account THREE + VCDG2_0002

-- _import_actor_can_request_rollback()
CREATE OR REPLACE FUNCTION public._import_actor_can_request_rollback()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.is_super_admin()
      OR public.i_have_full_access()
      OR COALESCE(public.get_my_role_level(), 0) = 30;
$function$;

-- _review_coverage_request_phase3(p_coverage_request_id uuid, p_decision request_status, p_reviewer_remarks text, p_rejection_reason text)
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
  -- 1. Head Admin and Super Admin can review any request.
  -- 2. Encoder can review requests initiated by Operations roles (OM, TL, ATL, HRCO).
  -- 3. All other roles are strictly blocked.
  IF NOT public.i_have_full_access() THEN
    IF public.get_my_role() = 'Encoder' THEN
      IF v_request.requested_by_role NOT IN ('Operations Manager', 'OM', 'TL', 'ATL', 'ATL/TL', 'HRCO') THEN
        RAISE EXCEPTION 'forbidden: Encoders may only review Coverage Requests submitted by Operations roles'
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

  -- ── Payload validation (runs GAP-09 and GAP-10 checks too) ───────────────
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
    'merge_coverage_groups'::public.request_type      -- ohm#8a4f71d2: enabled
  );

  -- ── Generate simulation + conflict artifacts ──────────────────────────────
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

  -- ── Approve path ─────────────────────────────────────────────────────────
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

    -- Record executed_at when structural execution succeeded.
    v_executed_at := CASE WHEN v_structural_supported THEN now() ELSE NULL END;

    UPDATE public.coverage_requests
    SET status           = 'approved'::public.request_status,
        approved_by      = v_actor.profile_id,
        approved_by_name = v_actor.full_name,
        approved_at      = now(),
        executed_at      = v_executed_at,
        reviewer_remarks = NULLIF(TRIM(COALESCE(p_reviewer_remarks, '')), ''),
        execution_summary = v_summary,
        updated_by       = v_actor.profile_id,
        updated_at       = now()
    WHERE id = p_coverage_request_id;

  -- ── Reject path ───────────────────────────────────────────────────────────
  ELSE
    UPDATE public.coverage_requests
    SET status           = 'rejected'::public.request_status,
        rejected_by      = v_actor.profile_id,
        rejected_by_name = v_actor.full_name,
        rejected_at      = now(),
        rejection_reason = NULLIF(TRIM(COALESCE(p_rejection_reason, '')), ''),
        reviewer_remarks = NULLIF(TRIM(COALESCE(p_reviewer_remarks, '')), ''),
        execution_summary = v_summary,
        updated_by       = v_actor.profile_id,
        updated_at       = now()
    WHERE id = p_coverage_request_id;
  END IF;

  -- ── History: status-transition event (approved | rejected) ────────────────
  PERFORM public._log_coverage_request_history(
    p_coverage_request_id,
    v_request.status,
    p_decision,
    CASE WHEN p_decision = 'approved'::public.request_status THEN 'approved' ELSE 'rejected' END,
    v_summary,
    v_actor.profile_id,
    v_actor.full_name,
    v_actor.role_name,
    COALESCE(p_rejection_reason, p_reviewer_remarks)
  );

  -- ── History: executed event — only when structural execution succeeded ────
  IF p_decision = 'approved'::public.request_status AND v_structural_supported THEN
    v_executed_event_payload := jsonb_build_object(
      'action_type',       v_request.request_type,
      'executed_by',       v_actor.profile_id,
      'executed_by_name',  v_actor.full_name,
      'executed_at',       v_executed_at,
      'before_state',      'approved',
      'after_state',       'executed',
      'execution_detail',  COALESCE(v_execution_result, '{}'::jsonb)
    );

    PERFORM public._log_coverage_request_history(
      p_coverage_request_id,
      'approved'::public.request_status,
      'approved'::public.request_status,
      'executed',
      v_executed_event_payload,
      v_actor.profile_id,
      v_actor.full_name,
      v_actor.role_name,
      'Structural execution completed.'
    );
  END IF;

  -- ── Return ────────────────────────────────────────────────────────────────
  RETURN jsonb_build_object(
    'status',                        'ok',
    'coverage_request_id',           p_coverage_request_id,
    'request_status',                p_decision,
    'simulation_summary',            v_summary -> 'simulation_summary',
    'conflict_report',               v_summary -> 'conflict_report',
    'structural_execution_enabled',  v_structural_supported
                                      AND p_decision = 'approved'::public.request_status,
    'execution_result',              v_execution_result
  );
END;
$function$;

-- add_store_import_rows(p_batch_id uuid, p_rows jsonb)
CREATE OR REPLACE FUNCTION public.add_store_import_rows(p_batch_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_lvl       int  := public.get_my_role_level();
  v_uid       uuid := auth.uid();
  v_batch     public.store_import_batches%ROWTYPE;
  v_row       jsonb;
  v_idx       int := 0;
  v_vcode     text;
  v_name      text;
  v_prov      text;
  v_city      text;
  v_type_raw  text;
  v_type      text;
  v_pen_raw   text;
  v_pen       boolean;
  v_errs      jsonb;
  v_dup_in_csv jsonb;
  v_total     int := 0;
  v_valid     int := 0;
  v_invalid   int := 0;
  v_summary   jsonb := '{}'::jsonb;
  v_final_status text;
BEGIN
  IF v_lvl IS NULL OR v_lvl < 90 THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED';
  END IF;

  SELECT * INTO v_batch FROM public.store_import_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'BATCH_NOT_FOUND'; END IF;
  IF NOT (public.is_super_admin() OR v_batch.uploaded_by = v_uid) THEN
    RAISE EXCEPTION 'NOT_AUTHORIZED: uploader or super admin only';
  END IF;
  IF v_batch.status NOT IN ('draft_uploaded','validation_failed') THEN
    RAISE EXCEPTION 'INVALID_STATE: batch is %', v_batch.status;
  END IF;
  IF jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows must be jsonb array';
  END IF;

  -- Reset prior staged rows for this batch
  DELETE FROM public.store_import_rows WHERE batch_id = p_batch_id;

  -- Build duplicate VCODE set inside payload
  v_dup_in_csv := (
    SELECT COALESCE(jsonb_agg(DISTINCT lower(trim(v))), '[]'::jsonb)
    FROM (
      SELECT (elem->>'VCODE') AS v
      FROM jsonb_array_elements(p_rows) elem
      WHERE elem->>'VCODE' IS NOT NULL AND length(trim(elem->>'VCODE')) > 0
      GROUP BY lower(trim(elem->>'VCODE'))
      HAVING count(*) > 1
    ) d
  );

FOR v_row IN
  SELECT elem.value
  FROM jsonb_array_elements(p_rows) AS elem(value)
  LOOP
    v_idx := v_idx + 1;
    v_total := v_total + 1;
    v_errs := '[]'::jsonb;

    v_vcode    := NULLIF(trim(COALESCE(v_row->>'VCODE','')), '');
    v_name     := NULLIF(trim(COALESCE(v_row->>'STORE_NAME','')), '');
    v_prov     := NULLIF(trim(COALESCE(v_row->>'AREA_PROVINCE','')), '');
    v_city     := NULLIF(trim(COALESCE(v_row->>'AREA_CITY','')), '');
    v_type_raw := lower(NULLIF(trim(COALESCE(v_row->>'TYPE','')), ''));
    v_pen_raw  := lower(NULLIF(trim(COALESCE(v_row->>'WITH_PENALTY','')), ''));

    -- Required fields
    IF v_vcode IS NULL THEN v_errs := v_errs || jsonb_build_object('field','VCODE','msg','required'); END IF;
    IF v_name  IS NULL THEN v_errs := v_errs || jsonb_build_object('field','STORE_NAME','msg','required'); END IF;
    IF v_prov  IS NULL THEN v_errs := v_errs || jsonb_build_object('field','AREA_PROVINCE','msg','required'); END IF;
    IF v_city  IS NULL THEN v_errs := v_errs || jsonb_build_object('field','AREA_CITY','msg','required'); END IF;

    -- TYPE
    IF v_type_raw IS NULL THEN
      v_errs := v_errs || jsonb_build_object('field','TYPE','msg','required');
      v_type := NULL;
    ELSIF v_type_raw NOT IN ('stationary','roving') THEN
      v_errs := v_errs || jsonb_build_object('field','TYPE','msg','must be stationary or roving');
      v_type := NULL;
    ELSE
      v_type := v_type_raw;
    END IF;

    -- WITH_PENALTY
    IF v_pen_raw IS NULL THEN
      v_errs := v_errs || jsonb_build_object('field','WITH_PENALTY','msg','required');
      v_pen := NULL;
    ELSIF v_pen_raw IN ('yes','y','true','1') THEN
      v_pen := true;
    ELSIF v_pen_raw IN ('no','n','false','0') THEN
      v_pen := false;
    ELSE
      v_errs := v_errs || jsonb_build_object('field','WITH_PENALTY','msg','must be yes or no');
      v_pen := NULL;
    END IF;

    -- duplicate inside CSV
    IF v_vcode IS NOT NULL AND v_dup_in_csv ? lower(v_vcode) THEN
      v_errs := v_errs || jsonb_build_object('field','VCODE','msg','duplicate within CSV');
    END IF;

    -- duplicate vs active stores
    IF v_vcode IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.stores
                   WHERE lower(vcode) = lower(v_vcode) AND status='active') THEN
      v_errs := v_errs || jsonb_build_object('field','VCODE','msg','already exists in active stores');
    END IF;

    INSERT INTO public.store_import_rows (
      batch_id, row_number, raw_data, vcode, store_name, area_province, area_city,
      type, with_penalty, validation_status, validation_errors
    ) VALUES (
      p_batch_id, v_idx, v_row, v_vcode, v_name, v_prov, v_city,
      v_type, v_pen,
      CASE WHEN jsonb_array_length(v_errs)=0 THEN 'valid' ELSE 'invalid' END,
      v_errs
    );

    IF jsonb_array_length(v_errs) = 0 THEN
      v_valid := v_valid + 1;
    ELSE
      v_invalid := v_invalid + 1;
    END IF;
  END LOOP;

-- Aggregate error summary (counts per field)
SELECT COALESCE(jsonb_object_agg(field_name, cnt), '{}'::jsonb)
INTO v_summary
FROM (
  SELECT
    field_name,
    count(*) AS cnt
  FROM (
    SELECT
      (e.value ->> 'field') AS field_name
    FROM public.store_import_rows r
    CROSS JOIN LATERAL jsonb_array_elements(r.validation_errors) AS e(value)
    WHERE r.batch_id = p_batch_id
  ) errors
  GROUP BY field_name
) s;

  v_final_status := CASE
    WHEN v_total = 0 THEN 'validation_failed'
    WHEN v_invalid > 0 THEN 'validation_failed'
    ELSE 'pending_approval'
  END;

  UPDATE public.store_import_batches
     SET total_rows    = v_total,
         valid_rows    = v_valid,
         invalid_rows  = v_invalid,
         error_summary = v_summary,
         status        = v_final_status,
         updated_at    = now()
   WHERE id = p_batch_id;

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'total_rows', v_total,
    'valid_rows', v_valid,
    'invalid_rows', v_invalid,
    'status', v_final_status,
    'error_summary', v_summary
  );
END$function$;

-- approve_vacancy_import_rollback(p_batch_id uuid)
CREATE OR REPLACE FUNCTION public.approve_vacancy_import_rollback(p_batch_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_batch public.vacancy_import_batches%ROWTYPE;
  v_vac_count int := 0;
  v_app_count int := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'forbidden: Super Admin required to approve/execute rollback'
      USING ERRCODE = '42501';
  END IF;

  IF COALESCE(current_setting('ohm.import_emergency_rollback', true), '') <> 'on' THEN
    PERFORM public.finalize_expired_import_rollback_windows();
  END IF;

  SELECT * INTO v_batch
    FROM public.vacancy_import_batches
   WHERE id = p_batch_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status <> 'approved' THEN
    RAISE EXCEPTION 'INVALID_STATE: only approved batches can be rolled back (current=%)',
      v_batch.status USING ERRCODE = '22023';
  END IF;
  IF v_batch.rollback_status IS DISTINCT FROM 'requested' THEN
    RAISE EXCEPTION 'INVALID_STATE: rollback must be in "requested" state (current=%)',
      COALESCE(v_batch.rollback_status, 'none') USING ERRCODE = '22023';
  END IF;

  PERFORM public._assert_import_rollback_allowed(
    'vacancy',
    p_batch_id,
    v_batch.approved_at,
    COALESCE(v_batch.rollback_expires_at, public.fn_import_rollback_deadline(v_batch.approved_at, 72)),
    COALESCE(current_setting('ohm.import_emergency_rollback', true), '') = 'on'
  );

  -- Vacancy rollback is scoped to imported Open/Pipeline vacancy records owned by
  -- the batch. Audit/user/import/rollback histories are immutable and untouched.
  WITH batch_vcodes AS (
    SELECT vcode FROM public.vacancies
     WHERE source_vacancy_import_batch_id = p_batch_id
       AND vcode IS NOT NULL
       AND status IN ('Open','Pipeline','open','pipeline')
  ),
  updated_apps AS (
    UPDATE public.applicants a
       SET is_archived = true,
           updated_by = public.get_current_profile_id(),
           updated_at = now()
      FROM batch_vcodes b
     WHERE a.vacancy_vcode = b.vcode
       AND COALESCE(a.is_archived, false) = false
    RETURNING a.id
  )
  SELECT count(*) INTO v_app_count FROM updated_apps;

  WITH updated_vacs AS (
    UPDATE public.vacancies v
       SET deleted_at = now(),
           updated_at = now()
     WHERE v.source_vacancy_import_batch_id = p_batch_id
       AND v.deleted_at IS NULL
       AND v.status IN ('Open','Pipeline','open','pipeline')
    RETURNING v.id
  )
  SELECT count(*) INTO v_vac_count FROM updated_vacs;

  UPDATE public.vacancy_import_batches
     SET status = 'rolled_back',
         rollback_status = 'completed',
         rollback_approved_by = v_uid,
         rollback_approved_at = now(),
         rollback_completed_at = now(),
         rollback_vacancies_count = v_vac_count,
         rollback_applicants_count = v_app_count,
         rollback_error_detail = NULL,
         rollback_block_reason = NULL,
         updated_at = now()
   WHERE id = p_batch_id;

  INSERT INTO public.audit_logs(actor_id, module, action, record_id, new_data)
  VALUES (v_uid, 'vacancy_import_batches', 'UPDATE', p_batch_id,
    jsonb_build_object(
      'event','rollback_completed',
      'vacancies',v_vac_count,
      'applicants',v_app_count
    ));

  RETURN jsonb_build_object(
    'batch_id', p_batch_id,
    'rollback_status', 'completed',
    'status', 'rolled_back',
    'vacancies_rolled_back', v_vac_count,
    'applicants_rolled_back', v_app_count
  );
EXCEPTION WHEN others THEN
  UPDATE public.vacancy_import_batches
     SET rollback_status = 'failed',
         rollback_error_detail = SQLERRM,
         rollback_block_reason = SQLERRM,
         updated_at = now()
   WHERE id = p_batch_id;

  INSERT INTO public.audit_logs(actor_id, module, action, record_id, new_data)
  VALUES (v_uid, 'vacancy_import_batches', 'UPDATE', p_batch_id,
    jsonb_build_object('event','rollback_failed','error',SQLERRM));

  RAISE EXCEPTION 'ROLLBACK_FAILED: %', SQLERRM USING ERRCODE = '22000';
END;
$function$;

-- approve_vacancy_request(p_vacancy_id uuid)
CREATE OR REPLACE FUNCTION public.approve_vacancy_request(p_vacancy_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id uuid := public.get_my_profile_id();
  v_role       text := public.get_my_role();
  v            public.vacancies;
BEGIN
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='28000'; END IF;
  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'Only Super Admin or Head Admin can approve vacancies' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v FROM public.vacancies WHERE id = p_vacancy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vacancy not found: %', p_vacancy_id; END IF;

  IF v_role = 'Head Admin'
     AND EXISTS (SELECT 1 FROM public.user_scopes WHERE user_id = v_profile_id)
     AND NOT public.i_have_account_scope(v.account_id) THEN
    RAISE EXCEPTION 'Vacancy % is outside your assigned scope', p_vacancy_id USING ERRCODE='42501';
  END IF;

  IF v.status <> 'Pending Approval' THEN
    RAISE EXCEPTION 'Only Pending Approval vacancies can be approved (current: %)', v.status
      USING ERRCODE='check_violation';
  END IF;

  UPDATE public.vacancies
     SET status = 'Open', updated_by = v_profile_id, updated_at = now()
   WHERE id = p_vacancy_id;

  PERFORM public.log_audit_event(
    'vacancies','APPROVAL', p_vacancy_id,
    jsonb_build_object('status', v.status),
    jsonb_build_object('status','Open','semantic_action','APPROVE_VACANCY','actor_role', v_role)
  );
  RETURN jsonb_build_object('id', p_vacancy_id, 'status', 'Open');
END;
$function$;

-- assign_applicant_to_vacancy(p_vacancy_id uuid, p_applicant_id uuid)
CREATE OR REPLACE FUNCTION public.assign_applicant_to_vacancy(p_vacancy_id uuid, p_applicant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id uuid := public.get_my_profile_id();
  v_role       text := public.get_my_role();
  v_role_lvl   int  := public.get_my_role_level();
  v            public.vacancies;
  v_app        public.applicants;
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

-- can_assign_pending_hr_emploc()
CREATE OR REPLACE FUNCTION public.can_assign_pending_hr_emploc()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.is_super_admin() OR public.i_have_full_access() THEN
    RETURN true;
  END IF;
  IF public.i_am_hr_dept() OR public.get_my_role() IN ('Encoder', 'Head Admin') THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$function$;

-- can_tag_or_review_hr_emploc()
CREATE OR REPLACE FUNCTION public.can_tag_or_review_hr_emploc()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.is_super_admin() OR public.i_have_full_access() THEN
    RETURN true;
  END IF;
  RETURN public.i_am_hr_dept();
END;
$function$;

-- close_vacancy_request(p_vacancy_id uuid, p_reason text)
CREATE OR REPLACE FUNCTION public.close_vacancy_request(p_vacancy_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id uuid := public.get_my_profile_id();
  v_role       text := public.get_my_role();
  v            public.vacancies;
BEGIN
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='28000'; END IF;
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

-- fn_backfill_vacancy_source_from_request(p_request_id uuid)
CREATE OR REPLACE FUNCTION public.fn_backfill_vacancy_source_from_request(p_request_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_count int;
BEGIN
  UPDATE vacancies v
  SET
    source = 'hc_request',
    source_vacancy_request_id = p_request_id,

    urgency_level = CASE
      WHEN lower(vr.urgency) = 'critical' THEN 'Critical'
      WHEN lower(vr.urgency) = 'high' THEN 'High'
      WHEN lower(vr.urgency) = 'medium' THEN 'Medium'
      WHEN lower(vr.urgency) = 'low' THEN 'Low'
      ELSE 'Medium'
    END,

    target_fill_date = vr.date_needed,
    triggered_by_user_id = vr.requested_by_user_id,
    triggered_by_name = vr.requested_by,
    updated_at = NOW()

  FROM vacancy_requests vr
  WHERE vr.id = p_request_id
    AND (
      v.vcode = vr.vcode_created
      OR v.source_vacancy_request_id = p_request_id
    );

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

-- fn_can_mutate_coverage_request()
CREATE OR REPLACE FUNCTION public.fn_can_mutate_coverage_request()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT public.i_have_full_access()
      OR public.get_my_role() IN ('Encoder', 'Operations Manager', 'OM', 'TL', 'ATL', 'ATL/TL', 'HRCO');
$function$;

-- fn_can_review_coverage_request(p_coverage_request_id uuid)
CREATE OR REPLACE FUNCTION public.fn_can_review_coverage_request(p_coverage_request_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_req record;
BEGIN
  -- Super Admin and Head Admin can always review
  IF public.i_have_full_access() THEN
    RETURN TRUE;
  END IF;

  -- Encoders have tiered review authority
  IF public.get_my_role() = 'Encoder' THEN
    -- General capability check when no specific request ID is passed
    IF p_coverage_request_id IS NULL THEN
      RETURN TRUE;
    END IF;

    -- For a specific request: Encoders may review only if requested by an Ops role and not self
    SELECT requested_by, requested_by_role INTO v_req
    FROM public.coverage_requests
    WHERE id = p_coverage_request_id;

    IF NOT FOUND THEN
      RETURN FALSE;
    END IF;

    IF v_req.requested_by = auth.uid() THEN
      RETURN FALSE;
    END IF;

    RETURN v_req.requested_by_role IN ('Operations Manager', 'OM', 'TL', 'ATL', 'ATL/TL', 'HRCO');
  END IF;

  RETURN FALSE;
END;
$function$;

-- fn_cencom_weekly_delta(p_reference_date date)
CREATE OR REPLACE FUNCTION public.fn_cencom_weekly_delta(p_reference_date date DEFAULT CURRENT_DATE)
 RETURNS TABLE(current_snapshot_date date, previous_snapshot_date date, snapshot_type text, group_id uuid, group_name text, group_code text, current_hc bigint, previous_hc bigint, hc_delta bigint, current_mfr numeric, previous_mfr numeric, mfr_delta numeric, current_pipeline bigint, previous_pipeline bigint, pipeline_delta bigint, current_vacant bigint, previous_vacant bigint, vacant_delta bigint, current_required bigint, previous_required bigint, required_delta bigint, current_health_status text, previous_health_status text, health_changed boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
      AND  snapshot_date < (SELECT d FROM latest_date) -- guard: only if truly different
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
    c.snapshot_type DESC,  -- 'group' before 'aggregate'? keep aggregate first
    c.group_code NULLS FIRST;
$function$;

-- fn_generate_cencom_weekly_snapshot(p_date date)
CREATE OR REPLACE FUNCTION public.fn_generate_cencom_weekly_snapshot(p_date date DEFAULT CURRENT_DATE)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_group_rows  int := 0;
  v_agg_row     int := 0;
  v_result      jsonb;
BEGIN
  RAISE LOG '[cencom_snapshot] Starting snapshot generation for date %', p_date;

  -- ── Idempotency: clear existing rows for this date ──────────────────────
  DELETE FROM public.cencom_weekly_snapshots
  WHERE  snapshot_date = p_date;

  -- ── Build the CENCOM scoped data and insert in a single CTE-backed statement ──
  --
  -- FIX (OHM2026_2004): A PostgreSQL WITH clause is scoped to exactly one SQL
  -- statement. The previous implementation defined all CTEs (including group_agg)
  -- in a single WITH block, then used two separate INSERT statements. After the
  -- first INSERT consumed the CTE block, group_agg was no longer in scope for
  -- the second INSERT, producing:
  --   ERROR: relation "group_agg" does not exist (SQLSTATE 42P01)
  --
  -- Fix: combine both inserts into a single INSERT ... SELECT ... UNION ALL
  -- statement so the full CTE block remains in scope for both result sets.
  -- A discriminator column (row_type) routes each row to its correct snapshot_type.
  -- ---------------------------------------------------------------------------
  INSERT INTO public.cencom_weekly_snapshots (
    snapshot_date, snapshot_type,
    group_id, group_name, group_code,
    actual_hc, pipeline_count, vacant_count, required_hc,
    mfr, projected_mfr, vacancy_rate, pipeline_coverage, health_status
  )
  WITH actual AS (
    SELECT
      pl.account_id,
      count(*) FILTER (WHERE pl.status = 'Active') AS actual_hc
    FROM   public.plantilla pl
    WHERE  NOT COALESCE(pl.is_deleted, false)
    GROUP  BY pl.account_id
  ),
  pipeline AS (
    SELECT
      he.account_id,
      count(*) AS pipeline_count
    FROM   public.hr_emploc he
    WHERE  he.status NOT IN ('Moved to Plantilla', 'Backout')
      AND  he.deleted_at IS NULL
    GROUP  BY he.account_id
  ),
  vacant AS (
    SELECT
      v.account_id,
      count(*) AS vacant_count
    FROM   public.vacancies v
    WHERE  v.status = 'Open'
      AND  NOT COALESCE(v.is_archived, false)
    GROUP  BY v.account_id
  ),
  account_base AS (
    SELECT
      a.id                                   AS account_id,
      a.group_id,
      g.group_name,
      g.group_code,
      COALESCE(ac.actual_hc, 0)              AS actual_hc,
      COALESCE(p.pipeline_count, 0)          AS pipeline_count,
      COALESCE(v.vacant_count, 0)            AS vacant_count,
      COALESCE(ac.actual_hc, 0)
        + COALESCE(p.pipeline_count, 0)
        + COALESCE(v.vacant_count, 0)        AS required_hc
    FROM   public.accounts a
    JOIN   public.groups g ON g.id = a.group_id AND g.cencom_scope = true
    LEFT JOIN actual   ac ON ac.account_id = a.id
    LEFT JOIN pipeline p  ON p.account_id  = a.id
    LEFT JOIN vacant   v  ON v.account_id  = a.id
    WHERE  a.is_active = true
  ),
  group_agg AS (
    SELECT
      group_id,
      group_name,
      group_code,
      sum(actual_hc)::bigint                                           AS actual_hc,
      sum(pipeline_count)::bigint                                      AS pipeline_count,
      sum(vacant_count)::bigint                                        AS vacant_count,
      sum(required_hc)::bigint                                         AS required_hc,
      CASE WHEN sum(required_hc) = 0 THEN 1.0
           ELSE round(sum(actual_hc)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS mfr,
      CASE WHEN sum(required_hc) = 0 THEN 1.0
           ELSE round((sum(actual_hc) + sum(pipeline_count))::numeric
                      / sum(required_hc)::numeric, 4)
      END                                                              AS projected_mfr,
      CASE WHEN sum(required_hc) = 0 THEN 0.0
           ELSE round(sum(vacant_count)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS vacancy_rate,
      CASE WHEN sum(required_hc) = 0 THEN 0.0
           ELSE round(sum(pipeline_count)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS pipeline_coverage,
      CASE WHEN sum(required_hc) = 0                           THEN 'healthy'
           WHEN sum(actual_hc)::numeric
                / sum(required_hc)::numeric >= 1.0              THEN 'healthy'
           WHEN sum(actual_hc)::numeric
                / sum(required_hc)::numeric >= 0.9              THEN 'at_risk'
           ELSE                                                       'critical'
      END                                                              AS health_status
    FROM account_base
    GROUP BY group_id, group_name, group_code
  ),
  total_agg AS (
    SELECT
      sum(actual_hc)::bigint                                           AS actual_hc,
      sum(pipeline_count)::bigint                                      AS pipeline_count,
      sum(vacant_count)::bigint                                        AS vacant_count,
      sum(required_hc)::bigint                                         AS required_hc,
      CASE WHEN sum(required_hc) = 0 THEN 1.0
           ELSE round(sum(actual_hc)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS mfr,
      CASE WHEN sum(required_hc) = 0 THEN 1.0
           ELSE round((sum(actual_hc) + sum(pipeline_count))::numeric
                      / sum(required_hc)::numeric, 4)
      END                                                              AS projected_mfr,
      CASE WHEN sum(required_hc) = 0 THEN 0.0
           ELSE round(sum(vacant_count)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS vacancy_rate,
      CASE WHEN sum(required_hc) = 0 THEN 0.0
           ELSE round(sum(pipeline_count)::numeric / sum(required_hc)::numeric, 4)
      END                                                              AS pipeline_coverage,
      CASE WHEN sum(required_hc) = 0                           THEN 'healthy'
           WHEN sum(actual_hc)::numeric
                / sum(required_hc)::numeric >= 1.0              THEN 'healthy'
           WHEN sum(actual_hc)::numeric
                / sum(required_hc)::numeric >= 0.9              THEN 'at_risk'
           ELSE                                                       'critical'
      END                                                              AS health_status
    FROM account_base
  )
  -- Aggregate row first (group_id NULL), then one row per cencom_scope group.
  -- Single INSERT keeps group_agg and total_agg in the same CTE scope.
  SELECT p_date, 'aggregate', NULL, 'ALL GROUPS', 'ALL',
         actual_hc, pipeline_count, vacant_count, required_hc,
         mfr, projected_mfr, vacancy_rate, pipeline_coverage, health_status
  FROM   total_agg
  UNION ALL
  SELECT p_date, 'group', group_id, group_name, group_code,
         actual_hc, pipeline_count, vacant_count, required_hc,
         mfr, projected_mfr, vacancy_rate, pipeline_coverage, health_status
  FROM   group_agg;

  GET DIAGNOSTICS v_group_rows = ROW_COUNT;
  -- v_group_rows now holds total rows inserted (1 aggregate + N group rows).
  -- Derive the two sub-counts for the result JSON.
  v_agg_row    := LEAST(v_group_rows, 1);        -- always 1 unless table was empty
  v_group_rows := GREATEST(v_group_rows - 1, 0); -- remainder = per-group rows

  v_result := jsonb_build_object(
    'snapshot_date',  p_date,
    'aggregate_rows', v_agg_row,
    'group_rows',     v_group_rows,
    'generated_at',   now()
  );

  RAISE LOG '[cencom_snapshot] Completed for date %: % aggregate row, % group rows',
    p_date, v_agg_row, v_group_rows;

  RETURN v_result;

EXCEPTION WHEN OTHERS THEN
  RAISE LOG '[cencom_snapshot] ERROR for date %: % %', p_date, SQLSTATE, SQLERRM;
  RAISE;
END;
$function$;

-- fn_get_permission_matrix(p_role_id uuid)
CREATE OR REPLACE FUNCTION public.fn_get_permission_matrix(p_role_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(role_name text, role_level integer, module_key text, resource_key text, action_key text, scope_mode text, enforcement_type text, is_allowed boolean, source_type text, is_sensitive boolean, is_system_locked boolean, description text, sort_order integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF public.get_my_role_level() < 30 THEN
    RAISE EXCEPTION 'Insufficient permissions to view role permission matrix'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    r.role_name,
    r.role_level,
    d.module_key,
    d.resource_key,
    d.action_key,
    d.scope_mode,
    d.enforcement_type,
    m.is_allowed,
    m.source_type,
    d.is_sensitive,
    d.is_system_locked,
    d.description,
    d.sort_order
  FROM public.role_permission_matrix m
  JOIN public.role_permission_definitions d ON d.id = m.permission_definition_id
  JOIN public.roles r                        ON r.id = m.role_id
  WHERE (p_role_id IS NULL OR m.role_id = p_role_id)
  ORDER BY r.role_level DESC, d.module_key, d.sort_order, d.resource_key, d.action_key;
END;
$function$;

-- fn_reopen_vacancy_on_slot_open()
CREATE OR REPLACE FUNCTION public.fn_reopen_vacancy_on_slot_open()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NEW.slot_status = 'open' AND (OLD.slot_status IS NULL OR OLD.slot_status <> 'open') AND NEW.legacy_vcode IS NOT NULL THEN
    -- If vacancy was marked Filled or Archived, reset it to Open
    UPDATE public.vacancies
    SET status = 'Open',
        is_archived = false,
        archived_at = NULL,
        archived_by = NULL,
        updated_at = now()
    WHERE vcode = NEW.legacy_vcode
      AND (status = 'Filled' OR status = 'Pipeline' OR is_archived = true);
  END IF;
  RETURN NEW;
END;
$function$;

-- fn_trg_store_closure_cascade_vacancies()
CREATE OR REPLACE FUNCTION public.fn_trg_store_closure_cascade_vacancies()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_slot record;
  v_actor uuid;
BEGIN
  IF (NEW.status = 'archived' AND OLD.status <> 'archived')
     OR (NEW.is_active = false AND OLD.is_active = true)
     OR (OLD.is_deletion_requested = true AND NEW.is_deletion_requested = false AND NEW.status = 'archived')
  THEN
    BEGIN
      v_actor := public.get_current_profile_id();
    EXCEPTION WHEN OTHERS THEN
      v_actor := NULL;
    END;

    FOR v_slot IN
      SELECT ps.id AS slot_id
        FROM public.plantilla_slots ps
       WHERE ps.store_id = NEW.id
         AND ps.slot_status IN ('open', 'pipeline', 'hr_processing')
    LOOP
      BEGIN
        PERFORM public.fn_set_slot_status(
          p_slot_id      => v_slot.slot_id,
          p_new_status   => 'closed',
          p_reason_code  => 'STORE_CLOSED',
          p_performed_by => v_actor
        );
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'fn_trg_store_closure_cascade_vacancies: slot close failed for slot_id=% err=%',
          v_slot.slot_id, SQLERRM;
      END;
    END LOOP;

    UPDATE public.vacancies
       SET status = 'Closed',
           is_archived = true,
           archived_at = COALESCE(archived_at, NOW()),
           closed_at = COALESCE(closed_at, NOW()),
           updated_at = NOW(),
           updated_by = COALESCE(v_actor, updated_by)
     WHERE store_id = NEW.id
       AND (COALESCE(is_archived, false) = false OR status <> 'Closed');

  END IF;

  RETURN NEW;
END;
$function$;

-- get_correction_timeline(p_correction_request_id uuid)
CREATE OR REPLACE FUNCTION public.get_correction_timeline(p_correction_request_id uuid)
 RETURNS TABLE(event_id uuid, event_type text, event_label text, status_from text, status_to text, remarks text, actor_id uuid, actor_name text, has_attachment boolean, attachment_filename text, attachment_size_bytes bigint, created_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_my_id      uuid := public.get_my_profile_id();
  v_role_level int  := public.get_my_role_level();
  v_account    text;
  v_applicant  text;
BEGIN
  IF v_my_id IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;

  IF v_role_level < 10 THEN
    RAISE EXCEPTION 'insufficient privileges' USING ERRCODE = '42501';
  END IF;

  SELECT he.account, initcap(he.applicant_name)
  INTO v_account, v_applicant
  FROM public.hr_emploc he
  WHERE he.id = p_correction_request_id
    AND he.deleted_at IS NULL;

  IF v_account IS NULL THEN
    RETURN;
  END IF;

  IF NOT public.i_have_full_access() THEN
    IF NOT (v_account = ANY(public.get_my_allowed_accounts())) THEN
      RETURN;
    END IF;
  END IF;

  RETURN QUERY
  WITH raw_audit AS (
    SELECT DISTINCT ON (
      al.record_id,
      al.timestamp,
      al.action,
      al.new_data ->> 'hr_status',
      al.new_data ->> 'log_message'
    )
      al.id,
      al.actor_id,
      al.action::text                      AS action,
      al.timestamp                         AS ev_at,
      al.old_data ->> 'hr_status'          AS st_from,
      al.new_data ->> 'hr_status'          AS st_to,
      al.old_data ->> 'status'             AS dep_from,
      al.new_data ->> 'status'             AS dep_to,
      al.old_data ->> 'employee_no'        AS emp_from,
      al.new_data ->> 'employee_no'        AS emp_to,
      al.new_data ->> 'log_message'        AS log_message,
      al.new_data ->> 'reason'             AS log_reason,
      COALESCE(
        NULLIF(TRIM(al.new_data ->> 'hr_remarks'), ''),
        NULLIF(TRIM(al.new_data ->> 'ops_remarks'), '')
      )                                    AS ev_remarks,
      (
        COALESCE(al.new_data ->> 'hr_remarks', '')  IS DISTINCT FROM COALESCE(al.old_data ->> 'hr_remarks', '')
        OR COALESCE(al.new_data ->> 'ops_remarks', '') IS DISTINCT FROM COALESCE(al.old_data ->> 'ops_remarks', '')
      )                                    AS remarks_changed
    FROM public.audit_logs al
    WHERE al.module ILIKE 'hr_emploc'
      AND al.record_id = p_correction_request_id
      AND al.action::text IN ('INSERT', 'UPDATE')
    ORDER BY
      al.record_id,
      al.timestamp,
      al.action,
      al.new_data ->> 'hr_status',
      al.new_data ->> 'log_message',
      al.id
  ),
  logged_ts AS (
    SELECT DISTINCT ra.ev_at FROM raw_audit ra WHERE ra.log_message IS NOT NULL
  ),
  deduped_audit AS (
    SELECT ra.*
    FROM raw_audit ra
    WHERE ra.action = 'INSERT'
       OR ra.log_message IS NOT NULL
       OR (
         NOT EXISTS (SELECT 1 FROM logged_ts lt WHERE lt.ev_at = ra.ev_at)
         AND (
           ra.st_to  IS DISTINCT FROM ra.st_from
           OR ra.dep_to IS DISTINCT FROM ra.dep_from
           OR ra.emp_to IS DISTINCT FROM ra.emp_from
           OR ra.remarks_changed
         )
       )
  ),
  audit_events AS (
    SELECT
      da.id                                          AS event_id,
      da.actor_id,
      COALESCE(up.full_name, da.actor_id::text)      AS actor_name,
      da.st_from,
      da.st_to,
      da.ev_remarks,
      da.ev_at,
      da.action,
      da.log_message,
      da.log_reason,
      da.dep_from,
      da.dep_to,
      da.emp_from,
      da.emp_to,
      CASE
        WHEN da.action = 'INSERT'
          THEN 'record_created'
        WHEN da.log_message ILIKE 'Updated Employee ID%'
          THEN 'employee_id_updated'
        WHEN da.log_message ILIKE 'Reverted from Deployed%'
          THEN 'reverted_to_pending'
        WHEN da.log_message IS NOT NULL
          THEN 'activity'
        WHEN da.emp_to IS NOT NULL AND da.emp_from IS NULL
          AND da.dep_to IS DISTINCT FROM 'Moved to Plantilla'
          THEN 'employee_id_assigned'
        WHEN da.dep_to = 'Moved to Plantilla' AND da.dep_from IS DISTINCT FROM 'Moved to Plantilla'
          THEN 'deployed'
        WHEN da.st_to = 'For Correction'
          AND da.st_from IS DISTINCT FROM 'For Correction'
          AND da.st_from IS DISTINCT FROM 'For Review'
          THEN 'flagged_for_correction'
        WHEN da.st_to = 'For Correction'
          AND da.st_from = 'For Review'
          THEN 'rejected'
        WHEN da.st_to = 'For Review'
          AND da.st_from = 'For Correction'
          THEN 'correction_submitted'
        WHEN da.st_to = 'Complete'
          AND da.st_from IN ('For Review', 'For Correction')
          THEN 'approved'
        WHEN da.st_to = 'For Correction'
          AND da.st_from = 'For Correction'
          THEN 'hrco_updated'
        ELSE 'status_updated'
      END                                            AS ev_type
    FROM deduped_audit da
    LEFT JOIN public.users_profile up ON (up.auth_user_id = da.actor_id OR up.id = da.actor_id)
  ),
  attachment_events AS (
    SELECT
      ca.id                                          AS event_id,
      ca.uploaded_by                                 AS actor_id,
      COALESCE(up.full_name, ca.uploaded_by::text)   AS actor_name,
      ca.original_filename,
      ca.size_bytes,
      ca.uploaded_at                                 AS ev_at
    FROM public.hr_emploc_correction_attachments ca
    LEFT JOIN public.users_profile up ON (up.auth_user_id = ca.uploaded_by OR up.id = ca.uploaded_by)
    WHERE ca.hr_emploc_id = p_correction_request_id
      AND ca.is_deleted = false
  ),
  deletion_events AS (
    SELECT
      dr.id                                          AS event_id,
      'deletion_requested'::text                     AS event_type,
      'Deletion Request'::text                       AS event_label,
      format('%s requested deletion of %s due to %s.',
             COALESCE(dr.requested_by, 'Unknown user'), v_applicant, COALESCE(dr.reason, 'no reason given')) AS remarks,
      dr.requested_by_user_id                        AS actor_id,
      COALESCE(dr.requested_by, 'Unknown user')      AS actor_name,
      dr.created_at                                  AS ev_at
    FROM public.hr_emploc_deletion_requests dr
    WHERE dr.hr_emploc_id = p_correction_request_id

    UNION ALL

    SELECT
      md5(dr.id::text || ':withdrawn')::uuid,
      'deletion_withdrawn',
      'Deletion Request Withdrawn',
      format('%s withdrew the deletion request for %s.',
             COALESCE(dr.withdrawn_by, 'Unknown user'), v_applicant),
      dr.withdrawn_by_user_id,
      COALESCE(dr.withdrawn_by, 'Unknown user'),
      dr.withdrawn_at
    FROM public.hr_emploc_deletion_requests dr
    WHERE dr.hr_emploc_id = p_correction_request_id
      AND dr.withdrawn_at IS NOT NULL

    UNION ALL

    SELECT
      md5(dr.id::text || ':reviewed')::uuid,
      CASE WHEN dr.status = 'Approved' THEN 'deletion_approved' ELSE 'deletion_rejected' END,
      CASE WHEN dr.status = 'Approved' THEN 'Deletion Request Approved' ELSE 'Deletion Request Rejected' END,
      format('%s %s the deletion request for %s%s',
             COALESCE(dr.reviewed_by, 'Unknown user'),
             CASE WHEN dr.status = 'Approved' THEN 'approved' ELSE 'rejected' END,
             v_applicant,
             CASE WHEN NULLIF(BTRIM(COALESCE(dr.reviewer_remarks, '')), '') IS NOT NULL
                  THEN ' (' || BTRIM(dr.reviewer_remarks) || ').' ELSE '.' END),
      dr.approved_by_user_id,
      COALESCE(dr.reviewed_by, 'Unknown user'),
      dr.reviewed_at
    FROM public.hr_emploc_deletion_requests dr
    WHERE dr.hr_emploc_id = p_correction_request_id
      AND dr.status IN ('Approved', 'Rejected')
      AND dr.reviewed_at IS NOT NULL
  )

  SELECT
    ae.event_id,
    ae.ev_type                                       AS event_type,
    CASE ae.ev_type
      WHEN 'record_created'        THEN 'Record Created'
      WHEN 'employee_id_updated'   THEN 'Employee ID Updated'
      WHEN 'reverted_to_pending'   THEN 'Reverted to Pending'
      WHEN 'employee_id_assigned'  THEN 'Employee ID Assigned'
      WHEN 'deployed'              THEN 'Deployed to Plantilla'
      WHEN 'flagged_for_correction' THEN 'Flagged for Correction'
      WHEN 'correction_submitted'  THEN 'Correction Submitted'
      WHEN 'approved'              THEN 'Correction Approved'
      WHEN 'rejected'              THEN 'Correction Rejected'
      WHEN 'hrco_updated'          THEN 'HRCO Updated Remarks'
      WHEN 'activity'              THEN 'Activity'
      ELSE                              'Status Updated'
    END                                              AS event_label,
    ae.st_from                                       AS status_from,
    ae.st_to                                         AS status_to,
    CASE ae.ev_type
      WHEN 'record_created' THEN ae.ev_remarks
      WHEN 'employee_id_updated' THEN
        format('%s updated the Employee ID of %s from %s to %s%s',
               ae.actor_name, v_applicant,
               COALESCE(ae.emp_from, '--'), COALESCE(ae.emp_to, '--'),
               CASE WHEN NULLIF(BTRIM(COALESCE(ae.log_reason, '')), '') IS NOT NULL
                    THEN ' (Reason: ' || BTRIM(ae.log_reason) || ').' ELSE '.' END)
      WHEN 'reverted_to_pending' THEN
        format('%s reverted %s from Deployed to Pending and removed the record from Plantilla%s',
               ae.actor_name, v_applicant,
               CASE WHEN NULLIF(BTRIM(COALESCE(ae.log_reason, '')), '') IS NOT NULL
                    THEN ' (Reason: ' || BTRIM(ae.log_reason) || ').' ELSE '.' END)
      WHEN 'activity' THEN
        ae.actor_name || ': ' || ae.log_message
      WHEN 'employee_id_assigned' THEN
        format('%s assigned Employee ID %s to %s.', ae.actor_name, ae.emp_to, v_applicant)
      WHEN 'deployed' THEN
        format('%s deployed %s to Plantilla%s.', ae.actor_name, v_applicant,
               CASE WHEN ae.emp_to IS NOT NULL THEN ' (Employee ID ' || ae.emp_to || ')' ELSE '' END)
      WHEN 'flagged_for_correction' THEN
        format('%s flagged %s for correction%s', ae.actor_name, v_applicant,
               CASE WHEN ae.ev_remarks IS NOT NULL THEN ': ' || ae.ev_remarks || '.' ELSE '.' END)
      WHEN 'rejected' THEN
        format('%s sent %s back for correction%s', ae.actor_name, v_applicant,
               CASE WHEN ae.ev_remarks IS NOT NULL THEN ': ' || ae.ev_remarks || '.' ELSE '.' END)
      WHEN 'correction_submitted' THEN
        format('%s submitted the correction of %s for review%s', ae.actor_name, v_applicant,
               CASE WHEN ae.ev_remarks IS NOT NULL THEN ': ' || ae.ev_remarks || '.' ELSE '.' END)
      WHEN 'approved' THEN
        format('%s approved the correction of %s.', ae.actor_name, v_applicant)
      WHEN 'hrco_updated' THEN
        format('%s updated the correction remarks of %s%s', ae.actor_name, v_applicant,
               CASE WHEN ae.ev_remarks IS NOT NULL THEN ': ' || ae.ev_remarks || '.' ELSE '.' END)
      ELSE
        format('%s changed the status of %s from %s to %s.', ae.actor_name, v_applicant,
               COALESCE(ae.dep_from, ae.st_from, '--'), COALESCE(ae.dep_to, ae.st_to, '--'))
    END                                              AS remarks,
    ae.actor_id,
    ae.actor_name,
    false                                            AS has_attachment,
    NULL::text                                       AS attachment_filename,
    NULL::bigint                                     AS attachment_size_bytes,
    ae.ev_at                                         AS created_at
  FROM audit_events ae

  UNION ALL

  SELECT
    aev.event_id,
    'attachment_uploaded'                            AS event_type,
    'Attachment Uploaded'                            AS event_label,
    NULL::text,
    NULL::text,
    format('%s uploaded %s for %s.', aev.actor_name, aev.original_filename, v_applicant) AS remarks,
    aev.actor_id,
    aev.actor_name,
    true                                             AS has_attachment,
    aev.original_filename                            AS attachment_filename,
    aev.size_bytes                                   AS attachment_size_bytes,
    aev.ev_at                                        AS created_at
  FROM attachment_events aev

  UNION ALL

  SELECT
    de.event_id,
    de.event_type,
    de.event_label,
    NULL::text,
    NULL::text,
    de.remarks,
    de.actor_id,
    de.actor_name,
    false,
    NULL::text,
    NULL::bigint,
    de.ev_at
  FROM deletion_events de

  ORDER BY created_at ASC NULLS LAST, event_id ASC;
END;
$function$;

-- get_reliever_request_conflict(p_employee_id uuid)
CREATE OR REPLACE FUNCTION public.get_reliever_request_conflict(p_employee_id uuid)
 RETURNS TABLE(has_pending_request boolean, pending_request_id uuid, requested_account text, requested_store text, requested_by text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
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
  LIMIT 1;

  -- Return empty row with false if no conflict
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
  END IF;
END;
$function$;

-- get_store_import_template_csv()
CREATE OR REPLACE FUNCTION public.get_store_import_template_csv()
 RETURNS TABLE(file_name text, content_type text, csv text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF NOT public.fn_can_upload_plantilla_import() THEN
    RAISE EXCEPTION 'forbidden: Encoder, Head Admin, or Super Admin required' USING ERRCODE='42501';
  END IF;

  RETURN QUERY SELECT
    'import_plantilla_store_master_template.csv'::text,
    'text/csv'::text,
    'VCODE,STORE_NAME,AREA_PROVINCE,AREA_CITY,POSITION,EMPLOYMENT_TYPE,REQUIRED_HC,WITH_PENALTY' || E'\n' ||
    'PG-DAU-001,Super 8 Dau,Pampanga,Angeles,Merchandiser,stationary,1,yes' || E'\n' ||
    'PG-SF-001,Puregold San Fernando,Pampanga,San Fernando,Merchandiser,stationary,1,no' || E'\n';
END$function$;

-- mark_vacancy_filled(p_vacancy_id uuid, p_applicant_id uuid)
CREATE OR REPLACE FUNCTION public.mark_vacancy_filled(p_vacancy_id uuid, p_applicant_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_profile_id uuid := public.get_my_profile_id();
  v_role       text := public.get_my_role();
  v_role_lvl   int  := public.get_my_role_level();
  v            public.vacancies;
  v_app        public.applicants;
BEGIN
  IF v_profile_id IS NULL THEN RAISE EXCEPTION 'Not authenticated' USING ERRCODE='28000'; END IF;
  IF v_role NOT IN ('Super Admin','Head Admin','Encoder','HRCO','Operations Manager') THEN
    RAISE EXCEPTION 'Role % cannot mark vacancy filled', v_role USING ERRCODE='42501';
  END IF;

  SELECT * INTO v FROM public.vacancies WHERE id = p_vacancy_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vacancy not found: %', p_vacancy_id; END IF;
  IF NOT (public.i_have_full_access() OR public.i_have_account_scope(v.account_id)) THEN
    RAISE EXCEPTION 'Vacancy outside your scope' USING ERRCODE='42501';
  END IF;
  IF v.status <> 'Open' THEN
    RAISE EXCEPTION 'Only Open vacancies can be marked Filled (current: %)', v.status
      USING ERRCODE='check_violation';
  END IF;

  IF p_applicant_id IS NOT NULL THEN
    SELECT * INTO v_app FROM public.applicants WHERE id = p_applicant_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Applicant not found: %', p_applicant_id; END IF;
    IF v_app.vacancy_vcode IS DISTINCT FROM v.vcode THEN
      RAISE EXCEPTION 'Applicant % is not assigned to vacancy %', p_applicant_id, p_vacancy_id;
    END IF;
    UPDATE public.applicants
       SET status='Hired', hired_date = COALESCE(hired_date, CURRENT_DATE),
           hired_at = COALESCE(hired_at, now()),
           deployed_by_user_id = v_profile_id,
           updated_by = v_profile_id, updated_at = now()
     WHERE id = p_applicant_id;
  END IF;

  UPDATE public.vacancies
     SET status='Filled', updated_by = v_profile_id, updated_at = now()
   WHERE id = p_vacancy_id;

  PERFORM public.log_audit_event(
    'vacancies','APPROVAL', p_vacancy_id,
    jsonb_build_object('status', v.status),
    jsonb_build_object('status','Filled','semantic_action','MARK_VACANCY_FILLED',
                       'applicant_id', p_applicant_id, 'actor_role', v_role)
  );
  RETURN jsonb_build_object('id', p_vacancy_id, 'status','Filled', 'applicant_id', p_applicant_id);
END;
$function$;

-- move_to_plantilla(p_id uuid)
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
  -- Data Team = Encoder + Head Admin + Super Admin
  IF NOT (i_have_full_access() OR get_my_role() = 'Encoder') THEN
    RAISE EXCEPTION 'forbidden: Data Team role required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_emp FROM hr_emploc WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_emp.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'hr_emploc % not found or archived', p_id USING ERRCODE = 'P0002';
  END IF;
  IF v_emp.status <> 'Ready for Plantilla' THEN
    RAISE EXCEPTION 'cannot move: status is "%", expected "Ready for Plantilla"', v_emp.status
      USING ERRCODE = '22023';
  END IF;
  IF v_emp.employee_no IS NULL THEN
    RAISE EXCEPTION 'cannot move: employee_no is null' USING ERRCODE = '22023';
  END IF;

  -- Guard A: hr_emploc_id already active in plantilla
  IF EXISTS (
    SELECT 1
      FROM public.plantilla
     WHERE hr_emploc_id              = p_id
       AND COALESCE(is_deleted, false) = false
  ) THEN
    RAISE EXCEPTION 'hr_emploc % already moved to plantilla', p_id USING ERRCODE = '23505';
  END IF;

  -- Guard B: moved_to_plantilla_at already stamped
  IF v_emp.moved_to_plantilla_at IS NOT NULL THEN
    RAISE EXCEPTION
      'hr_emploc % already has moved_to_plantilla_at set', p_id USING ERRCODE = '23505';
  END IF;

  -- Detect pool vacancy
  IF v_emp.vacancy_id IS NOT NULL THEN
    SELECT v.is_pool_vacancy, v.pool_type_id, v.home_account_id
      INTO v_is_pool, v_pool_type_id, v_home_account_id
      FROM vacancies v
     WHERE v.id = v_emp.vacancy_id;
  END IF;
  v_is_pool := COALESCE(v_is_pool, false);

  -- ── 1. ATOMIC SLOT SELECTION & RESERVATION (Stationary non-pool non-roving path) ──
  IF NOT v_is_pool AND COALESCE(v_emp.assignment_type, 'Stationary') <> 'Roving' AND v_emp.coverage_slot_id IS NULL THEN
    -- Atomic slot selection using FOR UPDATE SKIP LOCKED
    SELECT id INTO v_slot_id
    FROM public.plantilla_slots
    WHERE legacy_vcode = v_emp.vcode
      AND slot_status = 'open'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    -- 2. HANDLE NO AVAILABLE SLOT
    IF v_slot_id IS NULL THEN
      -- Fallback: check if hr_emploc already holds a reserved slot in open/hr_processing state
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

    -- 3. TRANSITION SLOT STATE (RESERVE FIRST)
    -- ohm#7k2d9f4a: routed through fn_set_slot_status (slot authority)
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

  -- ── 4. INSERT INTO PLANTILLA ───────────────────────────────────────────────

  -- ── POOL PATH ───────────────────────────────────────────────────────────────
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

    -- ohm#9x2k7m4q: claim exactly one open, undeleted, active slot for this
    -- vcode up front (was previously selected implicitly by updating every
    -- slot sharing the vcode after insert). Lock it so concurrent moves on
    -- the same multi-HC vcode cannot double-claim the same slot.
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

    -- Close via vacancy_id if available
    -- ohm#7q4n2wkx: guarded with NOT EXISTS (open workforce_pool_slots) so a
    -- multi-HC pool vacancy is not marked Filled until every slot is claimed
    -- (mirrors the stationary path's plantilla_slots guard below).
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

    -- VCODE fallback: close any remaining Open vacancy for this VCODE
    -- ohm#7q4n2wkx: same NOT EXISTS guard applied to the fallback update.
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

    -- ohm#9x2k7m4q: mark ONLY the claimed slot occupied (was: every slot
    -- sharing the vcode), and record who occupies it.
    UPDATE public.workforce_pool_slots
       SET status               = 'filled',
           occupant_employee_id = v_pl.id,
           updated_at           = NOW()
     WHERE id = v_pool_slot_id;

  -- ── ROVING PATH ─────────────────────────────────────────────────────────────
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

    -- Close confirmed store vacancies via vacancy_id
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

    -- VCODE fallback: close any remaining Open vacancy for the roving VCODE
    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_actor
     WHERE vcode      = v_emp.vcode
       AND status     IN ('Open', 'For Sourcing')
       AND COALESCE(is_archived, false) = false
       AND deleted_at IS NULL;

  -- ── STATIONARY PATH / CGCODE COVERAGE SUB-PATH ─────────────────────────────
  ELSE

    IF v_emp.coverage_slot_id IS NOT NULL THEN
      -- ── CGCODE COVERAGE SUB-PATH ───────────────────────────────────────────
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

      -- Close carrier CGCODE vacancy via vacancy_id if available
      IF v_emp.vacancy_id IS NOT NULL THEN
        UPDATE vacancies
           SET status     = 'Filled',
               updated_at = NOW(),
               updated_by = v_actor
         WHERE id = v_emp.vacancy_id;
      END IF;

      -- VCODE fallback: close any remaining Open carrier vacancy
      UPDATE public.vacancies
         SET status     = 'Filled',
             updated_at = NOW(),
             updated_by = v_actor
       WHERE vcode      = v_emp.vcode
         AND status     IN ('Open', 'For Sourcing')
         AND COALESCE(is_archived, false) = false
         AND deleted_at IS NULL;

    ELSE
      -- ── PURE STATIONARY PATH ──────────────────────────────────────────────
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

    END IF; -- end coverage/pure-stationary split

  END IF; -- end pool/roving/stationary split

  -- ── 5. FINALIZE SLOT (Mark slot filled & link occupant) ───────────────────
  IF v_slot_id IS NOT NULL THEN
    -- ohm#7k2d9f4a: routed through fn_set_slot_status (slot authority)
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

  -- ── Vacancy Closure for Pure Stationary Path ─────────────────────────────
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

  -- ── Common: update hr_emploc status ─────────────────────────────────────────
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

-- ── 6. FAILURE SAFETY (Rollback Revert) ──────────────────────────────────────
EXCEPTION WHEN OTHERS THEN
  IF v_slot_id IS NOT NULL THEN
    UPDATE public.plantilla_slots
    SET slot_status = 'open',
        updated_at = NOW()
    WHERE id = v_slot_id;
  END IF;
  IF v_pool_slot_id IS NOT NULL THEN
    UPDATE public.workforce_pool_slots
       SET status = 'open',
           occupant_employee_id = NULL,
           updated_at = NOW()
     WHERE id = v_pool_slot_id;
  END IF;
  RAISE;
END
$function$;

-- resolve_audit_actor_id(p_input_user_id uuid)
CREATE OR REPLACE FUNCTION public.resolve_audit_actor_id(p_input_user_id uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'auth'
AS $function$
DECLARE
    v_valid_actor_id UUID := NULL;
    v_input UUID := COALESCE(p_input_user_id, auth.uid());
    v_fk_target TEXT := NULL;
BEGIN
    IF v_input IS NULL THEN
        RETURN NULL;
    END IF;

    -- 1. Inspect direct foreign key referenced table on audit_logs.actor_id using pg_constraint
    SELECT c.confrelid::regclass::TEXT INTO v_fk_target
    FROM pg_constraint c
    WHERE c.conrelid = 'public.audit_logs'::regclass
      AND c.conname = 'audit_logs_actor_id_fkey'
    LIMIT 1;

    -- 2. Resolve actor according to the exact foreign table
    IF v_fk_target = 'public.users_profile' OR v_fk_target = 'users_profile' THEN
        -- If FK references users_profile directly:
        SELECT id INTO v_valid_actor_id
        FROM public.users_profile
        WHERE id = v_input OR auth_user_id = v_input
        LIMIT 1;
    ELSIF v_fk_target = 'public.profiles' OR v_fk_target = 'profiles' THEN
        -- If FK references profiles directly:
        BEGIN
            EXECUTE 'SELECT id FROM public.profiles WHERE id = $1 LIMIT 1' INTO v_valid_actor_id USING v_input;
        EXCEPTION WHEN OTHERS THEN
            v_valid_actor_id := NULL;
        END;
    ELSE
        -- Default (and live Supabase target): references auth.users(id)
        -- Step 2a: Check if input UUID is directly a valid auth.users id
        SELECT id INTO v_valid_actor_id
        FROM auth.users
        WHERE id = v_input
        LIMIT 1;

        -- Step 2b: If not direct auth user, resolve via users_profile with strict INNER JOIN against auth.users
        -- (Ensures orphaned profiles whose auth_user_id does not exist in auth.users are NEVER returned)
        IF v_valid_actor_id IS NULL THEN
            SELECT au.id INTO v_valid_actor_id
            FROM public.users_profile up
            JOIN auth.users au ON au.id = up.auth_user_id
            WHERE up.id = v_input
            LIMIT 1;
        END IF;

        -- Step 2c: Fallback to auth.uid() if valid in auth.users
        IF v_valid_actor_id IS NULL AND auth.uid() IS NOT NULL THEN
            SELECT id INTO v_valid_actor_id
            FROM auth.users
            WHERE id = auth.uid()
            LIMIT 1;
        END IF;
    END IF;

    -- If unresolvable (e.g. orphaned profile, admin utility context, or non-existent user), return NULL.
    -- Because public.audit_logs.actor_id is NULLABLE, returning NULL guarantees zero foreign key violation!
    RETURN v_valid_actor_id;
EXCEPTION WHEN OTHERS THEN
    RETURN NULL;
END;
$function$;

-- submit_vacancy_import(p_file_name text, p_group_id uuid, p_account_id uuid, p_rows jsonb)
CREATE OR REPLACE FUNCTION public.submit_vacancy_import(p_file_name text, p_group_id uuid, p_account_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid         uuid := auth.uid();
  v_role        text := public.get_my_role();
  v_batch_id    uuid;
  v_acct_group  uuid;
  v_acct_name   text;
  v_group_name  text;

  v_row         jsonb;
  v_idx         int := 0;

  -- Parsed CSV fields
  v_vcode       text;
  v_csv_group   text;
  v_chain       text;
  v_csv_acct    text;
  v_store_nm    text;
  v_position    text;
  v_hc_raw      text;
  v_emp_type    text;
  v_req_raw     text;
  v_req_norm    text;
  v_vacant_raw  text;
  v_vacant_dt   date;
  v_prov        text;
  v_city        text;
  v_tfd_raw     text;
  v_hrco        text;
  v_contact     text;
  v_pen_raw     text;
  v_pen_norm    boolean;
  v_app_last    text;
  v_app_first   text;
  v_app_mid     text;
  v_app_status  text;
  v_app_source  text;
  v_mig_source  text;
  v_mig_notes   text;

  -- Per-row state
  v_errs        jsonb;
  v_flags       jsonb;
  v_status      text;
  v_tab         text;
  v_is_existing boolean;
  v_has_app     boolean;

  -- OHM2026_0071: archived VCODE detection
  v_existing_is_archived boolean;

  -- Cross-account applicant precheck (OHM2026_1150 + OHM2026_1151)
  v_conflict_acct    text;
  v_conflict_grp     text;
  v_conflict_status  text;

  -- Batch counters
  v_total          int := 0;
  v_valid          int := 0;
  v_flagged        int := 0;
  v_skipped        int := 0;
  v_blocked        int := 0;
  v_open           int := 0;
  v_pipeline       int := 0;
  v_dup_vcode      int := 0;
  v_exist_vcode    int := 0;
  v_archived_vcode int := 0;
  v_ctx_mismatch   int := 0;
  v_cross_acct     int := 0;

  v_seen_vcodes    text[] := '{}'::text[];

  v_summary     jsonb;
  v_final       text;
BEGIN
  -- Auth
  IF NOT public.fn_can_upload_plantilla_import() THEN
    RAISE EXCEPTION 'forbidden: Encoder, Head Admin, or Super Admin required' USING ERRCODE = '42501';
  END IF;

  -- Input validation
  IF p_file_name IS NULL OR length(trim(p_file_name)) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: file_name required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows must be a jsonb array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows is empty' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'INVALID_INPUT: max 5000 rows per batch' USING ERRCODE = '22023';
  END IF;

  -- Scope validation
  SELECT group_name INTO v_group_name FROM public.groups WHERE id = p_group_id;
  IF v_group_name IS NULL THEN
    RAISE EXCEPTION 'INVALID_GROUP: %', p_group_id USING ERRCODE = '23503';
  END IF;
  SELECT group_id, account_name INTO v_acct_group, v_acct_name
    FROM public.accounts WHERE id = p_account_id;
  IF v_acct_group IS NULL THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: %', p_account_id USING ERRCODE = '23503';
  END IF;
  IF v_acct_group <> p_group_id THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: account % does not belong to group %', p_account_id, p_group_id USING ERRCODE = '23503';
  END IF;
  IF NOT public.i_have_full_access() AND NOT (p_account_id = ANY (public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: target account is outside caller scope' USING ERRCODE = '42501';
  END IF;

  -- Create batch
  INSERT INTO public.vacancy_import_batches (
    file_name, uploaded_by, uploaded_role,
    selected_group_id, selected_account_id, status
  ) VALUES (
    p_file_name, v_uid, v_role, p_group_id, p_account_id, 'draft_uploaded'
  ) RETURNING id INTO v_batch_id;

  -- Row loop
  FOR v_row IN SELECT elem.value FROM jsonb_array_elements(p_rows) AS elem(value)
  LOOP
    v_idx         := v_idx + 1;
    v_total       := v_total + 1;
    v_errs        := '[]'::jsonb;
    v_flags       := '[]'::jsonb;
    v_is_existing := false;
    v_req_norm    := NULL;
    v_vacant_dt   := NULL;
    v_pen_norm    := false;
    v_conflict_acct   := NULL;
    v_conflict_grp    := NULL;
    v_conflict_status := NULL;

    -- Parse CSV fields
    v_vcode      := upper(NULLIF(trim(COALESCE(v_row->>'VCODE','')), ''));
    v_csv_group  := NULLIF(trim(COALESCE(v_row->>'GROUP_NAME','')), '');
    v_chain      := NULLIF(trim(COALESCE(v_row->>'CHAIN','')), '');
    v_csv_acct   := NULLIF(trim(COALESCE(v_row->>'ACCOUNT_NAME','')), '');
    v_store_nm   := NULLIF(trim(COALESCE(v_row->>'STORE_NAME','')), '');
    v_position   := NULLIF(trim(COALESCE(v_row->>'POSITION','')), '');
    v_hc_raw     := NULLIF(trim(COALESCE(v_row->>'HC','')), '');
    v_emp_type   := NULLIF(trim(COALESCE(v_row->>'EMPLOYMENT_TYPE','')), '');
    v_req_raw    := NULLIF(trim(COALESCE(v_row->>'REQUEST_TYPE','')), '');
    v_vacant_raw := NULLIF(trim(COALESCE(v_row->>'VACANT_DATE','')), '');
    v_prov       := NULLIF(trim(COALESCE(v_row->>'PROVINCE','')), '');
    v_city       := NULLIF(trim(COALESCE(v_row->>'CITY','')), '');
    v_tfd_raw    := NULLIF(trim(COALESCE(v_row->>'TARGET_FILL_DATE','')), '');
    v_hrco       := NULLIF(trim(COALESCE(v_row->>'HRCO','')), '');
    v_contact    := NULLIF(trim(COALESCE(v_row->>'CONTACT_NUMBER','')), '');
    v_pen_raw    := NULLIF(trim(COALESCE(v_row->>'WITH_PENALTY','')), '');
    v_app_last   := NULLIF(trim(COALESCE(v_row->>'APPLICANT_LAST_NAME','')), '');
    v_app_first  := NULLIF(trim(COALESCE(v_row->>'APPLICANT_FIRST_NAME','')), '');
    v_app_mid    := NULLIF(trim(COALESCE(v_row->>'APPLICANT_MIDDLE_NAME','')), '');
    v_app_status := NULLIF(trim(COALESCE(v_row->>'APPLICANT_STATUS','')), '');
    v_app_source := NULLIF(trim(COALESCE(v_row->>'APPLICANT_SOURCE','')), '');
    v_mig_source := NULLIF(trim(COALESCE(v_row->>'MIGRATION_SOURCE','')), '');
    v_mig_notes  := NULLIF(trim(COALESCE(v_row->>'MIGRATION_NOTES','')), '');

    -- Required field checks (blocking)
    IF v_vcode      IS NULL THEN v_errs := v_errs || '[{"field":"VCODE","msg":"required"}]'::jsonb; END IF;
    IF v_csv_group  IS NULL THEN v_errs := v_errs || '[{"field":"GROUP_NAME","msg":"required"}]'::jsonb; END IF;
    IF v_chain      IS NULL THEN v_errs := v_errs || '[{"field":"CHAIN","msg":"required"}]'::jsonb; END IF;
    IF v_csv_acct   IS NULL THEN v_errs := v_errs || '[{"field":"ACCOUNT_NAME","msg":"required"}]'::jsonb; END IF;
    IF v_store_nm   IS NULL THEN v_errs := v_errs || '[{"field":"STORE_NAME","msg":"required"}]'::jsonb; END IF;
    IF v_position   IS NULL THEN v_errs := v_errs || '[{"field":"POSITION","msg":"required"}]'::jsonb; END IF;
    IF v_hc_raw     IS NULL THEN v_errs := v_errs || '[{"field":"HC","msg":"required"}]'::jsonb; END IF;
    IF v_emp_type   IS NULL THEN v_errs := v_errs || '[{"field":"EMPLOYMENT_TYPE","msg":"required"}]'::jsonb; END IF;
    IF v_req_raw    IS NULL THEN v_errs := v_errs || '[{"field":"REQUEST_TYPE","msg":"required"}]'::jsonb; END IF;
    IF v_vacant_raw IS NULL THEN v_errs := v_errs || '[{"field":"VACANT_DATE","msg":"required"}]'::jsonb; END IF;
    IF v_prov       IS NULL THEN v_errs := v_errs || '[{"field":"PROVINCE","msg":"required"}]'::jsonb; END IF;
    IF v_city       IS NULL THEN v_errs := v_errs || '[{"field":"CITY","msg":"required"}]'::jsonb; END IF;

    -- Group / account context match vs UI selection
    IF v_csv_group IS NOT NULL AND lower(v_csv_group) <> lower(v_group_name) THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object(
        'field','GROUP_NAME',
        'msg', format('CSV group "%s" does not match selected group "%s"', v_csv_group, v_group_name)));
      v_ctx_mismatch := v_ctx_mismatch + 1;
    END IF;
    IF v_csv_acct IS NOT NULL AND lower(v_csv_acct) <> lower(v_acct_name) THEN
      v_errs := v_errs || jsonb_build_array(jsonb_build_object(
        'field','ACCOUNT_NAME',
        'msg', format('CSV account "%s" does not match selected account "%s"', v_csv_acct, v_acct_name)));
      v_ctx_mismatch := v_ctx_mismatch + 1;
    END IF;

    -- HC must equal exactly 1
    IF v_hc_raw IS NOT NULL THEN
      IF v_hc_raw !~ '^\d+$' OR v_hc_raw::int <> 1 THEN
        v_errs := v_errs || '[{"field":"HC","msg":"HC must be exactly 1 (1 VCODE = 1 manpower slot)"}]'::jsonb;
      END IF;
    END IF;

    -- Invariant 1 (ADR-002): VCODE must exist in Plantilla (stores / plantilla_slots)
    IF v_vcode IS NOT NULL THEN
      IF NOT public.fn_assert_vcode_exists_in_plantilla(v_vcode) THEN
        v_errs := v_errs || jsonb_build_array(jsonb_build_object(
          'field', 'VCODE',
          'msg', format('VCODE "%s" does not exist in Plantilla — Plantilla baseline import is the primary upstream origin for stores and slots (ADR-002 Invariant 1)', v_vcode)
        ));
      END IF;
    END IF;

    -- Duplicate VCODE within upload
    IF v_vcode IS NOT NULL THEN
      IF v_vcode = ANY(v_seen_vcodes) THEN
        v_errs := v_errs || '[{"field":"VCODE","msg":"duplicate VCODE in upload — each VCODE must appear exactly once"}]'::jsonb;
        v_dup_vcode := v_dup_vcode + 1;
      ELSE
        v_seen_vcodes := array_append(v_seen_vcodes, v_vcode);
      END IF;
    END IF;

    -- Status determination
    IF jsonb_array_length(v_errs) > 0 THEN
      v_status := 'blocked';
    ELSIF jsonb_array_length(v_flags) > 0 THEN
      v_status := 'flagged';
    ELSE
      v_status := 'valid';
    END IF;

    INSERT INTO public.vacancy_import_rows (
      batch_id, row_number, raw_data,
      vcode, group_name, chain, account_name, store_name, position,
      hc_raw, employment_type, request_type_raw, request_type_norm,
      vacant_date_raw, province, city, target_fill_date_raw, hrco, contact_number,
      with_penalty_raw, with_penalty_norm,
      applicant_last_name, applicant_first_name, applicant_middle_name,
      applicant_status, applicant_source,
      migration_source, migration_notes,
      derived_tab, validation_status, validation_errors, validation_flags,
      is_existing_vcode
    ) VALUES (
      v_batch_id, v_idx, v_row,
      v_vcode, v_csv_group, v_chain, v_csv_acct, v_store_nm, v_position,
      v_hc_raw, v_emp_type, v_req_raw, v_req_norm,
      v_vacant_raw, v_prov, v_city, v_tfd_raw, v_hrco, v_contact,
      v_pen_raw, v_pen_norm,
      v_app_last, v_app_first, v_app_mid,
      v_app_status, v_app_source,
      v_mig_source, v_mig_notes,
      'open', v_status, v_errs, v_flags,
      v_is_existing
    );

    CASE v_status
      WHEN 'valid'   THEN v_valid   := v_valid   + 1;
      WHEN 'flagged' THEN v_flagged := v_flagged + 1;
      WHEN 'skipped' THEN v_skipped := v_skipped + 1;
      WHEN 'blocked' THEN v_blocked := v_blocked + 1;
      ELSE NULL;
    END CASE;
  END LOOP;

  SELECT COALESCE(jsonb_object_agg(field_name, cnt), '{}'::jsonb) INTO v_summary
    FROM (
      SELECT (e.value->>'field') AS field_name, count(*) AS cnt
        FROM public.vacancy_import_rows r
        CROSS JOIN LATERAL jsonb_array_elements(r.validation_errors) AS e(value)
       WHERE r.batch_id = v_batch_id
       GROUP BY 1
    ) s;

  v_final := CASE
    WHEN v_blocked > 0             THEN 'validation_failed'
    WHEN (v_valid + v_flagged) = 0 THEN 'validation_failed'
    ELSE                               'pending_approval'
  END;

  UPDATE public.vacancy_import_batches
     SET total_rows                    = v_total,
         valid_rows                    = v_valid,
         flagged_rows                  = v_flagged,
         skipped_rows                  = v_skipped,
         blocked_rows                  = v_blocked,
         open_count                    = v_open,
         pipeline_count                = v_pipeline,
         duplicate_vcode_count         = v_dup_vcode,
         existing_vcode_count          = v_exist_vcode,
         archived_vcode_count          = v_archived_vcode,
         context_mismatch_count        = v_ctx_mismatch,
         cross_account_applicant_count = v_cross_acct,
         error_summary                 = v_summary,
         status                        = v_final,
         updated_at                    = now()
   WHERE id = v_batch_id;

  RETURN jsonb_build_object(
    'batch_id',                        v_batch_id,
    'status',                          v_final,
    'total_rows',                      v_total,
    'valid_rows',                      v_valid,
    'flagged_rows',                    v_flagged,
    'skipped_rows',                    v_skipped,
    'blocked_rows',                    v_blocked,
    'open_count',                      v_open,
    'pipeline_count',                  v_pipeline,
    'duplicate_vcode_count',           v_dup_vcode,
    'existing_vcode_count',            v_exist_vcode,
    'archived_vcode_count',            v_archived_vcode,
    'context_mismatch_count',          v_ctx_mismatch,
    'cross_account_applicant_count',   v_cross_acct,
    'error_summary',                   v_summary
  );
END$function$;

-- update_deployed_employee_id(p_hr_emploc_id uuid, p_new_employee_no text, p_reason text)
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

  v_old_id := v_emp.employee_no;

  -- Ecosystem uniqueness check (excluding current record)
  v_check := public.check_ecosystem_employee_id_unique(v_clean_id, p_hr_emploc_id);
  IF (v_check->>'is_unique')::boolean = false THEN
    RAISE EXCEPTION '%', (v_check->>'message') USING ERRCODE = '23505';
  END IF;

  -- Update hr_emploc
  UPDATE public.hr_emploc
  SET employee_no = v_clean_id,
      emploc_no   = v_clean_id,
      updated_at  = now(),
      updated_by  = v_actor_profile_id
  WHERE id = p_hr_emploc_id;

  -- Update plantilla row
  UPDATE public.plantilla
  SET employee_no = v_clean_id,
      emploc_no   = v_clean_id,
      updated_at  = now(),
      updated_by  = v_actor_profile_id
  WHERE hr_emploc_id = p_hr_emploc_id
     OR (v_old_id IS NOT NULL AND employee_no = v_old_id);

  -- Log Activity History Trail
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

-- Drop 10 stale PROD-only functions
DROP FUNCTION IF EXISTS public._assign_hr_emploc_number_core(uuid, text);
DROP FUNCTION IF EXISTS public.close_pool_slot_review(uuid, text);
DROP FUNCTION IF EXISTS public.fn_wf_account_in_scope(uuid);
DROP FUNCTION IF EXISTS public.fn_workforce_conversion_analytics(uuid, date, date);
DROP FUNCTION IF EXISTS public.fn_workforce_coverage_demand_analytics(uuid, date, date);
DROP FUNCTION IF EXISTS public.fn_workforce_deployment_analytics(uuid, date, date);
DROP FUNCTION IF EXISTS public.fn_workforce_executive_summary(uuid);
DROP FUNCTION IF EXISTS public.fn_workforce_health_summary(uuid);
DROP FUNCTION IF EXISTS public.fn_workforce_slot_review_analytics(uuid);
DROP FUNCTION IF EXISTS public.get_amr_source_applicant_pending_requests(uuid[]);

-- Data backfill (idempotent)
-- 1. Account THREE: link slot_id and clear pipeline for Moved-to-Plantilla hr_emploc rows
UPDATE public.hr_emploc
SET slot_id = COALESCE(slot_id, 'b677f5ed-d6dc-401f-9680-7d33971617dd'::uuid),
    deleted_at = COALESCE(deleted_at, NOW())
WHERE id = 'b6e621a2-178a-4336-a079-2cb48ab8c2e0'::uuid
  AND applicant_id = '9b30d67d-6862-4c61-bebb-690a9f53e9d0'::uuid
  AND (slot_id IS NULL OR deleted_at IS NULL);

UPDATE public.hr_emploc
SET slot_id = COALESCE(slot_id, '29132673-36f5-406c-8ac1-8e5fb0be0463'::uuid),
    deleted_at = COALESCE(deleted_at, NOW())
WHERE id = '54cb489e-0411-4468-b942-843c0d5e58dc'::uuid
  AND applicant_id = '3c1418c6-3733-40e6-8123-13b42d39d96f'::uuid
  AND (slot_id IS NULL OR deleted_at IS NULL);

-- 2. VCDG2_0002 (account b10d3280-b051-4780-866d-a8ebcf4882cb): archive applicant and close vacancy
UPDATE public.applicants
SET is_archived = true
WHERE id = '4e42ffbf-d1fa-440d-bd15-02b2e0719353'::uuid
  AND is_archived = false;

UPDATE public.vacancies
SET status = 'Closed'
WHERE id = '9481ebeb-cb83-4ed3-b9a0-ebf8f864901d'::uuid
  AND status = 'Open';

-- Explicit REVOKE/GRANT for SECURITY DEFINER RPCs
REVOKE ALL ON FUNCTION public._import_actor_can_request_rollback() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._import_actor_can_request_rollback() TO authenticated;
REVOKE ALL ON FUNCTION public._review_coverage_request_phase3(p_coverage_request_id uuid, p_decision request_status, p_reviewer_remarks text, p_rejection_reason text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._review_coverage_request_phase3(p_coverage_request_id uuid, p_decision request_status, p_reviewer_remarks text, p_rejection_reason text) TO authenticated;
REVOKE ALL ON FUNCTION public.add_store_import_rows(p_batch_id uuid, p_rows jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_store_import_rows(p_batch_id uuid, p_rows jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_vacancy_import_rollback(p_batch_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_vacancy_import_rollback(p_batch_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.approve_vacancy_request(p_vacancy_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_vacancy_request(p_vacancy_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.assign_applicant_to_vacancy(p_vacancy_id uuid, p_applicant_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_applicant_to_vacancy(p_vacancy_id uuid, p_applicant_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.can_assign_pending_hr_emploc() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_assign_pending_hr_emploc() TO authenticated;
REVOKE ALL ON FUNCTION public.can_tag_or_review_hr_emploc() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_tag_or_review_hr_emploc() TO authenticated;
REVOKE ALL ON FUNCTION public.close_vacancy_request(p_vacancy_id uuid, p_reason text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_vacancy_request(p_vacancy_id uuid, p_reason text) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_backfill_vacancy_source_from_request(p_request_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_backfill_vacancy_source_from_request(p_request_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_can_mutate_coverage_request() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_can_mutate_coverage_request() TO authenticated;
REVOKE ALL ON FUNCTION public.fn_can_review_coverage_request(p_coverage_request_id uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fn_cencom_weekly_delta(p_reference_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cencom_weekly_delta(p_reference_date date) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_generate_cencom_weekly_snapshot(p_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_generate_cencom_weekly_snapshot(p_date date) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_get_permission_matrix(p_role_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_permission_matrix(p_role_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.fn_reopen_vacancy_on_slot_open() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reopen_vacancy_on_slot_open() TO authenticated;
REVOKE ALL ON FUNCTION public.fn_trg_store_closure_cascade_vacancies() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_trg_store_closure_cascade_vacancies() TO authenticated;
REVOKE ALL ON FUNCTION public.get_correction_timeline(p_correction_request_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_correction_timeline(p_correction_request_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.get_reliever_request_conflict(p_employee_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_reliever_request_conflict(p_employee_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.get_store_import_template_csv() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_store_import_template_csv() TO authenticated;
REVOKE ALL ON FUNCTION public.mark_vacancy_filled(p_vacancy_id uuid, p_applicant_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_vacancy_filled(p_vacancy_id uuid, p_applicant_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.move_to_plantilla(p_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_to_plantilla(p_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.resolve_audit_actor_id(p_input_user_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_audit_actor_id(p_input_user_id uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.submit_vacancy_import(p_file_name text, p_group_id uuid, p_account_id uuid, p_rows jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_vacancy_import(p_file_name text, p_group_id uuid, p_account_id uuid, p_rows jsonb) TO authenticated;
REVOKE ALL ON FUNCTION public.update_deployed_employee_id(p_hr_emploc_id uuid, p_new_employee_no text, p_reason text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_deployed_employee_id(p_hr_emploc_id uuid, p_new_employee_no text, p_reason text) TO authenticated;
