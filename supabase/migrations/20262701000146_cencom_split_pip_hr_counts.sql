-- Migration: 20262701000145_moses_hq_full_group_metrics.sql
-- Created: 2026-12-16T07:05:11.959Z
-- Description:
--   Treat MOSES HQ (active pool account, Global HQ / GHQ) as a full CENCOM group:
--   the pool-account branch of public.v_cencom_account_allocation_kpi now computes
--   real actual_hc / filled_hc (active plantilla), pipeline_count (active HR Emploc +
--   active pipeline applicants on pool vacancies), required_hc
--   (= actual + pipeline + open, same additive invariant as v_account_allocation_kpi),
--   and in-DB mfr / projected_mfr / vacancy_rate / pipeline_coverage / health_status.
-- Base (surgical diff): 20262701000144_include_moses_hq_in_cencom_vacancies.sql §1.
--   * Retail branch (g.cencom_scope = true) unchanged.
--   * pool_open_by_account / pool_open_agg (Rule 4 open) unchanged.
--   * Exact 17-column contract + Rule 5 ordering preserved (append-only safe).
--   * Dependent views (v_cencom_group_allocation_kpi, v_cencom_allocation_kpi,
--     v_dashboard_group_allocation_kpi) are untouched and pick up the new values.

BEGIN;

CREATE OR REPLACE VIEW public.v_cencom_account_allocation_kpi
  WITH (security_invoker = true)
