-- Migration: 20262701000069_global_vacancy_badge_and_orphan_cleanup.sql
-- Description: Fix get_web_vacancy_summary terminal_applicants is_archived filter & idempotent orphan/group backfill

BEGIN;

-- 1. Surgical fix for public.get_web_vacancy_summary:
--    Filter out archived applicants (COALESCE(a.is_archived, false) = false) in terminal_applicants CTE
--    so Failed/Backout/Rejected badge counts match the active table view.
CREATE OR REPLACE FUNCTION public.get_web_vacancy_summary(
  p_status text DEFAULT NULL::text,
  p_account_id uuid DEFAULT NULL::uuid,
  p_group_id uuid DEFAULT NULL::uuid,
  p_position text DEFAULT NULL::text,
  p_urgency text DEFAULT NULL::text,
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

  IF v_profile_id IS NULL OR coalesce(v_role_level, 0) <= 0 THEN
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
        coalesce(v_role_level, 0) >= 90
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
      coalesce(a.is_archived, false) = false
      AND (p_account_id IS NULL OR sa.account_id = p_account_id)
      AND (p_group_id IS NULL OR sa.group_id = p_group_id)
      AND (p_position IS NULL OR lower(sa.position_title) = lower(btrim(p_position)))
      AND (p_urgency IS NULL OR lower(coalesce(sa.urgency, '')) = lower(btrim(p_urgency)))
      AND (p_vacant_from IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) >= p_vacant_from)
      AND (p_vacant_to IS NULL OR coalesce(a.backout_date, a.updated_at::date, a.created_at::date) <= p_vacant_to)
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
  agg AS (
    SELECT
      coalesce(sum(GREATEST(0, f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count)) FILTER (
        WHERE (f.hc_total - f.hc_filled - f.hr_processing_count - f.active_applicant_count) > 0
          AND lower(f.pipeline_status) <> 'hired'
          AND f.vacancy_status <> 'Filled'
          AND f.has_pending_closure = false
          AND lower(coalesce(f.closure_request_status, '')) <> 'pending'
          AND lower(coalesce(f.vacancy_status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
      ), 0)::bigint AS total_open,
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

REVOKE ALL ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_web_vacancy_summary(text, uuid, uuid, text, text, text, date, date) TO authenticated, service_role, postgres;

-- 2. Idempotent DML Backfill:
--    a) Backfill group_id on stores with group_id IS NULL that have active plantilla_slots or non-terminal applicants
UPDATE public.stores s
SET
  group_id = COALESCE(
    (SELECT a.group_id FROM public.accounts a WHERE a.id = s.account_id AND a.group_id IS NOT NULL LIMIT 1),
    (SELECT g.id FROM public.groups g ORDER BY g.created_at ASC LIMIT 1)
  ),
  updated_at = NOW()
WHERE s.group_id IS NULL
  AND (
    EXISTS (
      SELECT 1 FROM public.plantilla_slots ps
      WHERE ps.store_id = s.id
        AND ps.is_archived = false
        AND ps.slot_status IN ('open', 'hr_processing', 'occupied', 'reserved')
    )
    OR EXISTS (
      SELECT 1 FROM public.vacancies v
      JOIN public.applicants ap ON ap.vacancy_vcode = v.vcode
      WHERE v.store_id = s.id
        AND ap.is_archived = false
        AND ap.status NOT IN ('Failed', 'Backout', 'Failed / Backout', 'Hired', 'Confirmed Onboard', 'Rejected', 'Withdrawn')
    )
  );

--    b) Sync vacancies.account_id with stores.account_id where mismatched on active vacancies
UPDATE public.vacancies v
SET
  account_id = s.account_id,
  updated_at = NOW()
FROM public.stores s
WHERE v.store_id = s.id
  AND v.is_archived = false
  AND s.account_id IS NOT NULL
  AND v.account_id IS DISTINCT FROM s.account_id;

--    c) Sync plantilla_slots.group_id from stores.group_id where null
UPDATE public.plantilla_slots ps
SET
  group_id = s.group_id,
  updated_at = NOW()
FROM public.stores s
WHERE ps.store_id = s.id
  AND ps.group_id IS NULL
  AND s.group_id IS NOT NULL;

--    d) Archive orphan hr_emploc records pointing to missing or archived applicants
UPDATE public.hr_emploc h
SET
  is_archived = true,
  deleted_at = COALESCE(h.deleted_at, NOW()),
  updated_at = NOW()
WHERE h.is_archived = false
  AND h.deleted_at IS NULL
  AND h.applicant_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.applicants a
    WHERE a.id = h.applicant_id
      AND COALESCE(a.is_archived, false) = false
  );

NOTIFY pgrst, 'reload schema';
COMMIT;
