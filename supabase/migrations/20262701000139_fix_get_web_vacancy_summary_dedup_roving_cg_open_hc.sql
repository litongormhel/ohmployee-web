-- Migration: 20262701000139_fix_get_web_vacancy_summary_dedup_roving_cg_open_hc.sql
-- Created: 2026-12-16
-- Description: Deduplicate open Coverage Group member stores in public.get_web_vacancy_summary
--   so a 1-HC Roving Coverage Group spanning N stores (e.g. CG-IG4-0001 across 3 stores)
--   counts as its open coverage_slots HC (1) instead of N (3).
-- Base: 20262701000138_fix_get_web_vacancy_summary_select_employment_type.sql

BEGIN;

CREATE OR REPLACE FUNCTION public.get_web_vacancy_summary(
  p_status text DEFAULT NULL::text,
  p_account_id uuid DEFAULT NULL::uuid,
  p_group_id uuid DEFAULT NULL::uuid,
  p_position text DEFAULT NULL::text,
  p_urgency text DEFAULT NULL::text,
  p_employment_type text DEFAULT NULL::text,
  p_search text DEFAULT NULL::text,
  p_vacant_from date DEFAULT NULL::date,
  p_vacant_to date DEFAULT NULL::date
)
RETURNS TABLE(
  total_open bigint,
  with_applicant bigint,
  rejected bigint,
  backout bigint,
  failed_backout bigint,
  aging_0_7 bigint,
  aging_8_14 bigint,
  aging_15_30 bigint,
  aging_31_plus bigint,
  aging_unknown bigint,
  critical_urgency bigint,
  high_urgency bigint
)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_auth_uid     uuid := auth.uid();
  v_profile_id   uuid;
  v_role_name    text;
  v_role_level   integer;
