-- Fix: Allow Head Admin ('HA' / 'Head Admin' / 'headAdmin') to approve and reject
-- HR Emploc deletion requests in fn_approve_emploc_deletion_request and
-- fn_reject_emploc_deletion_request.

CREATE OR REPLACE FUNCTION public.fn_approve_emploc_deletion_request(
  p_request_id       uuid,
  p_reviewer_remarks text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_req        public.hr_emploc_deletion_requests;
  v_emp        public.hr_emploc;
  v_profile    public.users_profile;
  v_reviewer   text;
  v_vacancy_id uuid;
BEGIN
  IF NOT (
    public.is_super_admin()
    OR public.get_my_role() IN ('Encoder', 'HA', 'Head Admin', 'headAdmin')
  ) THEN
    RAISE EXCEPTION 'forbidden: Encoder or Admin role required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM public.hr_emploc_deletion_requests
  WHERE id = p_request_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'deletion request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status <> 'Pending' THEN
    RAISE EXCEPTION 'cannot approve: request is already %', v_req.status
      USING ERRCODE = 'P0001';
  END IF;

  -- Scope check for Encoder
  IF NOT public.is_super_admin() AND public.get_my_role() = 'Encoder' THEN
    IF NOT (v_req.account = ANY (public.get_my_allowed_accounts())) THEN
      RAISE EXCEPTION 'forbidden: deletion request is outside your assigned scope'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO v_profile FROM public.users_profile WHERE id = public.get_my_profile_id();
  v_reviewer := COALESCE(v_profile.full_name, public.get_my_full_name());

  -- Lock and validate hr_emploc lifecycle.
  -- Phase C / Phase R-C: v_emp is populated here (before the archive UPDATE below) so
  -- that v_emp.slot_id AND v_emp.coverage_slot_id are available for the exact-slot
  -- reopen in the hook. The archive UPDATE sets deleted_at on the DB row but does NOT
  -- change the local v_emp variable — its binding columns remain the pre-archive values.
  IF v_req.hr_emploc_id IS NOT NULL THEN
    SELECT * INTO v_emp FROM public.hr_emploc
    WHERE id = v_req.hr_emploc_id FOR UPDATE;

    IF v_emp.moved_to_plantilla_at IS NOT NULL THEN
      RAISE EXCEPTION 'cannot approve: employee lifecycle is already finalized in Plantilla'
        USING ERRCODE = 'P0001';
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.plantilla
      WHERE hr_emploc_id = v_req.hr_emploc_id
        AND COALESCE(is_deleted, false) = false
    ) THEN
      RAISE EXCEPTION 'cannot approve: active Plantilla record exists'
        USING ERRCODE = 'P0001';
    END IF;

    v_vacancy_id := v_emp.vacancy_id;

    -- Correction auto-close on Backout approval
    IF v_req.deletion_type = 'Backout' AND v_emp.correction_reason IS NOT NULL THEN
      INSERT INTO public.hr_emploc_deletion_activities (
        request_id, activity_type, performed_by, performed_by_user_id, remarks, snapshot
      ) VALUES (
        p_request_id,
        'Correction Auto-Cancelled',
        v_reviewer,
        public.get_my_profile_id(),
        'Correction auto-cancelled: Backout deletion approved',
        jsonb_build_object(
          'correction_reason',   v_emp.correction_reason,
          'hr_status_at_cancel', v_emp.hr_status,
          'cancelled_at',        NOW()
        )
      );
      UPDATE public.hr_emploc
      SET correction_reason = NULL,
          updated_at        = NOW()
      WHERE id = v_req.hr_emploc_id;
    END IF;

    -- Archive emploc (never hard delete — archive-first invariant).
    -- v_emp.slot_id / v_emp.coverage_slot_id are still the pre-archive values
    -- after this UPDATE.
    UPDATE public.hr_emploc
    SET deleted_at = NOW(),
        updated_at = NOW(),
        updated_by = public.get_my_profile_id()
    WHERE id = v_req.hr_emploc_id;
  END IF;

  -- Archive applicant: prefer FK, fallback to name+vcode
  IF v_emp.applicant_id IS NOT NULL THEN
    UPDATE public.applicants
    SET is_archived = true, archived_at = NOW()
    WHERE id = v_emp.applicant_id
      AND status IN ('Hired', 'For Onboarding', 'Confirmed Onboard');
  ELSE
    UPDATE public.applicants
    SET is_archived = true, archived_at = NOW()
    WHERE full_name     = v_req.applicant_name
      AND vacancy_vcode = v_req.vcode
      AND status IN ('Hired', 'For Onboarding', 'Confirmed Onboard');
  END IF;

  -- Vacancy reopen: Backout only, via vacancy_id FK (no headcount inference)
  IF v_req.deletion_type = 'Backout'
     AND COALESCE(v_req.reopen_vacancy, false)
     AND v_vacancy_id IS NOT NULL
  THEN
    UPDATE public.vacancies
    SET status     = 'Open',
        updated_at = NOW()
    WHERE id = v_vacancy_id
      AND status NOT IN ('Closed', 'Archived', 'Cancelled');
  END IF;
  -- Duplicate Record: reopen_vacancy = false on creation → no reopen here

  -- Mark Approved with immutable reviewer info
  UPDATE public.hr_emploc_deletion_requests
  SET status              = 'Approved',
      reviewed_by         = v_reviewer,
      reviewed_at         = NOW(),
      reviewer_remarks    = p_reviewer_remarks,
      approved_by_user_id = public.get_my_profile_id()
  WHERE id = p_request_id;

  -- Immutable approval snapshot
  INSERT INTO public.hr_emploc_deletion_activities (
    request_id, activity_type, performed_by, performed_by_user_id, remarks, snapshot
  ) VALUES (
    p_request_id,
    'Approved',
    v_reviewer,
    public.get_my_profile_id(),
    p_reviewer_remarks,
    jsonb_build_object(
      'snapshot_last_name',   v_req.snapshot_last_name,
      'snapshot_first_name',  v_req.snapshot_first_name,
      'vcode',                v_req.vcode,
      'snapshot_store',       v_req.snapshot_store,
      'snapshot_position',    v_req.snapshot_position,
      'reason',               v_req.reason,
      'deletion_type',        v_req.deletion_type,
      'requested_by',         v_req.requested_by,
      'approved_by',          v_reviewer,
      'approved_at',          NOW(),
      'vacancy_id_used',      v_vacancy_id,
      'vacancy_reopened',     (v_req.deletion_type = 'Backout' AND v_vacancy_id IS NOT NULL),
      'original_emploc_id',   v_req.original_emploc_id
    )
  );
  -- Trigger handle_emploc_deletion_approved fires here → notifications

  -- ── Slot hr_processing→open reopen (Backout only, routed by lineage) ──────
  IF v_req.deletion_type = 'Backout' THEN
    IF v_emp.coverage_slot_id IS NOT NULL THEN
      PERFORM public.fn_sync_coverage_slot_hr_processing_to_open(
        p_coverage_slot_id => v_emp.coverage_slot_id,
        p_hr_emploc_id     => v_req.hr_emploc_id,
        p_deletion_reason  => v_req.reason,
        p_performed_by     => public.get_my_profile_id(),
        p_source_fn        => 'fn_approve_emploc_deletion_request'
      );
    ELSE
      PERFORM public.fn_sync_slot_hr_processing_to_open(
        p_vcode           => v_req.vcode,
        p_hr_emploc_id    => v_req.hr_emploc_id,
        p_deletion_reason => v_req.reason,
        p_performed_by    => public.get_my_profile_id(),
        p_source_fn       => 'fn_approve_emploc_deletion_request',
        p_slot_id         => v_emp.slot_id   -- Phase C: exact slot; NULL → legacy path
      );
    END IF;
  END IF;

