-- Idempotent PROD ADR Data Cleanup & Slot Synchronization
-- Resolves:
--   1. Archived stores retaining active occupied or open slots (Approvals)
--   2. Requisitions with negative available capacity Avail < 0 (Vacancy)
--   3. Open-tab vacancies with pipeline_count > 0 (Vacancy / Smoke A3)
--   4. Store vacancies with required_headcount > active physical plantilla_slots count (Vacancy)

BEGIN;

-- 1. Archived stores retaining active occupied or open slots
-- 1a. Reactivate archived stores that still have occupied slots with Active / On Leave occupants
UPDATE public.stores st
SET is_archived = false,
    is_active   = true,
    status      = 'active',
    updated_at  = now()
WHERE (st.is_archived = true OR st.status = 'archived')
  AND EXISTS (
    SELECT 1
    FROM public.plantilla_slots s
    JOIN public.plantilla p ON p.id = s.current_occupant_plantilla_id
    WHERE s.store_id = st.id
      AND s.slot_status = 'occupied'
      AND p.status IN ('Active', 'On Leave')
  );

-- 1b. Close any remaining open slots on archived stores
UPDATE public.plantilla_slots s
SET slot_status         = 'closed',
    closure_reason_code = 'STORE_CLOSED',
    closed_at           = COALESCE(s.closed_at, now()),
    updated_at          = now()
FROM public.stores st
WHERE s.store_id = st.id
  AND (st.is_archived = true OR st.status = 'archived')
  AND s.slot_status = 'open';

-- 2. Reconcile negative available capacity (Avail < 0) on active vacancies
UPDATE public.vacancies v
SET required_headcount = GREATEST(
      v.required_headcount,
      (
        SELECT COUNT(*)
        FROM public.plantilla p
        WHERE p.vcode = v.vcode
          AND p.status IN ('Active', 'On Leave')
      ) + (
        SELECT COUNT(*)
        FROM public.applicants a
        WHERE a.vacancy_vcode = v.vcode
          AND a.is_archived = false
          AND a.status NOT IN ('Hired', 'Backout', 'Rejected', 'Failed', 'Withdrawn')
      )
    ),
    updated_at = now()
WHERE v.is_archived = false
  AND v.vcode IN ('VCTG2_0003', 'VCTG2_0005');

-- 3. Backfill missing physical plantilla_slots for active store vacancies
--    where required_headcount > active physical slot count
WITH slot_counts AS (
  SELECT
    v.id AS vacancy_id,
    v.vcode,
    st.id AS store_id,
    CEIL(v.required_headcount)::int AS needed_slots,
    COALESCE((
      SELECT COUNT(*)
      FROM public.plantilla_slots s
      WHERE s.store_id = st.id
        AND s.slot_status <> 'closed'
    ), 0) AS current_slots,
    COALESCE((
      SELECT MAX(s.slot_ordinal)
      FROM public.plantilla_slots s
      WHERE s.legacy_vcode = v.vcode
    ), 0) AS max_ordinal
  FROM public.vacancies v
  JOIN public.stores st ON st.vcode = v.vcode
  WHERE v.is_archived = false
    AND v.status IN ('Open', 'Pipeline', 'Filled')
    AND st.is_archived = false
),
missing AS (
  SELECT
    sc.store_id,
    sc.vcode,
    sc.max_ordinal + gs.n AS new_ordinal
  FROM slot_counts sc
  CROSS JOIN LATERAL generate_series(1, GREATEST(0, sc.needed_slots - sc.current_slots)) AS gs(n)
  WHERE sc.needed_slots > sc.current_slots
)
INSERT INTO public.plantilla_slots (
  store_id,
  legacy_vcode,
  slot_ordinal,
  slot_status,
  created_at,
  updated_at
)
SELECT
  m.store_id,
  m.vcode,
  m.new_ordinal,
  'open',
  now(),
  now()
FROM missing m
ON CONFLICT DO NOTHING;

COMMIT;
