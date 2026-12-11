-- Fix dormant user notification role hierarchy:
-- Data Team (SA, HA, Encoder / Super Admin, Head Admin, Data Encoder) should notify HA & SA, not OM.
-- Ops / other roles continue notifying OM, SA, HA, Encoder.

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
  v_recipient_roles text[];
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

  IF v_target_role IN ('SA', 'HA', 'Encoder', 'Super Admin', 'Head Admin', 'Data Encoder') THEN
    v_recipient_roles := ARRAY['HA', 'SA'];
  ELSE
    v_recipient_roles := ARRAY['OM', 'SA', 'HA', 'Encoder'];
  END IF;

  FOREACH v_role IN ARRAY v_recipient_roles LOOP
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
