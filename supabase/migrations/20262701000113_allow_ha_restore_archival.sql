-- Allow Head Admin (role_level >= 70) + Super Admin to restore archived/deleted records and rollback archive batches
-- Mandatory p_reason validation remains enforced

CREATE OR REPLACE FUNCTION public.restore_plantilla_record(
  p_plantilla_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id uuid;
  v_record record;
  v_snapshot jsonb;
  v_conflict_id uuid;
BEGIN
  -- Super Admin check
  IF NOT (public.is_super_admin() OR public.get_my_role_level() >= 70) THEN
    RAISE EXCEPTION 'Access Denied: Head Admin or Super Admin only' USING ERRCODE = '42501';
  END IF;

  -- Validate reason
  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason for restoration is required' USING ERRCODE = '22000';
  END IF;

  v_caller_id := public.get_current_profile_id();

  -- Get and lock record
  SELECT * INTO v_record
  FROM public.plantilla
  WHERE id = p_plantilla_id AND is_deleted = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found or already deleted' USING ERRCODE = 'P0002';
  END IF;

  IF v_record.is_archived = false THEN
    RAISE EXCEPTION 'Record is not currently archived' USING ERRCODE = '23505';
  END IF;

  -- Cooldown Validation: Block if archived within last 60 seconds
  IF v_record.archived_at IS NOT NULL AND v_record.archived_at > (now() - interval '60 seconds') THEN
    RAISE EXCEPTION 'Restore blocked: Cooldown active. Please wait at least 60 seconds after archiving before restoring.' USING ERRCODE = '22000';
  END IF;

  -- Parent Integrity Validation: Reject if store, position, or account are inactive or deleted
  IF v_record.store_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_record.store_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Store % is inactive or deleted', v_record.store_id USING ERRCODE = '23503';
    END IF;
  END IF;

  IF v_record.position_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.positions WHERE id = v_record.position_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Position % is inactive or deleted', v_record.position_id USING ERRCODE = '23503';
    END IF;
  END IF;

  IF v_record.account_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_record.account_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Account % is inactive or deleted', v_record.account_id USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Validation A: Active employee number conflict (uq_plantilla_employee_no_active)
  IF v_record.employee_no IS NOT NULL AND v_record.status = ANY(ARRAY['Active', 'Pending Deactivation', 'On Leave']) THEN
    SELECT id INTO v_conflict_id
    FROM public.plantilla
    WHERE employee_no = v_record.employee_no
      AND is_deleted = false
      AND is_archived = false
      AND status = ANY(ARRAY['Active', 'Pending Deactivation', 'On Leave'])
      AND id <> p_plantilla_id
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
      RAISE EXCEPTION 'Conflict: Employee Number % is already active on record %', v_record.employee_no, v_conflict_id USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Validation B: Active hr_emploc_id conflict (uq_plantilla_hr_emploc_active)
  IF v_record.hr_emploc_id IS NOT NULL THEN
    SELECT id INTO v_conflict_id
    FROM public.plantilla
    WHERE hr_emploc_id = v_record.hr_emploc_id
      AND is_deleted = false
      AND is_archived = false
      AND id <> p_plantilla_id
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
      RAISE EXCEPTION 'Conflict: Emploc deployment record % is already active on plantilla record %', v_record.hr_emploc_id, v_conflict_id USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Create snapshot
  v_snapshot := to_jsonb(v_record);

  -- Update Plantilla record to restore
  UPDATE public.plantilla
  SET is_archived = false,
      restored_at = now(),
      restored_by = v_caller_id,
      archived_at = null,
      archived_by = null,
      archive_reason = null,
      updated_at = now(),
      updated_by = v_caller_id
  WHERE id = p_plantilla_id;

  -- Insert audit log
  INSERT INTO public.archival_audit_logs (
    module,
    record_id,
    action_type,
    restored_by,
    reason,
    payload_snapshot
  ) VALUES (
    'plantilla',
    p_plantilla_id,
    'restore',
    v_caller_id,
    p_reason,
    v_snapshot
  );

  RETURN jsonb_build_object(
    'success', true,
    'plantilla_id', p_plantilla_id,
    'restored_at', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.restore_vacancy_record(
  p_vacancy_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id uuid;
  v_record record;
  v_snapshot jsonb;
  v_conflict_id uuid;
  v_target_status text;
BEGIN
  -- Super Admin check
  IF NOT (public.is_super_admin() OR public.get_my_role_level() >= 70) THEN
    RAISE EXCEPTION 'Access Denied: Head Admin or Super Admin only' USING ERRCODE = '42501';
  END IF;

  -- Validate reason
  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason for restoration is required' USING ERRCODE = '22000';
  END IF;

  v_caller_id := public.get_current_profile_id();

  -- Get and lock record
  SELECT * INTO v_record
  FROM public.vacancies
  WHERE id = p_vacancy_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found or already deleted' USING ERRCODE = 'P0002';
  END IF;

  IF v_record.is_archived = false THEN
    RAISE EXCEPTION 'Record is not currently archived' USING ERRCODE = '23505';
  END IF;

  -- Cooldown Validation: Block if archived within last 60 seconds
  IF v_record.archived_at IS NOT NULL AND v_record.archived_at > (now() - interval '60 seconds') THEN
    RAISE EXCEPTION 'Restore blocked: Cooldown active. Please wait at least 60 seconds after archiving before restoring.' USING ERRCODE = '22000';
  END IF;

  -- Parent Integrity Validation: Reject if store, position, or account are inactive or deleted
  IF v_record.store_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = v_record.store_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Store % is inactive or deleted', v_record.store_id USING ERRCODE = '23503';
    END IF;
  END IF;

  IF v_record.position_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.positions WHERE id = v_record.position_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Position % is inactive or deleted', v_record.position_id USING ERRCODE = '23503';
    END IF;
  END IF;

  IF v_record.account_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.accounts WHERE id = v_record.account_id AND is_active = true) THEN
      RAISE EXCEPTION 'Parent validation failed: Referenced Account % is inactive or deleted', v_record.account_id USING ERRCODE = '23503';
    END IF;
  END IF;

  -- Resolve restoration target status safely (cannot restore into 'Archived')
  v_target_status := CASE 
    WHEN v_record.pre_archived_status IS NULL OR v_record.pre_archived_status = 'Archived' THEN 'Open' 
    ELSE v_record.pre_archived_status 
  END;

  -- Validation: Slot conflict for Open vacancies (uniq_vacancies_open_per_slot)
  IF v_target_status = 'Open' AND COALESCE(v_record.source, '') IS DISTINCT FROM 'hc_request' THEN
    SELECT id INTO v_conflict_id
    FROM public.vacancies
    WHERE store_id = v_record.store_id
      AND position_id = v_record.position_id
      AND status = 'Open'
      AND COALESCE(is_archived, false) = false
      AND deleted_at IS NULL
      AND COALESCE(source, '') IS DISTINCT FROM 'hc_request'
      AND id <> p_vacancy_id
    LIMIT 1;

    IF v_conflict_id IS NOT NULL THEN
      RAISE EXCEPTION 'Conflict: There is already an active Open vacancy for this store and position slot (Vacancy ID: %)', v_conflict_id USING ERRCODE = '23505';
    END IF;
  END IF;

  -- Create snapshot
  v_snapshot := to_jsonb(v_record);

  -- Update Vacancy record to restore
  UPDATE public.vacancies
  SET is_archived = false,
      restored_at = now(),
      restored_by = v_caller_id,
      archived_at = null,
      archived_by_id = null,
      archived_by = null, -- clear legacy field
      archive_reason = null,
      pre_archived_status = null, -- clear preserved status
      status = v_target_status,
      updated_at = now(),
      updated_by = v_caller_id
  WHERE id = p_vacancy_id;

  -- Insert audit log
  INSERT INTO public.archival_audit_logs (
    module,
    record_id,
    action_type,
    restored_by,
    reason,
    payload_snapshot
  ) VALUES (
    'vacancy',
    p_vacancy_id,
    'restore',
    v_caller_id,
    p_reason,
    v_snapshot
  );

  RETURN jsonb_build_object(
    'success', true,
    'vacancy_id', p_vacancy_id,
    'restored_at', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_rollback_archive_batch(p_batch_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_batch                record;
  v_caller_id            uuid;
  v_now                  timestamptz;
  v_plantilla_count      integer := 0;
  v_vacancy_count        integer := 0;
  v_hr_emploc_count      integer := 0;
  v_slots_count          integer := 0;
  v_hc_count             integer := 0;
  v_assign_count         integer := 0;
  v_slot_review_count    integer := 0;
  v_req_item_count       integer := 0;
  v_request_count        integer := 0;
  v_coverage_count       integer := 0;
  v_pool_slot_count      integer := 0;
  v_pool_vacancy_count   integer := 0;
BEGIN
  IF NOT (public.is_super_admin() OR public.get_my_role_level() >= 70) THEN
    RAISE EXCEPTION 'Access Denied: Head Admin or Super Admin only' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR TRIM(p_reason) = '' THEN
    RAISE EXCEPTION 'rollback_reason is required and must not be empty' USING ERRCODE = '22000';
  END IF;

  SELECT * INTO v_batch
  FROM public.system_archive_batches
  WHERE archive_batch_id = p_batch_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Archive batch % not found', p_batch_id USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status = 'ROLLED_BACK' THEN
    RAISE EXCEPTION 'Archive batch has already been rolled back' USING ERRCODE = '55000';
  END IF;

  v_now := now();
  IF v_now > v_batch.rollback_deadline THEN
    UPDATE public.system_archive_batches SET status = 'EXPIRED'
    WHERE id = v_batch.id AND status = 'ACTIVE';
    RAISE EXCEPTION 'Rollback window has expired. This archive is now final.' USING ERRCODE = '55000';
  END IF;

  v_caller_id := public.get_current_profile_id();

  -- RESTORE PLANTILLA
  IF v_batch.action_type IN ('plantilla', 'qa_reset') THEN
    UPDATE public.plantilla
    SET is_archived = false, archived_at = NULL, archived_by = NULL, archive_reason = NULL,
        restored_at = v_now, restored_by = v_caller_id, qa_archive_batch_id = NULL,
        updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND is_archived = true;
    GET DIAGNOSTICS v_plantilla_count = ROW_COUNT;

    UPDATE public.plantilla_slots
    SET slot_status = 'open', closed_at = NULL, closed_by = NULL, closure_reason_code = NULL,
        qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND slot_status = 'closed' AND closure_reason_code = 'QA_RESET';
    GET DIAGNOSTICS v_slots_count = ROW_COUNT;
  END IF;

  -- RESTORE VACANCIES
  IF v_batch.action_type IN ('vacancy', 'qa_reset') THEN
    UPDATE public.vacancies
    SET is_archived = false, archived_at = NULL, archived_by_id = NULL, archived_by = NULL,
        archive_reason = NULL, status = 'Open', restored_at = v_now, restored_by = v_caller_id,
        qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND is_archived = true;
    GET DIAGNOSTICS v_vacancy_count = ROW_COUNT;

    UPDATE public.headcount_requests
    SET is_archived = false, archived_at = NULL, qa_archive_batch_id = NULL, updated_at = v_now
    WHERE qa_archive_batch_id = p_batch_id AND is_archived = true;
    GET DIAGNOSTICS v_hc_count = ROW_COUNT;
  END IF;

  -- RESTORE HR EMPLOC
  IF v_batch.action_type IN ('hr_emploc', 'qa_reset') THEN
    UPDATE public.hr_emploc
    SET deleted_at = NULL, qa_archived_at = NULL, qa_archived_by = NULL, qa_archive_reason = NULL,
        qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id;
    GET DIAGNOSTICS v_hr_emploc_count = ROW_COUNT;
  END IF;

  -- RESTORE MOSES HQ
  IF v_batch.action_type IN ('moses_hq', 'plantilla', 'qa_reset') THEN
    IF v_batch.action_type = 'moses_hq' THEN
      UPDATE public.vacancies
      SET is_archived = false, archived_at = NULL, archived_by_id = NULL, archived_by = NULL,
          archive_reason = NULL, status = 'Open', restored_at = v_now, restored_by = v_caller_id,
          qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
      WHERE qa_archive_batch_id = p_batch_id AND is_pool_vacancy = true AND is_archived = true;
      GET DIAGNOSTICS v_pool_vacancy_count = ROW_COUNT;
    END IF;

    UPDATE public.workforce_pool_slots
    SET is_active = true, deleted_at = NULL, qa_archive_batch_id = NULL,
        updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND is_active = false;
    GET DIAGNOSTICS v_pool_slot_count = ROW_COUNT;

    UPDATE public.vacancy_coverage
    SET archived_at = NULL, archived_by = NULL, qa_archive_batch_id = NULL,
        updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND archived_at IS NOT NULL;
    GET DIAGNOSTICS v_coverage_count = ROW_COUNT;

    UPDATE public.workforce_pool_requests
    SET deleted_at = NULL, qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND deleted_at IS NOT NULL;
    GET DIAGNOSTICS v_request_count = ROW_COUNT;

    UPDATE public.workforce_pool_request_items
    SET deleted_at = NULL, qa_archive_batch_id = NULL, updated_at = v_now
    WHERE qa_archive_batch_id = p_batch_id AND deleted_at IS NOT NULL;
    GET DIAGNOSTICS v_req_item_count = ROW_COUNT;

    UPDATE public.workforce_slot_reviews
    SET deleted_at = NULL, qa_archive_batch_id = NULL, updated_at = v_now
    WHERE qa_archive_batch_id = p_batch_id AND deleted_at IS NOT NULL;
    GET DIAGNOSTICS v_slot_review_count = ROW_COUNT;

    UPDATE public.workforce_assignments
    SET deleted_at = NULL, qa_archive_batch_id = NULL, updated_at = v_now, updated_by = v_caller_id
    WHERE qa_archive_batch_id = p_batch_id AND deleted_at IS NOT NULL;
    GET DIAGNOSTICS v_assign_count = ROW_COUNT;
  END IF;

  UPDATE public.system_archive_batches
  SET status = 'ROLLED_BACK', rolled_back_by = v_caller_id, rolled_back_at = v_now
  WHERE id = v_batch.id;

  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, restored_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('enterprise_archive_rollback', p_batch_id, 'qa_rollback', v_caller_id, p_reason, p_batch_id,
     jsonb_build_object(
       'archive_batch_id', p_batch_id, 'action_type', v_batch.action_type,
       'rolled_back_by', v_caller_id, 'rolled_back_at', v_now, 'reason', p_reason,
       'plantilla_restored_count', v_plantilla_count, 'slots_restored_count', v_slots_count,
       'vacancy_restored_count', v_vacancy_count, 'hc_requests_count', v_hc_count,
       'hr_emploc_restored_count', v_hr_emploc_count,
       'moses_hq_assign_restored', v_assign_count, 'moses_hq_slot_review_restored', v_slot_review_count,
       'moses_hq_req_item_restored', v_req_item_count, 'moses_hq_request_restored', v_request_count,
       'moses_hq_coverage_restored', v_coverage_count, 'moses_hq_pool_slot_restored', v_pool_slot_count,
       'moses_hq_pool_vacancy_restored', v_pool_vacancy_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id', p_batch_id,
    'plantilla_restored_count', v_plantilla_count, 'slots_restored_count', v_slots_count,
    'vacancy_restored_count', v_vacancy_count, 'hc_requests_restored_count', v_hc_count,
    'hr_emploc_restored_count', v_hr_emploc_count,
    'moses_hq_assign_restored', v_assign_count, 'moses_hq_request_restored', v_request_count,
    'moses_hq_pool_slot_restored', v_pool_slot_count, 'moses_hq_pool_vacancy_restored', v_pool_vacancy_count,
    'rolled_back_by', v_caller_id, 'rolled_back_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.restore_plantilla_record(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_plantilla_record(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.restore_vacancy_record(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_vacancy_record(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_rollback_archive_batch(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_rollback_archive_batch(uuid, text) TO authenticated;
