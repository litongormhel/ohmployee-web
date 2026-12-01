-- ============================================================================
-- Migration: 20262701000013_fix_expire_temp_overrides_trigger.sql
-- Description:
--   Fixes the bug where expire_temp_overrides() fails because the trigger
--   trg_validate_temp_override() calls i_have_full_access() which requires
--   a valid user profile, but expire_temp_overrides() runs without one.
--
--   The trigger now checks if auth.uid() IS NULL (system context) and skips
--   validation in that case, allowing expire_temp_overrides() to work.
-- ============================================================================

BEGIN;

-- Drop and recreate the trigger function with system-context support
CREATE OR REPLACE FUNCTION public.trg_validate_temp_override()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_my_level     int;
  v_target_level int;
  v_is_system    boolean := (auth.uid() IS NULL);
BEGIN
  -- System context (e.g., expire_temp_overrides, expire_acting_sessions):
  -- Skip validation when auth.uid() is NULL
  IF v_is_system THEN
    RETURN NEW;
  END IF;

  -- Cannot grant override to yourself
  IF NEW.user_id = public.get_my_profile_id() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Cannot grant a permission override to yourself.';
  END IF;

  -- Only Super Admin or Head Admin can grant/modify temp permission overrides
  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin or Head Admin can grant permission overrides.';
  END IF;

  -- Caller must outrank the target user (HA cannot grant to another HA or SA)
  v_my_level := public.get_my_role_level();
  SELECT r.role_level
    INTO v_target_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = NEW.user_id;

  IF v_target_level IS NOT NULL AND v_target_level >= v_my_level THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Cannot grant permission override to a user at or above your role level.';
  END IF;

  -- Expiry cap: maximum 30 days from now
  IF NEW.expires_at > NOW() + INTERVAL '30 days' THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: Override expiry cannot exceed 30 days from now.';
  END IF;

  RETURN NEW;
END;
$$;

COMMIT;