AS
WITH primary_pool_account AS (
  SELECT a.id
  FROM public.accounts a
  WHERE a.is_active = true
    AND COALESCE(a.is_pool_account, false) = true
    AND COALESCE(a.is_archived, false) = false
    AND a.suppressed_by_batch_id IS NULL
  ORDER BY a.created_at ASC NULLS LAST, a.id ASC
  LIMIT 1
),
pool_open_by_account AS (
  SELECT
    CASE
      WHEN COALESCE(a_v.is_pool_account, false) = true THEN a_v.id
      WHEN v_raw.home_account_id IS NOT NULL
           AND EXISTS (
             SELECT 1
             FROM public.accounts a_h
             WHERE a_h.id = v_raw.home_account_id
               AND a_h.is_active = true
               AND COALESCE(a_h.is_pool_account, false) = true
               AND COALESCE(a_h.is_archived, false) = false
               AND a_h.suppressed_by_batch_id IS NULL
           )
        THEN v_raw.home_account_id
      ELSE (SELECT ppa.id FROM primary_pool_account ppa)
    END AS target_account_id,
    GREATEST(
      0::bigint,
      vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count
    ) AS row_open_hc
  FROM public.vw_vacancy_list vl
  JOIN public.vacancies v_raw ON v_raw.id = vl.id
  LEFT JOIN public.accounts a_v ON a_v.id = vl.account_id
  WHERE COALESCE(vl.is_archived, false) = false
    AND vl.status <> ALL (ARRAY['Filled'::text, 'Closed'::text, 'Archived'::text])
    AND (vl.hc_total - vl.hc_filled - vl.hr_processing_count - vl.active_applicant_count) > 0
    AND lower(COALESCE(vl.derived_status, ''::text)) <> 'hired'::text
    AND COALESCE(vl.has_pending_closure, v_raw.has_pending_closure, false) = false
    AND lower(COALESCE(vl.closure_request_status, v_raw.closure_request_status, ''::text)) <> 'pending'::text
    AND lower(COALESCE(vl.status, ''::text)) NOT IN ('closure', 'for_closure', 'closed', 'archived')
    AND (
      COALESCE(vl.is_pool_vacancy, false) = true
      OR COALESCE(a_v.is_pool_account, false) = true
    )
    AND (
      v_raw.vcode LIKE 'CG-%'
      OR v_raw.store_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.coverage_group_stores cgs
        JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
        WHERE cgs.store_id = v_raw.store_id
          AND lower(COALESCE(cg.status, ''::text)) IN ('active', 'approved')
      )
    )
    AND (
      vl.store_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.coverage_group_stores cgs_p
        JOIN public.coverage_groups cg_p ON cg_p.id = cgs_p.coverage_group_id
        JOIN public.coverage_slots cs_p ON cs_p.coverage_group_id = cg_p.id
        WHERE cgs_p.store_id = vl.store_id
          AND cgs_p.archived_at IS NULL
          AND cg_p.archived_at IS NULL
          AND cs_p.slot_status IN ('pipeline', 'hr_processing', 'active')
      )
    )
),
pool_open_agg AS (
  SELECT
    target_account_id AS account_id,
    COALESCE(SUM(row_open_hc), 0::numeric)::bigint AS open_hc
  FROM pool_open_by_account
  WHERE target_account_id IS NOT NULL
  GROUP BY target_account_id
),
-- NEW: active deployed personnel under the pool account (same status guard as
-- v_account_allocation_kpi filled CTE).
pool_actual_agg AS (
  SELECT
    p.account_id,
    COUNT(*)::bigint AS actual_hc
  FROM public.plantilla p
  JOIN public.accounts a_p ON a_p.id = p.account_id
  WHERE COALESCE(a_p.is_pool_account, false) = true
    AND p.status = ANY (ARRAY['Active'::text, 'For Deactivation'::text, 'On Leave'::text])
    AND COALESCE(p.is_deleted, false) = false
    AND COALESCE(p.is_archived, false) = false
  GROUP BY p.account_id
),
-- NEW: active pipeline candidates for the pool account (HR Emploc not yet moved /
-- backed out + active pipeline applicants on pool vacancies), deduped by name
-- like v_account_allocation_kpi.active_pipeline_candidates.
pool_pipeline_candidates AS (
  SELECT
    CASE
      WHEN COALESCE(a_he.is_pool_account, false) = true THEN he.account_id
      ELSE (SELECT ppa.id FROM primary_pool_account ppa)
    END AS target_account_id,
    lower(TRIM(BOTH FROM he.applicant_name)) AS cand_name
  FROM public.hr_emploc he
  LEFT JOIN public.vacancies v ON v.id = he.vacancy_id
  LEFT JOIN public.accounts a_he ON a_he.id = he.account_id
  WHERE he.status <> ALL (ARRAY['Moved to Plantilla'::text, 'Backout'::text])
    AND he.deleted_at IS NULL
    AND COALESCE(he.is_archived, false) = false
    AND (
      COALESCE(a_he.is_pool_account, false) = true
      OR COALESCE(v.is_pool_vacancy, false) = true
    )
  UNION
  SELECT
    CASE
      WHEN COALESCE(a_v.is_pool_account, false) = true THEN v.account_id
      ELSE (SELECT ppa.id FROM primary_pool_account ppa)
    END AS target_account_id,
    lower(TRIM(BOTH FROM ap.full_name)) AS cand_name
  FROM public.applicants ap
  JOIN public.vacancies v ON v.vcode = ap.vacancy_vcode
  LEFT JOIN public.accounts a_v ON a_v.id = v.account_id
  WHERE public.fn_is_active_pipeline_status(ap.status)
    AND COALESCE(ap.is_archived, false) = false
    AND (
      COALESCE(v.is_pool_vacancy, false) = true
      OR COALESCE(a_v.is_pool_account, false) = true
    )
),
pool_pipeline_agg AS (
  SELECT
    target_account_id AS account_id,
    COUNT(DISTINCT cand_name)::bigint AS pipeline_count
  FROM pool_pipeline_candidates
  WHERE target_account_id IS NOT NULL
  GROUP BY target_account_id
),
retail_hr_agg AS (
  SELECT
    he.account_id,
    COUNT(DISTINCT COALESCE(he.coverage_slot_id::text, he.coverage_group_id::text, lower(TRIM(BOTH FROM he.applicant_name))))::bigint AS hr_cnt
  FROM public.hr_emploc he
  LEFT JOIN public.vacancies v ON v.id = he.vacancy_id
  WHERE (he.status <> ALL (ARRAY['Moved to Plantilla'::text, 'Backout'::text]))
    AND he.deleted_at IS NULL
    AND COALESCE(he.is_archived, false) = false
    AND COALESCE(v.is_pool_vacancy, false) = false
  GROUP BY he.account_id
),
pool_hr_agg AS (
  SELECT
    CASE
      WHEN COALESCE(a_he.is_pool_account, false) = true THEN he.account_id
      ELSE (SELECT ppa.id FROM primary_pool_account ppa)
    END AS target_account_id,
    COUNT(DISTINCT lower(TRIM(BOTH FROM he.applicant_name)))::bigint AS hr_cnt
  FROM public.hr_emploc he
  LEFT JOIN public.vacancies v ON v.id = he.vacancy_id
  LEFT JOIN public.accounts a_he ON a_he.id = he.account_id
  WHERE (he.status <> ALL (ARRAY['Moved to Plantilla'::text, 'Backout'::text]))
    AND he.deleted_at IS NULL
    AND COALESCE(he.is_archived, false) = false
    AND (
      COALESCE(a_he.is_pool_account, false) = true
      OR COALESCE(v.is_pool_vacancy, false) = true
    )
  GROUP BY 1
),
pool_base AS (
  SELECT
    a.id                                                    AS account_id,
    a.account_name,
    a.account_code,
    a.group_id,
    g.group_name,
    g.group_code,
    COALESCE(pac.actual_hc, 0::bigint)                      AS actual_hc,
    COALESCE(ppl.pipeline_count, 0::bigint)                 AS pipeline_count,
    COALESCE(poa.open_hc, 0::bigint)                        AS open_hc,
    LEAST(COALESCE(ppl.pipeline_count, 0::bigint), COALESCE(pha.hr_cnt, 0::bigint)) AS hr_count
  FROM public.accounts a
  LEFT JOIN public.groups g ON g.id = a.group_id
  LEFT JOIN pool_open_agg poa ON poa.account_id = a.id
  LEFT JOIN pool_actual_agg pac ON pac.account_id = a.id
  LEFT JOIN pool_pipeline_agg ppl ON ppl.account_id = a.id
  LEFT JOIN pool_hr_agg pha ON pha.target_account_id = a.id
  WHERE a.is_active = true
    AND COALESCE(a.is_pool_account, false) = true
    AND COALESCE(a.is_archived, false) = false
    AND a.suppressed_by_batch_id IS NULL
    AND COALESCE(g.cencom_scope, false) = false
    AND (
         public.i_have_full_access()
      OR a.id = ANY (public.get_my_allowed_account_ids())
    )
),
pool_kpi AS (
  SELECT
    pb.*,
    (pb.actual_hc + pb.pipeline_count + pb.open_hc)::numeric(12,4) AS required_hc
  FROM pool_base pb
),
combined AS (
  SELECT
    ak.account_id,
    ak.account_name,
    ak.account_code,
    ak.group_id,
    ak.group_name,
    ak.group_code,
    ak.filled_hc,
    ak.actual_hc,
    ak.pipeline_count,
    ak.open_hc,
    ak.required_hc,
    ak.mfr,
    ak.projected_mfr,
    ak.vacancy_rate,
    ak.pipeline_coverage,
    ak.health_status,
    ak.slot_vacant_hc,
    LEAST(ak.pipeline_count, COALESCE(rha.hr_cnt, 0::bigint))::bigint AS hr_count,
    GREATEST(0::bigint, ak.pipeline_count - LEAST(ak.pipeline_count, COALESCE(rha.hr_cnt, 0::bigint)))::bigint AS pip_count
  FROM public.v_account_allocation_kpi ak
  JOIN public.groups g ON g.id = ak.group_id
  LEFT JOIN retail_hr_agg rha ON rha.account_id = ak.account_id
  WHERE g.cencom_scope = true

  UNION ALL

  SELECT
    pk.account_id,
    pk.account_name,
    pk.account_code,
    pk.group_id,
    pk.group_name,
    pk.group_code,
    pk.actual_hc::numeric(12,4)                             AS filled_hc,
    pk.actual_hc,
    pk.pipeline_count,
    pk.open_hc,
    pk.required_hc,
    CASE WHEN pk.required_hc = 0 THEN 0.0
         ELSE round(LEAST(1.0, GREATEST(0.0, pk.actual_hc::numeric / pk.required_hc)), 4)
    END                                                     AS mfr,
    CASE WHEN pk.required_hc = 0 THEN 0.0
         ELSE round(LEAST(1.0, GREATEST(0.0, (pk.actual_hc + pk.pipeline_count)::numeric / pk.required_hc)), 4)
    END                                                     AS projected_mfr,
    CASE WHEN pk.required_hc = 0 THEN 0.0
         ELSE round(pk.open_hc::numeric / pk.required_hc, 4)
    END                                                     AS vacancy_rate,
    CASE WHEN pk.required_hc = 0 THEN 0.0
         ELSE round(pk.pipeline_count::numeric / pk.required_hc, 4)
    END                                                     AS pipeline_coverage,
    CASE WHEN pk.required_hc = 0                                   THEN 'healthy'::text
         WHEN pk.actual_hc::numeric / pk.required_hc >= 1.0        THEN 'healthy'::text
         WHEN pk.actual_hc::numeric / pk.required_hc >= 0.9        THEN 'at_risk'::text
         ELSE                                                           'critical'::text
    END                                                     AS health_status,
    pk.open_hc::numeric(12,4)                               AS slot_vacant_hc,
    pk.hr_count::bigint                                     AS hr_count,
    GREATEST(0::bigint, pk.pipeline_count - pk.hr_count)::bigint AS pip_count
  FROM pool_kpi pk
)
SELECT
  account_id,
  account_name,
  account_code,
  group_id,
  group_name,
  group_code,
  filled_hc,
  actual_hc,
  pipeline_count,
  open_hc,
  required_hc,
  mfr,
  projected_mfr,
  vacancy_rate,
  pipeline_coverage,
  health_status,
  slot_vacant_hc,
  hr_count,
  pip_count
