-- Migration: 20262701000143_sync_workforce_pool_slots_on_vacancy_close.sql
-- Created: 2026-12-16
-- Description:
--   1. Close/deactivate stale open workforce_pool_slots whose linked vacancies are already
--      Closed, Filled, Archived, is_archived = true, or soft-deleted (fixes MOSES HQ +22 drift).
--   2. Add AFTER UPDATE trigger on public.vacancies so closing/archiving/filling any pool vacancy
--      automatically closes its open workforce_pool_slots row.
--   3. Extend public.fn_vacancy_smoke_test() (Gate 6) to assert 0 orphaned open pool slots.

BEGIN;

-- ============================================================================
-- 1. Repair stale open workforce_pool_slots linked to terminal/archived vacancies
-- ============================================================================
UPDATE public.workforce_pool_slots wps
SET status = 'closed',
    is_active = false,
    updated_at = now()
FROM public.vacancies v
WHERE wps.vacancy_id = v.id
  AND wps.status = 'open'
  AND wps.is_active = true
  AND wps.deleted_at IS NULL
  AND (
    v.deleted_at IS NOT NULL
    OR COALESCE(v.is_archived, false) = true
    OR v.status IN ('Closed', 'Filled', 'Archived')
  );

-- ============================================================================
-- 2. Auto-sync trigger: closing/archiving/filling a vacancy closes its open pool slot
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_sync_workforce_pool_slot_on_vacancy_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF (
    NEW.deleted_at IS NOT NULL
    OR COALESCE(NEW.is_archived, false) = true
    OR NEW.status IN ('Closed', 'Filled', 'Archived')
  ) THEN
    UPDATE public.workforce_pool_slots
    SET status = 'closed',
        is_active = false,
        updated_at = now()
    WHERE vacancy_id = NEW.id
      AND status = 'open'
      AND is_active = true
      AND deleted_at IS NULL;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_sync_workforce_pool_slot_on_vacancy_change() FROM PUBLIC, anon;

DROP TRIGGER IF EXISTS trg_sync_workforce_pool_slot_on_vacancy_change ON public.vacancies;
CREATE TRIGGER trg_sync_workforce_pool_slot_on_vacancy_change
  AFTER UPDATE OF status, is_archived, deleted_at
  ON public.vacancies
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_sync_workforce_pool_slot_on_vacancy_change();

-- ============================================================================
-- 3. Extend Gate 6 Smoke Test (public.fn_vacancy_smoke_test) with orphan pool slot guard
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_vacancy_smoke_test()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_sa_auth_id uuid;
  v_all record;
  v_roving record;
  v_stationary record;
  v_list_all_cnt integer;
  v_list_roving_cnt integer;
  v_expected_pipeline bigint;
  v_dashboard_open bigint;
  v_cencom_open bigint;
  v_orphan_pool_slots bigint;
