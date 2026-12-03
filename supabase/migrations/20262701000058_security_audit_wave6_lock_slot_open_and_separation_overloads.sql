-- Security Audit Wave 6: Drop stale 4-arg overloads & lock ACLs on
-- public.fn_sync_slot_to_open and public.plantilla_update_separation.
--
-- 1. Drop any stale 4-arg overloads if present (canonical 5-arg signatures
--    retain default values for backward compatibility).
-- 2. Lock fn_sync_slot_to_open to service_role only (internal SQL helper).
-- 3. Lock plantilla_update_separation to authenticated + service_role only
--    (revoke PUBLIC and anon).

DROP FUNCTION IF EXISTS public.fn_sync_slot_to_open(uuid, text, uuid, text);
DROP FUNCTION IF EXISTS public.plantilla_update_separation(uuid, text, date, text);

REVOKE ALL ON FUNCTION public.fn_sync_slot_to_open(uuid, text, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_sync_slot_to_open(uuid, text, uuid, text, boolean)
  TO service_role;

REVOKE ALL ON FUNCTION public.plantilla_update_separation(uuid, text, date, text, boolean)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.plantilla_update_separation(uuid, text, date, text, boolean)
  TO authenticated, service_role;
