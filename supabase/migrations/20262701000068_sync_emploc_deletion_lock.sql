-- Sync public.tg_hr_emploc_pending_deletion_lock() to match Staging
-- (adds SECURITY DEFINER + SET search_path TO 'public', 'pg_temp').
CREATE OR REPLACE FUNCTION public.tg_hr_emploc_pending_deletion_lock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.hr_emploc_deletion_requests
    WHERE hr_emploc_id = NEW.id
      AND status = 'Pending'
  ) THEN
    IF NEW.status = 'Moved to Plantilla'
       AND OLD.status <> 'Moved to Plantilla'
    THEN
      RAISE EXCEPTION 'cannot move to Plantilla: a pending deletion request exists for this record'
        USING ERRCODE = 'P0001';
    END IF;

    IF NEW.employee_no IS DISTINCT FROM OLD.employee_no
       AND NEW.employee_no IS NOT NULL
    THEN
      RAISE EXCEPTION 'action locked: a pending deletion request exists'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
