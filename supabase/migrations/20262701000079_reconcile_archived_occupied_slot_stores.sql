-- Reconcile active stores that show 0 Quota because their occupied plantilla_slots are archived.
-- 1) If the store still has active plantilla_store_links, unarchive its occupied plantilla_slots.
-- 2) If the store has no active plantilla_store_links and no active non-closed slots, archive the store.

BEGIN;

-- 1. Unarchive occupied slots for active stores that still have active deployed personnel
UPDATE public.plantilla_slots ps
SET
  is_archived = false,
  archived_at = NULL,
  updated_at = NOW()
FROM public.stores s
WHERE ps.store_id = s.id
  AND s.is_archived = false
  AND ps.slot_status = 'occupied'
  AND ps.is_archived = true
  AND EXISTS (
    SELECT 1
    FROM public.plantilla_store_links psl
    WHERE psl.vcode = s.vcode
      AND psl.status = 'Active'
      AND psl.deleted_at IS NULL
  );

-- 2. Archive active stores whose only slots are archived occupied slots and have no active personnel
UPDATE public.stores s
SET
  is_archived = true,
  archived_at = COALESCE(s.archived_at, NOW()),
  updated_at = NOW()
WHERE s.is_archived = false
  AND EXISTS (
    SELECT 1
    FROM public.plantilla_slots ps
    WHERE ps.store_id = s.id
      AND ps.slot_status = 'occupied'
      AND ps.is_archived = true
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.plantilla_slots ps2
    WHERE ps2.store_id = s.id
      AND ps2.slot_status NOT IN ('closed', 'hc_reduced')
      AND ps2.is_archived = false
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.plantilla_store_links psl
    WHERE psl.vcode = s.vcode
      AND psl.status = 'Active'
      AND psl.deleted_at IS NULL
  );

COMMIT;
