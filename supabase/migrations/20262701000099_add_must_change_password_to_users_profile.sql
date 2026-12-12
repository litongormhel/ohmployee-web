-- Add must_change_password flag to users_profile for admin-created temporary passwords
-- and provide dedicated RPCs to check and clear the flag for the authenticated user.

ALTER TABLE public.users_profile
  ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.get_my_must_change_password()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (
      SELECT up.must_change_password
      FROM public.users_profile up
      WHERE up.auth_user_id = auth.uid()
      ORDER BY up.created_at DESC
      LIMIT 1
    ),
    FALSE
  );
$$;

REVOKE ALL ON FUNCTION public.get_my_must_change_password() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_my_must_change_password() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_my_must_change_password() TO authenticated;

CREATE OR REPLACE FUNCTION public.clear_must_change_password()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthenticated' USING ERRCODE = '28000';
  END IF;

  UPDATE public.users_profile
  SET must_change_password = FALSE,
      updated_at = NOW()
  WHERE auth_user_id = v_uid
    AND must_change_password = TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_must_change_password() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.clear_must_change_password() FROM anon;
GRANT EXECUTE ON FUNCTION public.clear_must_change_password() TO authenticated;
