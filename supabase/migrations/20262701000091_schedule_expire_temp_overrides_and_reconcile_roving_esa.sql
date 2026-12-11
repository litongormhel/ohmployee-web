-- ============================================================================
-- Migration: 20262701000091_schedule_expire_temp_overrides_and_reconcile_roving_esa.sql
-- Purpose (Slice 7 — D9 4f + D8 + D10 V1):
--   1. D9 (4f) / ADR-Core Rule 7 (#9): Schedule pg_cron job `expire-temp-overrides`
--      (every 15 minutes) calling `public.expire_temp_overrides()`, mirroring
--      `expire-acting-sessions`, and invoke it immediately to deactivate expired
--      temporary permission overrides.
--   2. D8: Idempotently restore active `employee_store_allocations` rows for any
--      non-archived Active/On-Leave roving employee bound to an active coverage
--      group (>= 2 active stores) who currently has 0 active ESA rows, applying
--      canonical Anchor-First Largest Remainder (`fn_compute_anchor_hc_share`).
--   3. D10 (V1): Guarded archival of orphaned non-pool vacancies with NULL
--      `store_id`, zero matching store by `vcode`, zero non-closed slots, and
--      zero non-archived applicants (leaves Moses HQ pool vacancies untouched).
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. D9 (4f): Schedule pg_cron job for expire_temp_overrides() & run now
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    BEGIN
      PERFORM cron.unschedule('expire-temp-overrides');
    EXCEPTION
      WHEN OTHERS THEN
        NULL;
    END;

    PERFORM cron.schedule(
      'expire-temp-overrides',
      '*/15 * * * *',
      'SELECT public.expire_temp_overrides()'
    );
  END IF;
END $$;

SELECT public.expire_temp_overrides();

-- ----------------------------------------------------------------------------
-- 2. D8: Restore missing active ESA rows for active roving employees in active CGs
-- ----------------------------------------------------------------------------
WITH missing_roving AS (
  SELECT
    p.id AS plantilla_id,
    p.employee_no,
    p.account_id,
    p.coverage_group_id,
    p.schedule_days,
    p.schedule_time
  FROM public.plantilla p
  JOIN public.coverage_groups cg ON cg.id = p.coverage_group_id
  WHERE COALESCE(p.is_archived, false) = false
    AND COALESCE(p.is_deleted, false) = false
    AND p.status IN ('Active', 'On-Leave', 'On Leave')
    AND lower(COALESCE(p.deployment_type, '')) = 'roving'
    AND cg.archived_at IS NULL
    AND NOT EXISTS (
      SELECT 1
        FROM public.employee_store_allocations esa
       WHERE esa.plantilla_id = p.id
         AND esa.is_active = true
    )
),
cg_stores_ranked AS (
  SELECT
    mr.plantilla_id,
    mr.employee_no,
    mr.coverage_group_id,
    cgs.store_id,
    st.vcode,
    st.store_name,
    COALESCE(mr.account_id, st.account_id) AS account_id,
    COALESCE(st.group_id, acct.group_id) AS group_id,
    mr.schedule_days,
    mr.schedule_time,
    ROW_NUMBER() OVER (
      PARTITION BY mr.plantilla_id
      ORDER BY COALESCE(cgs.is_anchor, false) DESC, cgs.added_at ASC, cgs.id ASC
    )::int AS store_rank,
    COUNT(*) OVER (PARTITION BY mr.plantilla_id)::int AS store_total
  FROM missing_roving mr
  JOIN public.coverage_group_stores cgs ON cgs.coverage_group_id = mr.coverage_group_id
  JOIN public.stores st ON st.id = cgs.store_id
  LEFT JOIN public.accounts acct ON acct.id = COALESCE(mr.account_id, st.account_id)
  WHERE cgs.archived_at IS NULL
    AND COALESCE(cgs.is_archived, false) = false
    AND COALESCE(st.is_archived, false) = false
    AND st.is_active = true
)
INSERT INTO public.employee_store_allocations (
  plantilla_id,
  employee_no,
  roving_group_id,
  store_id,
  vcode,
  store_name,
  account_id,
  group_id,
  filled_hc,
  active_store_count,
  schedule_days,
  schedule_time,
  effective_start,
  is_active
)
SELECT
  r.plantilla_id,
  r.employee_no,
  r.coverage_group_id,
  r.store_id,
  r.vcode,
  r.store_name,
  r.account_id,
  r.group_id,
  public.fn_compute_anchor_hc_share(r.store_rank, r.store_total),
  r.store_total,
  r.schedule_days,
  r.schedule_time,
  CURRENT_DATE,
  true
FROM cg_stores_ranked r
WHERE r.store_total >= 2
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. D10 (V1): Archive orphaned non-pool vacancies with NULL store_id
-- ----------------------------------------------------------------------------
UPDATE public.vacancies v
   SET status         = 'Archived',
       is_archived    = true,
       archived_at    = COALESCE(v.archived_at, now()),
       archive_reason = COALESCE(v.archive_reason, 'Orphan non-pool vacancy with missing store reconciled (Slice 7)'),
       closed_at      = COALESCE(v.closed_at, now()),
       updated_at     = now()
 WHERE COALESCE(v.is_archived, false) = false
   AND v.deleted_at IS NULL
   AND COALESCE(v.is_pool_vacancy, false) = false
   AND v.store_id IS NULL
   AND NOT EXISTS (
     SELECT 1
       FROM public.stores s
      WHERE upper(trim(s.vcode)) = upper(trim(v.vcode))
        AND s.is_active = true
   )
   AND NOT EXISTS (
     SELECT 1
       FROM public.plantilla_slots ps
       JOIN public.stores s2 ON s2.id = ps.store_id
      WHERE upper(trim(s2.vcode)) = upper(trim(v.vcode))
        AND ps.slot_status <> 'closed'
   )
   AND NOT EXISTS (
     SELECT 1
       FROM public.applicants ap
      WHERE upper(trim(COALESCE(ap.vacancy_vcode, ''))) = upper(trim(COALESCE(v.vcode, '')))
        AND COALESCE(ap.is_archived, false) = false
   );

COMMIT;
