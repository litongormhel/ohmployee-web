-- Migration: 20262701000101_create_fn_update_user_last_login.sql
-- Purpose:
--   Create RPC function to update user last_login timestamp in users_profile

CREATE OR REPLACE FUNCTION public.fn_update_user_last_login(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.users_profile
  SET last_login = now()
  WHERE auth_user_id = p_user_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.fn_update_user_last_login(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.fn_update_user_last_login(uuid) FROM PUBLIC, anon;