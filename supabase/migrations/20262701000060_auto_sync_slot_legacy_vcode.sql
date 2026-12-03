-- Auto-sync legacy_vcode and slot_ordinal on plantilla_slots when an occupied slot
-- has a NULL legacy_vcode, preventing uq_plantilla_slots_legacy_vcode_ordinal collisions.

CREATE OR REPLACE FUNCTION public.fn_auto_sync_slot_legacy_vcode()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_vcode text;
BEGIN
  IF NEW.slot_status = 'occupied'
     AND NEW.current_occupant_plantilla_id IS NOT NULL
     AND NEW.legacy_vcode IS NULL THEN

    SELECT p.vcode
    INTO v_vcode
    FROM public.plantilla p
    WHERE p.id = NEW.current_occupant_plantilla_id;

    IF v_vcode IS NOT NULL AND v_vcode <> '' THEN
      NEW.legacy_vcode := v_vcode;

      IF EXISTS (
        SELECT 1
        FROM public.plantilla_slots ps
        WHERE ps.legacy_vcode = NEW.legacy_vcode
          AND ps.slot_ordinal = NEW.slot_ordinal
          AND ps.id IS DISTINCT FROM NEW.id
      ) THEN
        SELECT COALESCE(MAX(ps.slot_ordinal), 0) + 1
        INTO NEW.slot_ordinal
        FROM public.plantilla_slots ps
        WHERE ps.legacy_vcode = NEW.legacy_vcode
          AND ps.id IS DISTINCT FROM NEW.id;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_auto_sync_slot_legacy_vcode ON public.plantilla_slots;

CREATE TRIGGER trg_auto_sync_slot_legacy_vcode
  BEFORE INSERT OR UPDATE ON public.plantilla_slots
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_auto_sync_slot_legacy_vcode();
