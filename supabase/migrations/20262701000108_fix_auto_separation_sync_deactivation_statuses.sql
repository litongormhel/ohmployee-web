-- ============================================================================
-- Migration: fix_auto_separation_sync_deactivation_statuses
-- Purpose:
--   1. Exempt deactivation workflow statuses ('Pending Deactivation',
--      'For Deactivation', 'Rejected Deactivation') from being overwritten
--      back to 'Inactive' by fn_trg_plantilla_auto_separation_sync() when
--      date_of_separation <= CURRENT_DATE.
--   2. Backfill any plantilla rows stuck in 'Inactive' that already have an
--      active 'Pending' row in employee_deactivation_requests.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_trg_plantilla_auto_separation_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.date_of_separation IS NOT NULL
     AND NEW.date_of_separation <= CURRENT_DATE
     AND (
       NEW.status IS NULL
       OR NEW.status NOT IN (
         'Inactive',
         'Deactivated',
         'Pending Deactivation',
         'For Deactivation',
         'Rejected Deactivation'
       )
     ) THEN
    NEW.status := 'Inactive';
    IF NEW.inactive_at IS NULL THEN
      NEW.inactive_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- Sync any existing plantilla rows stuck in 'Inactive' with an active Pending deactivation request
UPDATE public.plantilla p
SET
  status     = 'Pending Deactivation',
  updated_at = NOW()
FROM public.employee_deactivation_requests r
WHERE r.plantilla_id = p.id
  AND r.status = 'Pending'
  AND COALESCE(r.is_archived, false) = false
  AND p.status = 'Inactive'
  AND COALESCE(p.is_deleted, false) = false;
