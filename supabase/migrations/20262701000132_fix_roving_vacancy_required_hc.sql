-- Reset stale vacancies.required_headcount > 1 on open roving coverage-group member stores
-- that have 0 active stationary plantilla_slots, aligning required_headcount to the coverage
-- group's active open coverage_slots count (e.g., IMPORTED 0X00001/0X00002/0X00003: 4 -> 1).
-- Stationary multi-slot stores (stationary_slots > 0) are strictly untouched.

BEGIN;

WITH target_roving_vacancies AS (
  SELECT
    v.id AS vacancy_id,
    GREATEST(1, COUNT(DISTINCT cs.id) FILTER (WHERE cs.slot_status = 'open'))::numeric AS target_hc
  FROM public.vacancies v
  JOIN public.coverage_group_stores cgs
    ON cgs.store_id = v.store_id
   AND cgs.archived_at IS NULL
  JOIN public.coverage_groups cg
    ON cg.id = cgs.coverage_group_id
   AND cg.archived_at IS NULL
  JOIN public.coverage_slots cs
    ON cs.coverage_group_id = cg.id
  WHERE v.status = 'Open'
    AND v.deleted_at IS NULL
    AND COALESCE(v.is_archived, false) = false
    AND LOWER(COALESCE(v.employment_type, '')) = 'roving'
    AND v.required_headcount > 1
    AND NOT EXISTS (
      SELECT 1
      FROM public.plantilla_slots ps
      WHERE ps.store_id = v.store_id
        AND ps.closed_at IS NULL
        AND ps.is_roving = false
    )
  GROUP BY v.id
  HAVING COUNT(DISTINCT cs.id) FILTER (WHERE cs.slot_status = 'open') >= 1
)
UPDATE public.vacancies v
SET required_headcount = t.target_hc,
    updated_at = now()
FROM target_roving_vacancies t
WHERE v.id = t.vacancy_id
  AND v.required_headcount <> t.target_hc;

COMMIT;