FROM combined
ORDER BY slot_vacant_hc DESC, mfr ASC, account_name ASC;

ALTER VIEW public.v_cencom_account_allocation_kpi OWNER TO postgres;
COMMENT ON VIEW public.v_cencom_account_allocation_kpi IS
  'Per-account KPI for CENCOM (cencom_scope=true retail accounts plus MOSES HQ pool account as a full group: '
  'actual, pipeline, Rule 4 open, required = actual + pipeline + open, in-DB MFR/health). '
  'Preserves exact 17-column contract and Rule 5 ordering (slot_vacant_hc DESC, mfr ASC, account_name ASC).';
GRANT SELECT ON public.v_cencom_account_allocation_kpi TO authenticated, service_role;

CREATE OR REPLACE VIEW public.v_cencom_group_allocation_kpi
  WITH (security_invoker = true)
AS
SELECT
  group_id,
  group_name,
  group_code,
  round(sum(filled_hc), 4)               AS filled_hc,
  sum(actual_hc)::bigint                 AS actual_hc,
  round(sum(pipeline_count), 0)::bigint  AS pipeline_count,
  sum(open_hc)::bigint                   AS open_hc,
  round(sum(required_hc), 4)             AS required_hc,
  CASE WHEN sum(required_hc) = 0 THEN 0.0
       ELSE round(sum(filled_hc) / sum(required_hc), 4) END               AS mfr,
  CASE WHEN sum(required_hc) = 0 THEN 0.0
       ELSE round((sum(filled_hc) + sum(pipeline_count)) / sum(required_hc), 4) END AS projected_mfr,
  CASE WHEN sum(required_hc) = 0 THEN 0.0
       ELSE round(sum(slot_vacant_hc) / sum(required_hc), 4) END          AS vacancy_rate,
  CASE WHEN sum(required_hc) = 0 THEN 0.0
       ELSE round(sum(pipeline_count) / sum(required_hc), 4) END          AS pipeline_coverage,
  CASE WHEN sum(required_hc) = 0                         THEN 'healthy'::text
       WHEN sum(filled_hc) / sum(required_hc) >= 1.0     THEN 'healthy'::text
       WHEN sum(filled_hc) / sum(required_hc) >= 0.9     THEN 'at_risk'::text
       ELSE                                                   'critical'::text
  END                                                                      AS health_status,
  round(sum(slot_vacant_hc), 4)          AS slot_vacant_hc,
  sum(hr_count)::bigint                  AS hr_count,
  sum(pip_count)::bigint                 AS pip_count
FROM public.v_cencom_account_allocation_kpi
GROUP BY group_id, group_name, group_code
ORDER BY group_code ASC;

ALTER VIEW public.v_cencom_group_allocation_kpi OWNER TO postgres;
GRANT SELECT ON public.v_cencom_group_allocation_kpi TO authenticated, service_role;

COMMIT;