BEGIN
  IF v_auth_uid IS NULL THEN
    RAISE EXCEPTION 'unauthenticated: web vacancy summary requires a valid session'
      USING ERRCODE = '42501';
  END IF;

  SELECT up.id, r.role_name, r.role_level
  INTO v_profile_id, v_role_name, v_role_level
  FROM public.users_profile up
  JOIN public.roles r ON r.id = up.role_id
  WHERE up.auth_user_id = v_auth_uid
    AND up.is_active = TRUE
    AND up.archived_at IS NULL
  ORDER BY up.created_at DESC
  LIMIT 1;

  IF v_profile_id IS NULL THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  -- Respect active Switch Role / acting session role & level
  v_role_name  := COALESCE(NULLIF(btrim(public.get_my_role()), ''), v_role_name);
  v_role_level := COALESCE(public.get_my_role_level(), v_role_level);

  IF coalesce(v_role_level, 0) <= 0 THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  IF coalesce(v_role_name, '') = 'HR Personnel' THEN
    RAISE EXCEPTION 'forbidden: web vacancy summary caller is not allowed'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH scoped_all AS (
    SELECT
      vl.id AS vacancy_id,
      vl.vcode,
      vl.account_id,
      vl.account AS account_name,
      vl.group_id,
      vl.group_name,
      vl.store_id,
      vl.store_name,
      vl.position AS position_title,
      vl.status AS vacancy_status,
      vl.derived_status AS pipeline_status,
      coalesce(vl.is_archived, false) AS is_archived,
      coalesce(vl.has_pending_closure, v_raw.has_pending_closure, false) AS has_pending_closure,
      coalesce(vl.closure_request_status, v_raw.closure_request_status) AS closure_request_status,
      vl.vacant_date,
      vl.aging_days::integer AS aging_days,
      CASE
        WHEN vl.aging_days IS NULL THEN 'unknown'
        WHEN vl.aging_days <= 7 THEN '0_7'
        WHEN vl.aging_days <= 14 THEN '8_14'
        WHEN vl.aging_days <= 30 THEN '15_30'
        ELSE '31_plus'
      END AS aging_bucket,
      vl.urgency_level AS urgency,
      vl.employment_type,
      vl.active_applicant_count,
      vl.hc_filled,
      vl.hc_total,
      vl.hr_processing_count
    FROM public.vw_vacancy_list vl
    JOIN public.vacancies v_raw ON v_raw.id = vl.id
    WHERE
      (
        v_raw.vcode LIKE 'CG-%'
        OR v_raw.store_id IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM public.coverage_group_stores cgs
          JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
          WHERE cgs.store_id = v_raw.store_id
            AND lower(coalesce(cg.status, '')) IN ('active', 'approved')
        )
      )
      AND (
        public.i_have_full_access()
        OR coalesce(v_role_level, 0) >= 90
        OR (
          vl.account = ANY (public.get_my_allowed_accounts())
          OR EXISTS (
            SELECT 1
            FROM public.user_scopes us
            WHERE us.user_id = v_profile_id
              AND us.account_id = vl.account_id
          )
          OR EXISTS (
            SELECT 1
            FROM public.user_scopes us
            JOIN public.accounts a ON a.id = vl.account_id
            WHERE us.user_id = v_profile_id
              AND us.account_id IS NULL
              AND us.group_id = a.group_id
          )
          OR EXISTS (
            SELECT 1
            FROM public.users_profile up_fallback
            JOIN public.accounts a ON a.id = vl.account_id
            WHERE up_fallback.id = v_profile_id
              AND NOT EXISTS (
                SELECT 1
                FROM public.user_scopes us_any
                WHERE us_any.user_id = v_profile_id
                  AND (us_any.group_id IS NOT NULL OR us_any.account_id IS NOT NULL)
              )
              AND (
                up_fallback.account_id = vl.account_id
                OR up_fallback.group_id = a.group_id
              )
          )
        )
      )
  ),
  scoped AS (
    SELECT *
    FROM scoped_all
    WHERE is_archived = false
      AND vacancy_status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
  ),
  filtered AS (
    SELECT s.*
    FROM scoped s
    WHERE
      (
        p_status IS NULL
        OR CASE
             WHEN lower(btrim(p_status)) = 'open' THEN
               (s.hc_total - s.hc_filled - s.hr_processing_count - s.active_applicant_count) > 0
               AND lower(s.pipeline_status) <> 'hired'
               AND s.vacancy_status <> 'Filled'
               AND s.has_pending_closure = false
               AND lower(coalesce(s.closure_request_status, '')) <> 'pending'
               AND lower(coalesce(s.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
               AND (
                 s.store_id IS NULL
                 OR NOT EXISTS (
                   SELECT 1
                   FROM public.coverage_group_stores cgs_p
                   JOIN public.coverage_groups cg_p ON cg_p.id = cgs_p.coverage_group_id
                   JOIN public.coverage_slots cs_p ON cs_p.coverage_group_id = cg_p.id
                   WHERE cgs_p.store_id = s.store_id
                     AND cgs_p.archived_at IS NULL
                     AND cg_p.archived_at IS NULL
                     AND cs_p.slot_status IN ('pipeline', 'hr_processing', 'active')
                 )
               )
             WHEN lower(btrim(p_status)) = 'pipeline' THEN
               (
                 s.active_applicant_count > 0
                 OR lower(s.pipeline_status) = 'pipeline'
               )
               AND s.has_pending_closure = false
               AND lower(coalesce(s.closure_request_status, '')) <> 'pending'
               AND lower(coalesce(s.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
             WHEN lower(btrim(p_status)) IN ('closure', 'for_closure', 'closed') THEN
               lower(s.pipeline_status) IN ('closure', 'for closure')
               OR s.has_pending_closure = true
               OR lower(coalesce(s.closure_request_status, '')) = 'pending'
               OR lower(coalesce(s.vacancy_status, '')) IN ('closure', 'for_closure')
             ELSE (lower(s.vacancy_status) = lower(btrim(p_status)) OR lower(s.pipeline_status) = lower(btrim(p_status)))
           END
      )
      AND (p_account_id IS NULL OR s.account_id = p_account_id)
      AND (p_group_id IS NULL OR s.group_id = p_group_id)
      AND (p_position IS NULL OR lower(s.position_title) = lower(btrim(p_position)))
      AND (p_urgency IS NULL OR lower(coalesce(s.urgency, '')) = lower(btrim(p_urgency)))
      AND (p_employment_type IS NULL OR lower(coalesce(s.employment_type, '')) = lower(btrim(p_employment_type)))
      AND (p_vacant_from IS NULL OR s.vacant_date >= p_vacant_from)
      AND (p_vacant_to IS NULL OR s.vacant_date <= p_vacant_to)
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR s.vcode ILIKE '%' || btrim(p_search) || '%'
        OR s.account_name ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(s.group_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(s.store_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR s.position_title ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  terminal_applicants AS (
    SELECT
      count(a.id) FILTER (
        WHERE replace(lower(btrim(coalesce(a.status, ''))), ' ', '_') IN ('rejected', 'rejected_by_ops', 'rejected_by_hr')
      ) AS rejected_count,
      count(a.id) FILTER (
        WHERE replace(lower(btrim(coalesce(a.status, ''))), ' ', '_') IN ('backout', 'failed', 'did_not_report', 'withdrew')
      ) AS backout_count
    FROM public.applicants a
    JOIN scoped_all sa ON sa.vcode = a.vacancy_vcode
    WHERE
      (p_account_id IS NULL OR sa.account_id = p_account_id)
      AND (p_group_id IS NULL OR sa.group_id = p_group_id)
      AND (p_position IS NULL OR lower(sa.position_title) = lower(btrim(p_position)))
      AND (p_urgency IS NULL OR lower(coalesce(sa.urgency, '')) = lower(btrim(p_urgency)))
      AND (p_employment_type IS NULL OR lower(coalesce(sa.employment_type, '')) = lower(btrim(p_employment_type)))
      AND (p_vacant_from IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) >= p_vacant_from)
      AND (p_vacant_to IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) <= p_vacant_to)
      AND date_trunc(
            'month',
            coalesce(
              a.backout_date,
              (a.updated_at AT TIME ZONE 'Asia/Manila')::date,
              (a.created_at AT TIME ZONE 'Asia/Manila')::date
            )::timestamp
          ) = date_trunc('month', (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date::timestamp)
      AND (
        p_search IS NULL
        OR nullif(btrim(p_search), '') IS NULL
        OR sa.vcode ILIKE '%' || btrim(p_search) || '%'
        OR sa.account_name ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(sa.group_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(sa.store_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR sa.position_title ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.full_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.first_name, '') ILIKE '%' || btrim(p_search) || '%'
        OR coalesce(a.last_name, '') ILIKE '%' || btrim(p_search) || '%'
      )
  ),
  open_eligible AS (
    SELECT
      f.vacancy_id,
      f.vcode,
      GREATEST(0, f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count)::bigint AS row_open_hc,
      (
        SELECT cg_o.id
        FROM public.coverage_group_stores cgs_o
        JOIN public.coverage_groups cg_o ON cg_o.id = cgs_o.coverage_group_id
        WHERE f.store_id IS NOT NULL
          AND cgs_o.store_id = f.store_id
          AND cgs_o.archived_at IS NULL
          AND cg_o.archived_at IS NULL
        ORDER BY cg_o.created_at DESC
        LIMIT 1
      ) AS open_cg_id
    FROM filtered f
    WHERE (f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count) > 0
      AND lower(f.pipeline_status) <> 'hired'
      AND f.vacancy_status <> 'Filled'
      AND f.has_pending_closure = false
      AND lower(coalesce(f.closure_request_status, '')) <> 'pending'
      AND lower(coalesce(f.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      AND (
        f.store_id IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM public.coverage_group_stores cgs_p
          JOIN public.coverage_groups cg_p ON cg_p.id = cgs_p.coverage_group_id
          JOIN public.coverage_slots cs_p ON cs_p.coverage_group_id = cg_p.id
          WHERE cgs_p.store_id = f.store_id
            AND cgs_p.archived_at IS NULL
            AND cg_p.archived_at IS NULL
            AND cs_p.slot_status IN ('pipeline', 'hr_processing', 'active')
        )
      )
  ),
  open_dedup AS (
    SELECT
      CASE
        WHEN oe.open_cg_id IS NULL THEN oe.row_open_hc
        WHEN ROW_NUMBER() OVER (PARTITION BY oe.open_cg_id ORDER BY oe.vcode) = 1 THEN
          GREATEST(
            1,
            (
              SELECT count(*)::bigint
              FROM public.coverage_slots cs_o
              WHERE cs_o.coverage_group_id = oe.open_cg_id
                AND cs_o.slot_status = 'open'
            )
          )
        ELSE 0::bigint
      END AS effective_open_hc
    FROM open_eligible oe
  ),
  agg AS (
    SELECT
      coalesce((SELECT sum(od.effective_open_hc) FROM open_dedup od), 0)::bigint AS total_open,
      coalesce(sum(f.active_applicant_count) FILTER (
        WHERE (
          f.active_applicant_count > 0
          OR f.pipeline_status = 'Pipeline'
        )
          AND f.has_pending_closure = false
          AND lower(coalesce(f.closure_request_status, '')) <> 'pending'
          AND lower(coalesce(f.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      ), 0)::bigint AS with_applicant,
      count(*) FILTER (WHERE f.aging_bucket = '0_7')::bigint AS aging_0_7,
      count(*) FILTER (WHERE f.aging_bucket = '8_14')::bigint AS aging_8_14,
      count(*) FILTER (WHERE f.aging_bucket = '15_30')::bigint AS aging_15_30,
      count(*) FILTER (WHERE f.aging_bucket = '31_plus')::bigint AS aging_31_plus,
      count(*) FILTER (WHERE f.aging_bucket = 'unknown')::bigint AS aging_unknown,
      count(*) FILTER (WHERE lower(coalesce(f.urgency, '')) = 'critical')::bigint AS critical_urgency,
      count(*) FILTER (WHERE lower(coalesce(f.urgency, '')) = 'high')::bigint AS high_urgency
    FROM filtered f
  )
  SELECT
    agg.total_open,
    agg.with_applicant,
    coalesce(ta.rejected_count, 0)::bigint AS rejected,
    coalesce(ta.backout_count, 0)::bigint AS backout,
    coalesce(ta.rejected_count, 0)::bigint + coalesce(ta.backout_count, 0)::bigint AS failed_backout,
    agg.aging_0_7,
    agg.aging_8_14,
    agg.aging_15_30,
    agg.aging_31_plus,
    agg.aging_unknown,
    agg.critical_urgency,
    agg.high_urgency
  FROM agg
  CROSS JOIN terminal_applicants ta;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, text, date, date) TO authenticated, service_role, postgres;

COMMIT;
