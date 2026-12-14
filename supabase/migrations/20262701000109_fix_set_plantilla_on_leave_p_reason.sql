-- Fix: Ensure public.set_plantilla_on_leave(p_plantilla_id uuid, p_reason text DEFAULT NULL)
-- is deployed as a forward migration (replacing the legacy 1-arg signature on Prod)
-- and reload PostgREST schema cache.

DROP FUNCTION IF EXISTS public.set_plantilla_on_leave(uuid);

CREATE OR REPLACE FUNCTION public.set_plantilla_on_leave(
  p_plantilla_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_row    public.plantilla;
  v_actor  uuid := public.get_current_profile_id();
BEGIN
  -- RBAC guard: Only Super Admin (super_admin/owner) or Ops roles allowed.
  -- Head Admin (head_admin) is NOT permitted to update employment status.
  IF NOT (
    (public.get_my_role() IN ('super_admin', 'owner') OR public.i_am_ops())
  ) THEN
    RAISE EXCEPTION 'forbidden: Super Admin or Ops role required for employment status update'
      USING ERRCODE = '42501';
  END IF;

  -- Validate that leave reason is provided when setting status to On Leave
  IF p_reason IS NULL THEN
    RAISE EXCEPTION 'leave reason is required when setting status to On Leave'
      USING ERRCODE = '42501';
  END IF;

  -- Lock and fetch the plantilla row
  SELECT * INTO v_row
    FROM public.plantilla
   WHERE id = p_plantilla_id
     AND COALESCE(is_deleted, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plantilla record not found: %', p_plantilla_id;
  END IF;

  -- Scope guard for non-admin callers
  IF NOT public.i_have_full_access()
     AND NOT (v_row.account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'forbidden: account out of scope' USING ERRCODE = '42501';
  END IF;

  -- Employee must be Active to go On Leave
  IF v_row.status <> 'Active' THEN
    RAISE EXCEPTION 'employee is not Active (current status: %)', v_row.status;
  END IF;

  -- Update status and store leave reason in remarks
  UPDATE public.plantilla
  SET status     = 'On Leave',
      remarks    = p_reason,
      updated_by = auth.uid(),
      updated_at = NOW()
  WHERE id = p_plantilla_id
  RETURNING * INTO v_row;

  RETURN jsonb_build_object(
    'plantilla_id', v_row.id,
    'status',       v_row.status,
    'employee_no',  v_row.employee_no
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_plantilla_on_leave(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_plantilla_on_leave(uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
