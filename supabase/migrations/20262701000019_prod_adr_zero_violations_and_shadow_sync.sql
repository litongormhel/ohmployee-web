-- Idempotent Final PROD ADR Zero-Violations & Shadow View Alignment
-- Resolves:
--   1. Close remaining open slot on archived VCSSG2_1522 & extra open slot on VCTG2_0003
--   2. Restore status = 'Open' on VCAG5_0063 & VCAG5_0069 (matching their active open slots)
--   3. Align VCTG2_0002 required_headcount = 1.0000 to match its 1 physical slot
--   4. Sync vw_slot_derived_vacancy_shadow: derive hired_count from active plantilla & enforce Pipeline -> Open waterfall

BEGIN;

-- 1a. Close remaining open slot on archived VCSSG2_1522
UPDATE public.plantilla_slots
SET slot_status         = 'closed',
    closure_reason_code = 'STORE_CLOSED',
    closed_at           = COALESCE(closed_at, now()),
    updated_at          = now()
WHERE id = 'dc1bc61d-d34d-48b2-a31a-ef7abca67374'
  AND slot_status = 'open';

-- 1b. Close excess open slot on VCTG2_0003 (1 occupied + 1 open -> 1 occupied)
UPDATE public.plantilla_slots
SET slot_status         = 'closed',
    closure_reason_code = 'HC_REDUCTION',
    closed_at           = COALESCE(closed_at, now()),
    updated_at          = now()
WHERE legacy_vcode = 'VCTG2_0003'
  AND slot_status = 'open';

-- 2. Restore status = 'Open' on VCAG5_0063 and VCAG5_0069 (they have active open slots)
UPDATE public.vacancies
SET status      = 'Open',
    is_archived = false,
    closed_at   = NULL,
    updated_at  = now()
WHERE vcode IN ('VCAG5_0063', 'VCAG5_0069')
  AND status = 'Closed';

-- 3. Align VCTG2_0002 required_headcount to 1.0000 (matching its 1 physical slot)
UPDATE public.vacancies
SET required_headcount = 1.0000,
    updated_at         = now()
WHERE vcode = 'VCTG2_0002'
  AND required_headcount <> 1.0000;

