-- Idempotent Final PROD ADR Data Cleanup
-- Resolves:
--   1. SM BALBALAN NULL VCode: re-home occupied slot to Super 5 (TEST005) & re-archive SM BALBALAN
--   2. Archive 1,195 Closed vacancies (is_archived = true) + close/archive orphan VCSSG2_1522
--   3. Trim excess open slots on VCTG2_0003, VCTG2_0002, VCAG5_0069, VCAG5_0063
--   4. Sync pipeline slot states for VCKG3_0004 and VCAG2_0014 (Smoke A3)

BEGIN;

-- 1. Re-home SM BALBALAN occupied slot to Super 5 (TEST005) & re-archive SM BALBALAN
UPDATE public.plantilla_slots s
SET store_id     = '66cf10b3-5370-4c5f-ad85-69589c30c959',
    legacy_vcode = 'TEST005',
    slot_ordinal = COALESCE((
      SELECT MAX(s2.slot_ordinal) + 1
      FROM public.plantilla_slots s2
      WHERE s2.legacy_vcode = 'TEST005'
    ), 1),
    updated_at   = now()
WHERE s.id = '6dde3a22-4751-482f-b336-de084ebceceb'
  AND s.store_id = 'a479330f-91d6-41a3-b136-133a5a7e84b9'
  AND EXISTS (
    SELECT 1 FROM public.stores st WHERE st.id = '66cf10b3-5370-4c5f-ad85-69589c30c959'
  );

UPDATE public.stores
SET is_archived = true,
    is_active   = false,
    status      = 'archived',
    updated_at  = now()
WHERE id = 'a479330f-91d6-41a3-b136-133a5a7e84b9'
  AND vcode IS NULL;

-- 2. Archive all Closed vacancies & close/archive VCSSG2_1522 (archived store)
UPDATE public.vacancies
SET is_archived = true,
    updated_at  = now()
WHERE status = 'Closed'
  AND (is_archived = false OR is_archived IS NULL);

UPDATE public.vacancies
SET status      = 'Closed',
    is_archived = true,
    closed_at   = COALESCE(closed_at, now()),
    updated_at  = now()
WHERE vcode = 'VCSSG2_1522'
  AND is_archived = false;

-- 3. Trim excess open slots on active vacancies where physical slots > CEIL(required_headcount)
WITH ranked_excess AS (
  SELECT
    s.id AS slot_id,
    ROW_NUMBER() OVER (PARTITION BY s.store_id ORDER BY s.slot_ordinal DESC, s.created_at DESC) AS rn,
    (
      COUNT(s.id) OVER (PARTITION BY s.store_id)
      - CEIL(v.required_headcount)::int
    ) AS excess_cnt
  FROM public.plantilla_slots s
  JOIN public.stores st ON st.id = s.store_id
  JOIN public.vacancies v ON v.vcode = st.vcode
  WHERE s.slot_status = 'open'
    AND v.is_archived = false
    AND v.vcode IN ('VCTG2_0003', 'VCTG2_0002', 'VCAG5_0069', 'VCAG5_0063')
)
UPDATE public.plantilla_slots s
SET slot_status         = 'closed',
    closure_reason_code = 'HC_REDUCTION',
    closed_at           = COALESCE(s.closed_at, now()),
    updated_at          = now()
FROM ranked_excess re
WHERE s.id = re.slot_id
  AND re.excess_cnt > 0
  AND re.rn <= re.excess_cnt;

-- 4. Transition open slots to pipeline for VCKG3_0004 and VCAG2_0014 where active pipeline applicants exist
WITH pipeline_need AS (
  SELECT
    v.vcode,
    st.id AS store_id,
    COUNT(DISTINCT a.id) FILTER (
      WHERE a.status NOT IN ('Backout','Failed','Rejected','Did Not Report','Withdrawn','Hired')
        AND (a.is_archived = false OR a.is_archived IS NULL)
    ) AS active_pipeline,
    COUNT(DISTINCT s.id) FILTER (WHERE s.slot_status = 'pipeline') AS current_pipeline_slots
  FROM public.vacancies v
  JOIN public.stores st ON st.vcode = v.vcode
  LEFT JOIN public.applicants a ON a.vacancy_vcode = v.vcode
  LEFT JOIN public.plantilla_slots s ON s.store_id = st.id
  WHERE v.vcode IN ('VCKG3_0004', 'VCAG2_0014')
    AND v.is_archived = false
  GROUP BY v.vcode, st.id
),
slots_to_promote AS (
  SELECT
    s.id AS slot_id,
    ROW_NUMBER() OVER (PARTITION BY s.store_id ORDER BY s.slot_ordinal ASC) AS rn,
    GREATEST(0, pn.active_pipeline - pn.current_pipeline_slots) AS need_cnt
  FROM public.plantilla_slots s
  JOIN pipeline_need pn ON pn.store_id = s.store_id
  WHERE s.slot_status = 'open'
)
UPDATE public.plantilla_slots s
SET slot_status = 'pipeline',
    updated_at  = now()
FROM slots_to_promote sp
WHERE s.id = sp.slot_id
  AND sp.need_cnt > 0
  AND sp.rn <= sp.need_cnt;

COMMIT;