BEGIN
  SELECT up.auth_user_id INTO v_sa_auth_id
  FROM public.users_profile up
  JOIN public.roles r ON r.id = up.role_id
  WHERE r.role_level >= 90
    AND up.is_active = true
    AND up.auth_user_id IS NOT NULL
  LIMIT 1;

  IF v_sa_auth_id IS NULL THEN
    RETURN jsonb_build_object('ok', true, 'skipped', true, 'reason', 'no_active_sa_user');
  END IF;

  PERFORM set_config('request.jwt.claim.sub', v_sa_auth_id::text, true);

  -- 1. Execute summary RPC across all filter modes
  SELECT * INTO v_all FROM public.get_web_vacancy_summary(p_employment_type => NULL);
  SELECT * INTO v_roving FROM public.get_web_vacancy_summary(p_employment_type => 'Roving');
  SELECT * INTO v_stationary FROM public.get_web_vacancy_summary(p_employment_type => 'Stationary');

  -- 2. Execute list RPC across filter modes
  SELECT count(*)::integer INTO v_list_all_cnt
  FROM public.list_web_vacancies(p_status => 'open', p_limit => 5, p_offset => 0);

  SELECT count(*)::integer INTO v_list_roving_cnt
  FROM public.list_web_vacancies(p_status => 'open', p_employment_type => 'Roving', p_limit => 5, p_offset => 0);

  -- 3. Assert Pipeline badge == exact count of active non-terminal/non-hired applicants
  SELECT count(*)::bigint INTO v_expected_pipeline
  FROM public.applicants a
  JOIN public.vacancies v ON v.vcode = a.vacancy_vcode
  WHERE coalesce(a.is_archived, false) = false
    AND public.fn_is_active_pipeline_status(a.status)
    AND v.deleted_at IS NULL
    AND coalesce(v.is_archived, false) = false
    AND v.status <> ALL (ARRAY['Filled', 'Closed', 'Archived'])
    AND coalesce(v.has_pending_closure, false) = false
    AND lower(coalesce(v.closure_request_status, '')) <> 'pending'
    AND lower(coalesce(v.status, '')) NOT IN ('closure', 'for_closure', 'closed', 'archived')
    AND (
      v.vcode LIKE 'CG-%'
      OR v.store_id IS NULL
      OR NOT EXISTS (
        SELECT 1
        FROM public.coverage_group_stores cgs
        JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
        WHERE cgs.store_id = v.store_id
          AND lower(coalesce(cg.status, '')) IN ('active', 'approved')
      )
    );

  IF v_all.with_applicant <> v_expected_pipeline THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Pipeline badge (%) != active non-hired applicants (%)',
      v_all.with_applicant, v_expected_pipeline;
  END IF;

  -- 4. Assert 3-Way Open Vacancy Parity: Dashboard == Vacancy == CENCOM
  SELECT (public.fn_dashboard_metrics()->>'total_open_vacancies')::bigint INTO v_dashboard_open;
  SELECT COALESCE(SUM(slot_vacant_hc), 0)::bigint INTO v_cencom_open FROM public.v_cencom_allocation_kpi;

  IF v_dashboard_open <> v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Dashboard open (%) != Vacancy open (%)',
      v_dashboard_open, v_all.total_open;
  END IF;

  IF v_cencom_open <> v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: CENCOM open (%) != Vacancy open (%)',
      v_cencom_open, v_all.total_open;
  END IF;

  -- 5. Assert Roving/Stationary open counts never exceed All open count
  IF v_roving.total_open > v_all.total_open OR v_stationary.total_open > v_all.total_open THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: Filtered open count (roving=%, stationary=%) exceeds total_open (%)',
      v_roving.total_open, v_stationary.total_open, v_all.total_open;
  END IF;

  -- 6. Assert zero orphaned open workforce_pool_slots linked to Closed/Filled/Archived vacancies
  SELECT count(*)::bigint INTO v_orphan_pool_slots
  FROM public.workforce_pool_slots wps
  JOIN public.vacancies v ON v.id = wps.vacancy_id
  WHERE wps.status = 'open'
    AND wps.is_active = true
    AND wps.deleted_at IS NULL
    AND (
      v.deleted_at IS NOT NULL
      OR COALESCE(v.is_archived, false) = true
      OR v.status IN ('Closed', 'Filled', 'Archived')
    );

  IF v_orphan_pool_slots > 0 THEN
    RAISE EXCEPTION 'VACANCY_SMOKE_FAIL: % orphaned open workforce_pool_slots linked to Closed/Filled/Archived vacancies',
      v_orphan_pool_slots;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'all_open', v_all.total_open,
    'dashboard_open', v_dashboard_open,
    'cencom_open', v_cencom_open,
    'all_pipeline', v_all.with_applicant,
    'roving_open', v_roving.total_open,
    'roving_pipeline', v_roving.with_applicant,
    'stationary_open', v_stationary.total_open,
    'stationary_pipeline', v_stationary.with_applicant,
    'orphan_pool_slots', v_orphan_pool_slots,
    'list_all_sample', v_list_all_cnt,
    'list_roving_sample', v_list_roving_cnt
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_vacancy_smoke_test() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_vacancy_smoke_test() TO service_role, postgres;

COMMIT;
