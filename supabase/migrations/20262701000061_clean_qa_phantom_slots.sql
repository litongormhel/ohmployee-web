-- Migration: 20262701000061_clean_qa_phantom_slots.sql
-- Created: 2026-12-03T11:00:55.849Z
-- Description: close orphaned QA_RESET phantom slots left by prior bulk archives
--              and retire stale active store links on genuinely separated staff.
--
-- Root cause:
--   Prior QA/pilot bulk archives soft-archived `plantilla` rows (is_archived = true,
--   status stayed 'Active') without closing the owned `plantilla_slots`, leaving
--   phantom `occupied` slots in active stores. Separated staff (status = 'Inactive'
--   + separation_status Resigned/Endo/AWOL) may also still carry an 'Active'
--   `plantilla_store_links` row.
--
-- Safety:
--   * Data-conditional (no hardcoded IDs), idempotent, re-runnable.
--   * Closes slots with QA_RESET reason (mirrors fn_qa_archive_operational_data_reset)
--     instead of reopening to 'open', which would mint phantom vacancies via
--     trg_reopen_vacancy_on_slot_open.
--   * Bulk archival direct-writer is the sanctioned exception to fn_set_slot_status
--     (Core Rule 1: fn_archive_*/fn_qa_*/fn_rollback_archive_batch).
--   * Touches zero rows on environments without the drift (e.g. PROD has 0
--     separated-link hits; STAGING has 57 phantom slots + 12 stale links).

BEGIN;

-- 1) Close phantom QA slots: archived plantilla rows still owning an occupied,
--    non-archived slot in an active, non-archived store.
UPDATE public.plantilla_slots s
SET slot_status                   = 'closed',
    current_occupant_plantilla_id = NULL,
    closed_at                     = COALESCE(p.archived_at, now()),
    closed_by                     = p.archived_by,
    closure_reason_code           = 'QA_RESET',
    qa_archive_batch_id           = COALESCE(s.qa_archive_batch_id, p.qa_archive_batch_id),
    updated_at                    = now()
FROM public.plantilla p, public.stores st
WHERE s.current_occupant_plantilla_id = p.id
  AND st.id = s.store_id
  AND p.is_archived = true
  AND p.status = 'Active'
  AND s.slot_status = 'occupied'
  AND s.is_archived = false
  AND st.is_active = true
  AND st.is_archived = false;

-- 2) Retire stale active store links for genuinely separated employees.
--    `plantilla_store_links.status` CHECK allows Active/Backed Out/Resigned only,
--    so 'Resigned' is the canonical terminal state (not 'Inactive').
UPDATE public.plantilla_store_links l
SET status      = 'Resigned',
    unlinked_at = COALESCE(l.unlinked_at, now()),
    deleted_at  = COALESCE(l.deleted_at, now()),
    updated_at  = now()
FROM public.plantilla p
WHERE p.id = l.plantilla_id
  AND l.status = 'Active'
  AND l.deleted_at IS NULL
  AND l.is_archived = false
  AND p.status = 'Inactive'
  AND p.separation_status IN ('Resigned', 'Endo', 'AWOL');

COMMIT;
