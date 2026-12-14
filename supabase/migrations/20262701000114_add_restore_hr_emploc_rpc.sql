-- Add restore_hr_emploc_record RPC for Head Admin (role_level >= 70) and Super Admin
-- Enforces mandatory p_reason and 60-second cooldown, logs to audit_logs

CREATE OR REPLACE FUNCTION public.restore_hr_emploc_record(
  p_hr_emploc_id uuid,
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
  WHERE id = p_hr_emploc_id AND COALESCE(is_deleted, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Record not found or already deleted' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_record.is_archived, false) = false THEN
    RAISE EXCEPTION 'Record is not currently archived' USING ERRCODE = '23505';
  END IF;

  IF v_record.archived_at IS NOT NULL AND v_record.archived_at > (now() - interval '60 seconds') THEN
    RAISE EXCEPTION 'Restore blocked: Cooldown active. Please wait at least 60 seconds after archiving before restoring.' USING ERRCODE = '22000';
  END IF;

  v_snapshot := to_jsonb(v_record);

  UPDATE public.hr_emploc
  SET is_archived = false,
      archived_at = NULL,
      archived_by = NULL,
      archive_reason = NULL,
      restored_at = now(),
      restored_by = v_caller_id,
      updated_at = now(),
      updated_by = v_caller_id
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
    jsonb_build_object('is_archived', false, 'restored_at', now(), 'restored_by', v_caller_id),
    jsonb_build_object('reason', trim(p_reason), 'source', 'restore_hr_emploc_record')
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
