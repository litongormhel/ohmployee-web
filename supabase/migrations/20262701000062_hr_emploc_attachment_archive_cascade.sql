-- Migration: 20262701000062_hr_emploc_attachment_archive_cascade.sql
-- Created: 2026-12-03T11:55:41.202Z
-- Description: hr emploc attachment archive cascade
--
-- Invariant (ADR-03 §3-Day Storage Purge):
--   No live attachment (is_deleted = false) may reference an hr_emploc that is
--   soft-deleted, archived, backed out, or rejected. Whenever an hr_emploc
--   transitions into one of those terminal states, its live corrections/docs
--   attachments are soft-deleted and enqueued into storage_cleanup_queue for
--   physical purge within 3 days. This closes the bypass where bulk/stale
--   archival set deleted_at without enqueueing the attachment purge.

BEGIN;

CREATE OR REPLACE FUNCTION public.tg_hr_emploc_archive_cascade_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_due timestamptz := now() + interval '3 days';
  v_rec record;
BEGIN
  IF (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
     OR (COALESCE(NEW.is_archived, false) = true AND COALESCE(OLD.is_archived, false) = false)
     OR (NEW.status = 'Backout' AND OLD.status IS DISTINCT FROM NEW.status)
     OR (NEW.hr_status = 'Rejected' AND OLD.hr_status IS DISTINCT FROM NEW.hr_status)
  THEN
    -- Enqueue live attachments first (helper semantics: only live rows),
    -- skipping any attachment that already has a pending purge row.
    FOR v_rec IN
      SELECT ca.id AS attachment_id,
             regexp_replace(ca.storage_path, '^hr-corrections/', '') AS rel_path
      FROM public.hr_emploc_correction_attachments ca
      WHERE ca.hr_emploc_id = NEW.id
        AND ca.is_deleted = false
        AND ca.deleted_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM public.storage_cleanup_queue q
          WHERE q.attachment_id = ca.id
            AND q.status = 'pending'
        )
    LOOP
      INSERT INTO public.storage_cleanup_queue (
        hr_emploc_id,
        attachment_id,
        bucket_id,
        storage_path,
        reason,
        due_at,
        status
      ) VALUES (
        NEW.id,
        v_rec.attachment_id,
        'hr-corrections',
        v_rec.rel_path,
        'orphaned_parent_archived',
        v_due,
        'pending'
      );
    END LOOP;

    -- Soft-delete the attachment metadata (never delete physical rows).
    UPDATE public.hr_emploc_correction_attachments
    SET is_deleted = true,
        deleted_at = now(),
        deleted_reason = 'orphaned_parent_archived'
    WHERE hr_emploc_id = NEW.id
      AND is_deleted = false
      AND deleted_at IS NULL;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_hr_emploc_archive_cascade ON public.hr_emploc;

CREATE TRIGGER trg_hr_emploc_archive_cascade
AFTER UPDATE OF deleted_at, is_archived, status, hr_status ON public.hr_emploc
FOR EACH ROW
WHEN (
  (NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  OR (COALESCE(NEW.is_archived, false) = true AND COALESCE(OLD.is_archived, false) = false)
  OR (NEW.status = 'Backout' AND OLD.status IS DISTINCT FROM NEW.status)
  OR (NEW.hr_status = 'Rejected' AND OLD.hr_status IS DISTINCT FROM NEW.hr_status)
)
EXECUTE FUNCTION public.tg_hr_emploc_archive_cascade_fn();

COMMIT;
