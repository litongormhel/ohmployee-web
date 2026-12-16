-- Migration: 20262701000144_include_moses_hq_in_cencom_vacancies.sql
-- Created: 2026-12-16
-- Description:
--   1. Include MOSES HQ / active pool open vacancies (slot_vacant_hc / open_hc, Rule 4 Open)
--      in public.v_cencom_account_allocation_kpi (preserving all 17 columns in exact order)
--      so public.v_cencom_allocation_kpi matches Vacancy Open & Dashboard Open 1:1
--      (fn_vacancy_smoke_test) while leaving Group 1-5 MFRs and retail required_hc untouched.
--   2. Reassert public.v_cencom_group_allocation_kpi and public.v_cencom_allocation_kpi
--      over v_cencom_account_allocation_kpi (preserving all columns in exact order).
--   3. Keep public.v_dashboard_group_allocation_kpi strictly scoped to operational CENCOM
--      groups (cencom_scope = true) with Rule 5 ordering intact.
-- Base: 20262606000156_auto_separation_sync_v_kpi_and_allocation_cleanup.sql,
--       20262606000026_cencom_rule5_ordering_contract.sql,
--       20262606000027_dashboard_rule5_group_ordering_contract.sql

BEGIN;

-- ── §1. v_cencom_account_allocation_kpi ──────────────────────────────────────
-- Preserves exact 17-column contract (account_id .. slot_vacant_hc).
-- Retail CENCOM accounts (g.cencom_scope = true) come unmodified from
-- v_account_allocation_kpi. Active pool account (MOSES HQ) contributes only its
-- Rule 4 open vacancies (open_hc / slot_vacant_hc) with filled_hc = 0,
-- actual_hc = 0, pipeline_count = 0, required_hc = 0 (pool vacancies have
-- affects_required_hc = false) so retail Group 1-5 MFRs & Dashboard delta
-- computations remain untouched.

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
    ak.slot_vacant_hc
  FROM public.v_account_allocation_kpi ak
  JOIN public.groups g ON g.id = ak.group_id
  WHERE g.cencom_scope = true

  UNION ALL

  SELECT
    a.id                                                    AS account_id,
    a.account_name,
    a.account_code,
    a.group_id,
    g.group_name,
    g.group_code,
    0::numeric(12,4)                                        AS filled_hc,
    0::bigint                                               AS actual_hc,
    0::bigint                                               AS pipeline_count,
    COALESCE(poa.open_hc, 0::bigint)                        AS open_hc,
    0::numeric(12,4)                                        AS required_hc,
    0.0::numeric                                            AS mfr,
    0.0::numeric                                            AS projected_mfr,
    0.0::numeric                                            AS vacancy_rate,
    0.0::numeric                                            AS pipeline_coverage,
    'healthy'::text                                         AS health_status,
    COALESCE(poa.open_hc, 0::bigint)::numeric(12,4)         AS slot_vacant_hc
  FROM public.accounts a
  LEFT JOIN public.groups g ON g.id = a.group_id
  LEFT JOIN pool_open_agg poa ON poa.account_id = a.id
  WHERE a.is_active = true
    AND COALESCE(a.is_pool_account, false) = true
    AND COALESCE(a.is_archived, false) = false
    AND a.suppressed_by_batch_id IS NULL
    AND COALESCE(g.cencom_scope, false) = false
    AND (
         public.i_have_full_access()
      OR a.id = ANY (public.get_my_allowed_account_ids())
    )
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
  slot_vacant_hc
FROM combined
ORDER BY slot_vacant_hc DESC, mfr ASC, account_name ASC;

ALTER VIEW public.v_cencom_account_allocation_kpi OWNER TO postgres;
COMMENT ON VIEW public.v_cencom_account_allocation_kpi IS
  'Per-account KPI for CENCOM (cencom_scope=true retail accounts plus MOSES HQ pool open vacancies). '
  'Preserves exact 17-column contract and Rule 5 ordering (slot_vacant_hc DESC, mfr ASC, account_name ASC).';
GRANT SELECT ON public.v_cencom_account_allocation_kpi TO authenticated, service_role;

-- ── §2. v_cencom_group_allocation_kpi ────────────────────────────────────────
-- Preserves exact 14-column contract and Rule 5 group_code ASC ordering.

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
  round(sum(slot_vacant_hc), 4)          AS slot_vacant_hc
FROM public.v_cencom_account_allocation_kpi
GROUP BY group_id, group_name, group_code
ORDER BY group_code ASC;

ALTER VIEW public.v_cencom_group_allocation_kpi OWNER TO postgres;
COMMENT ON VIEW public.v_cencom_group_allocation_kpi IS
  'Per-group CENCOM allocation breakdown including Global HQ (MOSES HQ) pool open vacancies. '
  'Enforces Rule 5 in-DB ordering: ORDER BY group_code ASC.';
GRANT SELECT ON public.v_cencom_group_allocation_kpi TO authenticated, service_role;

-- ── §3. v_cencom_allocation_kpi ──────────────────────────────────────────────
-- Preserves exact 11-column contract; aggregates v_cencom_account_allocation_kpi
-- (including MOSES HQ open vacancies so CENCOM Open == Vacancy Open == Dashboard Open).

CREATE OR REPLACE VIEW public.v_cencom_allocation_kpi
  WITH (security_invoker = true)
AS
SELECT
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
  round(sum(slot_vacant_hc), 4)          AS slot_vacant_hc
FROM public.v_cencom_account_allocation_kpi;

ALTER VIEW public.v_cencom_allocation_kpi OWNER TO postgres;
COMMENT ON VIEW public.v_cencom_allocation_kpi IS
  'Aggregate CENCOM KPI including MOSES HQ pool open vacancies. '
  'Maintains 1:1 Open Vacancies parity with Vacancy and Dashboard.';
GRANT SELECT ON public.v_cencom_allocation_kpi TO authenticated, service_role;

-- ── §4. v_dashboard_group_allocation_kpi ─────────────────────────────────────
-- Keeps Dashboard Group Matrix scoped strictly to operational retail groups
-- (cencom_scope = true, Group 1-5) with Rule 5 ordering intact.

CREATE OR REPLACE VIEW public.v_dashboard_group_allocation_kpi
  WITH (security_invoker = true)
AS
SELECT
  g.group_id,
  g.group_name,
  g.group_code,
  g.filled_hc,
  g.actual_hc,
  g.pipeline_count,
  g.open_hc,
  g.required_hc,
  g.mfr,
  g.projected_mfr,
  g.vacancy_rate,
  g.pipeline_coverage,
  g.health_status,
  g.slot_vacant_hc
FROM public.v_cencom_group_allocation_kpi g
JOIN public.groups gr ON gr.id = g.group_id
WHERE gr.cencom_scope = true
ORDER BY g.mfr ASC, g.slot_vacant_hc DESC, g.group_name ASC;

ALTER VIEW public.v_dashboard_group_allocation_kpi OWNER TO postgres;
COMMENT ON VIEW public.v_dashboard_group_allocation_kpi IS
  'Dashboard-scoped read of operational retail groups (cencom_scope = true) from v_cencom_group_allocation_kpi. '
  'Enforces Rule 5 in-DB ordering: ORDER BY mfr ASC, slot_vacant_hc DESC, group_name ASC.';
GRANT SELECT ON public.v_dashboard_group_allocation_kpi TO authenticated, service_role;

COMMIT;