-- 4. Sync vw_slot_derived_vacancy_shadow (append-only column-compatible)
--    - hired_count derived from active plantilla rows per vcode (fixes Smoke A2)
--    - Pipeline evaluated before Open in vacancy_tab (fixes Smoke A3)
CREATE OR REPLACE VIEW public.vw_slot_derived_vacancy_shadow
WITH (security_invoker = true) AS
WITH aging_basis AS (
  SELECT DISTINCT ON (sh.slot_id)
    sh.slot_id,
    sh.created_at AS open_episode_start
  FROM public.slot_history sh
  WHERE sh.new_value = 'open'::text
  ORDER BY sh.slot_id, sh.created_at DESC
),
pending_closure AS (
  SELECT DISTINCT vcr.vacancy_vcode
  FROM public.vacancy_closure_requests vcr
  JOIN public.vacancies v_1
    ON v_1.vcode = vcr.vacancy_vcode
   AND v_1.deleted_at IS NULL
   AND COALESCE(v_1.is_archived, false) = false
  WHERE vcr.status = 'Pending'::text
),
applicant_counts AS (
  SELECT
    a_1.vacancy_vcode,
    count(DISTINCT a_1.id) FILTER (
      WHERE COALESCE(a_1.is_archived, false) = false
        AND public.fn_is_active_vacancy_applicant_status(a_1.status)
    ) AS pipeline_count
  FROM public.applicants a_1
  WHERE a_1.vacancy_vcode IS NOT NULL
  GROUP BY a_1.vacancy_vcode
),
hired_counts AS (
  SELECT
    p.vcode,
    count(DISTINCT p.id) AS hired_count
  FROM public.plantilla p
  WHERE p.vcode IS NOT NULL
    AND p.status IN ('Active', 'On Leave')
  GROUP BY p.vcode
)
SELECT
  ps.legacy_vcode,
  ps.legacy_vcode AS vacancy_id,
  v.id AS legacy_vacancy_id,
  v.store_name,
  v.area_city,
  v.province,
  v.area_name,
  v.required_headcount,
  (array_agg(ps.store_id ORDER BY ps.created_at, (ps.id::text)))[1] AS store_id,
  min(st.store_branch) AS store_branch,
  (array_agg(ps.account_id ORDER BY ps.created_at, (ps.id::text)))[1] AS account_id,
  min(a.account_name) AS account_name,
  (array_agg(ps.group_id ORDER BY ps.created_at, (ps.id::text)))[1] AS group_id,
  min(g.group_name) AS group_name,
  min(ps."position") AS "position",
  min(ps.employment_type) AS employment_type,
  false AS is_roving,
  count(*) AS required_hc,
  COALESCE(v.required_headcount::bigint, count(*)) AS hc_needed,
  COALESCE(max(ac.pipeline_count), 0::bigint) AS pipeline_count,
  COALESCE(max(hc.hired_count), 0::bigint) AS hired_count,
  GREATEST(0::bigint, COALESCE(v.required_headcount::bigint, count(*)) - COALESCE(max(hc.hired_count), 0::bigint)) AS open_count,
  count(*) FILTER (WHERE ps.slot_status = 'hr_processing'::text) AS hr_processing_count,
  count(*) FILTER (WHERE ps.slot_status = 'occupied'::text) AS occupied_count,
  count(*) FILTER (WHERE ps.slot_status = 'closed'::text) AS closed_count,
  COALESCE(max(ac.pipeline_count), 0::bigint) AS active_applicant_count,
  bool_or(pc.vacancy_vcode IS NOT NULL) AS has_pending_closure,
  CASE
    WHEN COALESCE(max(ac.pipeline_count), 0::bigint) > 0 THEN 'Pipeline'::text
    WHEN GREATEST(0::bigint, COALESCE(v.required_headcount::bigint, count(*)) - COALESCE(max(hc.hired_count), 0::bigint)) > 0 THEN 'Open'::text
    ELSE 'Closed'::text
  END AS vacancy_tab,
  min(COALESCE(ab.open_episode_start, ps.created_at)) FILTER (WHERE ps.slot_status = 'open'::text) AS aging_start_at,
  CASE
    WHEN GREATEST(0::bigint, COALESCE(v.required_headcount::bigint, count(*)) - COALESCE(max(hc.hired_count), 0::bigint)) = 0 THEN NULL::integer
    WHEN min(COALESCE(ab.open_episode_start, ps.created_at)) FILTER (WHERE ps.slot_status = 'open'::text)::date > CURRENT_DATE THEN NULL::integer
    ELSE CURRENT_DATE - min(COALESCE(ab.open_episode_start, ps.created_at)) FILTER (WHERE ps.slot_status = 'open'::text)::date
  END AS aging_days,
  min(ps.created_at) AS created_at,
  max(ps.updated_at) AS updated_at,
  max(ps.closed_at) AS closed_at,
  (array_agg(ps.source_hc_request_id ORDER BY ps.created_at, (ps.id::text)))[1] AS source_hc_request_id,
  v.urgency_level,
  v.hrco_name,
  v.hrco_user_id,
  v.target_fill_date,
  v.triggered_by_user_id,
  v.triggered_by_name
FROM public.plantilla_slots ps
LEFT JOIN aging_basis ab ON ab.slot_id = ps.id
LEFT JOIN public.stores st ON st.id = ps.store_id
LEFT JOIN public.accounts a ON a.id = ps.account_id
LEFT JOIN public.groups g ON g.id = ps.group_id
LEFT JOIN pending_closure pc ON pc.vacancy_vcode = ps.legacy_vcode
LEFT JOIN applicant_counts ac ON ac.vacancy_vcode = ps.legacy_vcode
LEFT JOIN hired_counts hc ON hc.vcode = ps.legacy_vcode
JOIN public.vacancies v
  ON v.vcode = ps.legacy_vcode
 AND v.deleted_at IS NULL
 AND COALESCE(v.is_archived, false) = false
 AND v.status <> 'Archived'::text
WHERE ps.legacy_vcode IS NOT NULL
  AND ps.is_roving = false
  AND NOT EXISTS (
    SELECT 1
    FROM public.coverage_group_stores cgs
    JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
    WHERE cgs.store_id = ps.store_id
      AND cgs.archived_at IS NULL
      AND cg.archived_at IS NULL
  )
GROUP BY ps.legacy_vcode, v.id;

COMMIT;
