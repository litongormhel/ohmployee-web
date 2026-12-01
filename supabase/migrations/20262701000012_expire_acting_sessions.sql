-- ============================================================================
-- Migration: 20262701000012_expire_acting_sessions.sql
-- Description:
--   Adds expire_acting_sessions() function and schedules it via pg_cron.
--   This function deactivates acting_sessions where expires_at < NOW() AND is_active = true.
--   Fixes the security bug where expired permission overrides grant continued access.
-- ============================================================================

BEGIN;

-- Create expire_acting_sessions() function (pattern matches expire_temp_overrides)
CREATE OR REPLACE FUNCTION public.expire_acting_sessions()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.acting_sessions
  SET is_active = false,
      ended_at = NOW()
  WHERE is_active = true
    AND expires_at < NOW();
END;
$$;

-- Grant execute to service_role (for pg_cron and remote_tasks)
GRANT EXECUTE ON FUNCTION public.expire_acting_sessions() TO service_role, authenticated;

COMMENT ON FUNCTION public.expire_acting_sessions() IS
  'Deactivates acting_sessions where expires_at < NOW(). Called by pg_cron every 5 minutes.';

-- Register pg_cron job (if pg_cron is enabled)
-- Runs every 5 minutes to clean up expired sessions
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    -- Remove existing job if any (for idempotency)
    BEGIN
      PERFORM cron.unschedule('expire-acting-sessions');
    EXCEPTION
      WHEN OTHERS THEN
        -- Job may not exist, ignore
        NULL;
    END;

    -- Schedule new job: every 5 minutes
    PERFORM cron.schedule(
      'expire-acting-sessions',
      '*/5 * * * *',
      'SELECT expire_acting_sessions()'
    );
  END IF;
END $$;

COMMIT;
