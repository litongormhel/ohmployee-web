-- Fix: Update restore_hr_emploc_record to:
-- 1. Use valid hr_emploc columns (remove non-existent is_deleted, archived_by, archive_reason, restored_at, restored_by).
-- 2. Block restore if the original slot (coverage_slot_id or slot_id) is no longer 'open' or is already occupied.
-- 3. Re-claim the open slot ('open' -> 'hr_processing') and clear deleted_at/is_archived/archived_at.

CREATE OR REPLACE FUNCTION public.restore_hr_emploc_record(
  p_hr_emploc_id uuid,
  p_reason       text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id uuid;
  v_record    record;
  v_slot      record;
  v_snapshot  jsonb;
BEGIN
  IF NOT (public.is_super_admin() OR public.get_my_role_level() >= 70) THEN
    RAISE EXCEPTION 'Access Denied: Head Admin or Super Admin only' USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR trim(p_reason) = '' THEN
    RAISE EXCEPTION 'Reason for restoration is required' USING ERRCODE = '22000';
  END IF;

  v_caller_id := public.get_current_profile_id();

  SELECT * INTO v_record
  FROM public.hr_emploc
  WHERE id = p_hr_emploc_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_record.is_archived, false) = false THEN
    RAISE EXCEPTION 'Record is not currently archived' USING ERRCODE = '23505';
  END IF;

  IF v_record.archived_at IS NOT NULL AND v_record.archived_at > (now() - interval '60 seconds') THEN
    RAISE EXCEPTION 'Restore blocked: Cooldown active. Please wait at least 60 seconds after archiving before restoring.' USING ERRCODE = '22000';
  END IF;

  -- Slot-conflict guard & re-claim
  IF v_record.coverage_slot_id IS NOT NULL THEN
    SELECT * INTO v_slot
    FROM public.coverage_slots
    WHERE id = v_record.coverage_slot_id
    FOR UPDATE;

    IF NOT FOUND OR v_slot.status <> 'open' OR EXISTS (
      SELECT 1 FROM public.hr_emploc h
      WHERE h.coverage_slot_id = v_record.coverage_slot_id
        AND h.id <> p_hr_emploc_id
        AND h.deleted_at IS NULL
        AND COALESCE(h.is_archived, false) = false
    ) THEN
      RAISE EXCEPTION 'Restore blocked: The coverage slot is no longer open or is already occupied by another candidate.'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.coverage_slots
    SET status       = 'hr_processing',
        hr_emploc_id = p_hr_emploc_id,
        updated_at   = now()
    WHERE id = v_record.coverage_slot_id;
  ELSIF v_record.slot_id IS NOT NULL THEN
    SELECT * INTO v_slot
    FROM public.plantilla_slots
    WHERE id = v_record.slot_id
    FOR UPDATE;

    IF NOT FOUND OR v_slot.status <> 'open' OR EXISTS (
      SELECT 1 FROM public.hr_emploc h
      WHERE h.slot_id = v_record.slot_id
        AND h.id <> p_hr_emploc_id
        AND h.deleted_at IS NULL
        AND COALESCE(h.is_archived, false) = false
    ) THEN
      RAISE EXCEPTION 'Restore blocked: The store slot is no longer open or is already occupied by another candidate.'
        USING ERRCODE = 'P0001';
    END IF;

    UPDATE public.plantilla_slots
    SET status       = 'hr_processing',
        hr_emploc_id = p_hr_emploc_id,
        updated_at   = now()
    WHERE id = v_record.slot_id;
  END IF;

  v_snapshot := to_jsonb(v_record);

  UPDATE public.hr_emploc
  SET is_archived = false,
      archived_at = NULL,
      deleted_at  = NULL,
      updated_at  = now(),
      updated_by  = v_caller_id
  WHERE id = p_hr_emploc_id;

  INSERT INTO public.audit_logs (
    actor_id,
    action,
    entity_type,
    entity_id,
    old_values,
    new_values,
    metadata
  ) VALUES (
    v_caller_id,
    'RESTORE_ARCHIVED_HR_EMPLOC',
    'hr_emploc',
    p_hr_emploc_id::text,
    v_snapshot,
    jsonb_build_object('is_archived', false, 'deleted_at', NULL, 'restored_at', now(), 'restored_by', v_caller_id),
    jsonb_build_object(
      'reason', trim(p_reason),
      'source', 'restore_hr_emploc_record',
      'slot_id', v_record.slot_id,
      'coverage_slot_id', v_record.coverage_slot_id
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'id', p_hr_emploc_id,
    'restored_at', now()
  );
END;
$$;

REVOKE ALL ON FUNCTION public.restore_hr_emploc_record(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_hr_emploc_record(uuid, text) TO authenticated;