END;
$$;

CREATE OR REPLACE FUNCTION public.fn_reject_emploc_deletion_request(
  p_request_id       uuid,
  p_reviewer_remarks text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_req      public.hr_emploc_deletion_requests;
  v_profile  public.users_profile;
  v_reviewer text;
BEGIN
  IF NOT (
    public.is_super_admin()
    OR public.get_my_role() IN ('Encoder', 'HA', 'Head Admin', 'headAdmin')
  ) THEN
    RAISE EXCEPTION 'forbidden: Encoder or Admin role required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM public.hr_emploc_deletion_requests
  WHERE id = p_request_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'deletion request % not found', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status <> 'Pending' THEN
    RAISE EXCEPTION 'cannot reject: request is already %', v_req.status
      USING ERRCODE = 'P0001';
  END IF;

  IF NOT public.is_super_admin() AND public.get_my_role() = 'Encoder' THEN
    IF NOT (v_req.account = ANY (public.get_my_allowed_accounts())) THEN
      RAISE EXCEPTION 'forbidden: deletion request is outside your assigned scope'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  SELECT * INTO v_profile FROM public.users_profile WHERE id = public.get_my_profile_id();
  v_reviewer := COALESCE(v_profile.full_name, public.get_my_full_name());

  UPDATE public.hr_emploc_deletion_requests
  SET status           = 'Rejected',
      reviewed_by      = v_reviewer,
      reviewed_at      = NOW(),
      reviewer_remarks = p_reviewer_remarks
  WHERE id = p_request_id;

  -- Restore original hr_status on emploc
  IF v_req.hr_emploc_id IS NOT NULL THEN
    UPDATE public.hr_emploc
    SET hr_status  = COALESCE(v_req.original_hr_status, 'Pending'),
        updated_at = NOW(),
        updated_by = public.get_my_profile_id()
    WHERE id = v_req.hr_emploc_id AND deleted_at IS NULL;
  END IF;

  INSERT INTO public.hr_emploc_deletion_activities (
    request_id, activity_type, performed_by, performed_by_user_id, remarks, snapshot
  ) VALUES (
    p_request_id,
    'Rejected',
    v_reviewer,
    public.get_my_profile_id(),
    p_reviewer_remarks,
    jsonb_build_object(
      'snapshot_last_name',  v_req.snapshot_last_name,
      'snapshot_first_name', v_req.snapshot_first_name,
      'vcode',               v_req.vcode,
      'snapshot_store',      v_req.snapshot_store,
      'snapshot_position',   v_req.snapshot_position,
      'reason',              v_req.reason,
      'deletion_type',       v_req.deletion_type,
      'requested_by',        v_req.requested_by,
      'rejected_by',         v_reviewer,
      'rejected_at',         NOW(),
      'hr_status_restored',  COALESCE(v_req.original_hr_status, 'Pending')
    )
  );
  -- Trigger fires → rejection notification to requestor
END;
$$;

REVOKE ALL ON FUNCTION public.fn_approve_emploc_deletion_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_approve_emploc_deletion_request(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_reject_emploc_deletion_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_reject_emploc_deletion_request(uuid, text) TO authenticated;
