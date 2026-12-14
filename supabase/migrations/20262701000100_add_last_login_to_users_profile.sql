-- Migration: 20262701000100_add_last_login_to_users_profile.sql
-- Purpose:
--   Add last_login column to users_profile table to track user login times
--   independently from Supabase auth.users.last_sign_in_at

ALTER TABLE public.users_profile
ADD COLUMN last_login timestamptz;

COMMENT ON COLUMN public.users_profile.last_login IS
'Timestamp of user''s last successful login. Updated via login trigger or admin action.';

-- Update existing records with auth.users last_sign_in_at where available
UPDATE public.users_profile up
SET last_login = au.last_sign_in_at
FROM auth.users au
WHERE up.auth_user_id = au.id
  AND up.last_login IS NULL
  AND au.last_sign_in_at IS NOT NULL;