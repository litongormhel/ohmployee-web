-- ============================================================================
-- Migration: 20262701000076_add_dormant_user_last_login_and_notify_om.sql
-- Purpose:
--   1. Expose auth.users.last_sign_in_at safely to SA/HA via get_users_last_login().
--   2. Add 1-time dormant account notification RPC notify_om_dormant_user()
--      targeting OM, SA, and Data Team (HA, Encoder) with permanent deduplication
--      on (reference_type = 'dormant_account_alert', reference_id = target_user_id).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.get_users_last_login()
RETURNS TABLE (
  user_id uuid,
  last_sign_in_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF NOT (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Super Admin', 'Head Admin')
    )
  ) THEN
    RAISE EXCEPTION 'Access denied: SA or HA role required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    au.id AS user_id,
    au.last_sign_in_at
  FROM auth.users au;
END;
$$;

REVOKE ALL ON FUNCTION public.get_users_last_login() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_users_last_login() TO authenticated;

CREATE OR REPLACE FUNCTION public.notify_om_dormant_user(
  p_target_user_id uuid,
  p_days integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_target_name text;
  v_target_role text;
  v_last_sign_in timestamptz;
  v_days_inactive integer;
  v_role text;
BEGIN
  IF NOT (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Super Admin', 'Head Admin')
    )
  ) THEN
    RAISE EXCEPTION 'Access denied: SA or HA role required' USING ERRCODE = '42501';
  END IF;

  -- 1-time notification only per target user
  IF EXISTS (
    SELECT 1
    FROM public.notifications n
    WHERE n.reference_type = 'dormant_account_alert'
      AND n.reference_id = p_target_user_id::text
  ) THEN
    RETURN jsonb_build_object(
      'sent', false,
      'already_notified', true
    );
  END IF;

  SELECT
    COALESCE(NULLIF(trim(up.full_name), ''), up.email, 'Unknown User'),
    COALESCE(r.role_name, 'User'),
    au.last_sign_in_at
  INTO v_target_name, v_target_role, v_last_sign_in
  FROM public.users_profile up
  LEFT JOIN public.roles r ON r.id = up.role_id
  LEFT JOIN auth.users au ON au.id = up.id
  WHERE up.id = p_target_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = 'P0002';
  END IF;

  v_days_inactive := CASE
    WHEN v_last_sign_in IS NULL THEN GREATEST(COALESCE(p_days, 15), 15)
    ELSE GREATEST(EXTRACT(DAY FROM (now() - v_last_sign_in))::integer, 0)
  END;

  FOREACH v_role IN ARRAY ARRAY['OM', 'SA', 'HA', 'Encoder'] LOOP
    INSERT INTO public.notifications (
      recipient_role,
      title,
      message,
      reference_type,
      reference_id,
      deep_link_route
    ) VALUES (
      v_role,
      format('Dormant Account Alert: %s', v_target_name),
      format(
        '%s (%s) has not logged in for %s+ days. Please verify if still active or request deactivation.',
        v_target_name,
        v_target_role,
        v_days_inactive
      ),
      'dormant_account_alert',
      p_target_user_id::text,
      '/users'
    );
  END LOOP;

  RETURN jsonb_build_object(
    'sent', true,
    'already_notified', false,
    'target_user_id', p_target_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.notify_om_dormant_user(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notify_om_dormant_user(uuid, integer) TO authenticated;
