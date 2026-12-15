-- Add slot-conflict guard & re-claim logic to restore_plantilla_record
-- when restoring an active/deployed Plantilla record with a slot_id.

CREATE OR REPLACE FUNCTION public.restore_plantilla_record(p_plantilla_id uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id uuid;
  v_record record;
  v_slot record;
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

  -- 7-day maximum restore window
  IF v_record.archived_at IS NOT NULL AND v_record.archived_at < (now() - interval '7 days') THEN
    RAISE EXCEPTION 'Restore blocked: Records archived for more than 7 days can no longer be restored.' USING ERRCODE = 'P0001';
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

  -- Validation C: Slot-conflict guard & re-claim for active/deployed Plantilla records
  IF v_record.slot_id IS NOT NULL AND v_record.status = ANY(ARRAY['Active', 'Pending Deactivation', 'On Leave']) THEN
    SELECT * INTO v_slot
    FROM public.plantilla_slots
    WHERE id = v_record.slot_id
    FOR UPDATE;

    IF NOT FOUND OR v_slot.status <> 'open' OR EXISTS (
      SELECT 1 FROM public.plantilla p
      WHERE p.slot_id = v_record.slot_id
        AND p.id <> p_plantilla_id
        AND COALESCE(p.is_deleted, false) = false
        AND COALESCE(p.is_archived, false) = false
        AND p.status = ANY(ARRAY['Active', 'Pending Deactivation', 'On Leave'])
    ) THEN
      RAISE EXCEPTION 'Restore blocked: The store slot is no longer open or is already occupied by another employee.'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.plantilla_slots
    SET status       = 'filled',
        plantilla_id = p_plantilla_id,
        updated_at   = now()
    WHERE id = v_record.slot_id;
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
$function$;

REVOKE ALL ON FUNCTION public.restore_plantilla_record(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_plantilla_record(uuid, text) TO authenticated;
