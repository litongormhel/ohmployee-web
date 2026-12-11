-- Migration: 20262701000095_add_group_account_scope_to_archive_rpcs.sql
-- Created: 2026-12-11T08:30:00.000Z
-- Description: Add optional p_group_id and p_account_id scoping to Data Archival Center RPCs
--
-- Surgical updates from latest authoritative function bodies:
--   1. public.fn_get_archive_impact_preview (base: 20262606000008_reassert_function_bodies.sql)
--   2. public.fn_archive_plantilla_data     (base: 20262701000090_fix_esa_uniqueness_rollback_and_archive_slot_guards.sql)
--   3. public.fn_archive_vacancy_data       (base: 20260907000000_enterprise_data_archival_center.sql)
--   4. public.fn_archive_hr_emploc_data     (base: 20260907000000_enterprise_data_archival_center.sql)
--   5. public.fn_archive_moses_hq_data      (base: 20260706000011_fix_moses_hq_archival_cascade.sql — live Staging body)
--   6. public.fn_archive_all_operational_data (base: 20262606000008_reassert_function_bodies.sql + live p_reason DEFAULT + 20262701000090 ESA deactivation)
--
-- Parity & Overload Safety:
--   - Drops prior 0-arg / 1-arg signatures to prevent PGRST203 overload ambiguity.
--   - All new parameters specify DEFAULT NULL for 100% Mobile & legacy caller parity.
--   - When p_group_id IS NULL AND p_account_id IS NULL, behavior is 100% identical to prior unscoped execution.

BEGIN;

-- Drop prior signatures before re-creating with optional DEFAULT NULL scope parameters
DROP FUNCTION IF EXISTS public.fn_get_archive_impact_preview();
DROP FUNCTION IF EXISTS public.fn_archive_plantilla_data(text);
DROP FUNCTION IF EXISTS public.fn_archive_vacancy_data(text);
DROP FUNCTION IF EXISTS public.fn_archive_hr_emploc_data(text);
DROP FUNCTION IF EXISTS public.fn_archive_moses_hq_data(text);
DROP FUNCTION IF EXISTS public.fn_archive_all_operational_data(text);


-- ── §1. fn_get_archive_impact_preview ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_get_archive_impact_preview(
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plantilla_count          integer;
  v_vacancy_count            integer;
  v_hr_emploc_count          integer;
  v_moses_hq_pool_count      integer;
  v_moses_hq_assign_count    integer;
  v_moses_hq_open_slot_count integer;
  v_moses_hq_request_count   integer;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only'
      USING ERRCODE = '42501';
  END IF;

  SELECT COUNT(*) INTO v_plantilla_count
  FROM public.plantilla
  WHERE is_deleted = false
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.plantilla.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.plantilla.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.plantilla.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.plantilla.store_id)
      ) = p_group_id
    );

  SELECT COUNT(*) INTO v_vacancy_count
  FROM public.vacancies
  WHERE deleted_at IS NULL
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancies.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.vacancies.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancies.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancies.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.vacancies.store_id)
      ) = p_group_id
    );

  SELECT COUNT(*) INTO v_hr_emploc_count
  FROM public.hr_emploc
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.hr_emploc.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.hr_emploc.store_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.hr_emploc.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.hr_emploc.store_id),
        (SELECT COALESCE(v.group_id, a3.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a3 ON a3.id = v.account_id
         WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_group_id
    );

  SELECT COUNT(DISTINCT pool_type_id) INTO v_moses_hq_pool_count
  FROM public.workforce_pool_slots
  WHERE is_active = true
    AND deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_pool_slots.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_group_id
    );

  SELECT COUNT(*) INTO v_moses_hq_assign_count
  FROM public.workforce_assignments
  WHERE deleted_at IS NULL
    AND status NOT IN ('Completed', 'Ended', 'Cancelled')
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_assignments.assigned_account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT a3.group_id
         FROM public.plantilla p
         JOIN public.accounts a3 ON a3.id = p.account_id
         WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_group_id
    );

  SELECT COUNT(*) INTO v_moses_hq_open_slot_count
  FROM public.workforce_pool_slots
  WHERE is_active = true
    AND deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_pool_slots.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_group_id
    );

  SELECT COUNT(*) INTO v_moses_hq_request_count
  FROM public.workforce_pool_requests
  WHERE deleted_at IS NULL
    AND status NOT IN ('rejected', 'cancelled')
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_account_id,
        public.workforce_pool_requests.requesting_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_group_id,
        (SELECT a.group_id
         FROM public.accounts a
         WHERE a.id = COALESCE(
           public.workforce_pool_requests.operational_account_id,
           public.workforce_pool_requests.requesting_account_id
         )),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_group_id
    );

  RETURN jsonb_build_object(
    'plantilla_count',             v_plantilla_count,
    'vacancy_count',               v_vacancy_count,
    'hr_emploc_count',             v_hr_emploc_count,
    'total_count',                 v_plantilla_count + v_vacancy_count + v_hr_emploc_count,
    'moses_hq_pool_count',         v_moses_hq_pool_count,
    'moses_hq_assignment_count',   v_moses_hq_assign_count,
    'moses_hq_open_slot_count',    v_moses_hq_open_slot_count,
    'moses_hq_request_count',      v_moses_hq_request_count
  );
END;
$function$;

COMMENT ON FUNCTION public.fn_get_archive_impact_preview(uuid, uuid) IS
  'Returns counts of active records that would be affected by each module archive, '
  'optionally scoped by operational group (p_group_id) and/or account (p_account_id). '
  'Super Admin only. No data is modified.';

REVOKE ALL ON FUNCTION public.fn_get_archive_impact_preview(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_get_archive_impact_preview(uuid, uuid) TO authenticated, service_role;


-- ── §2. fn_archive_plantilla_data ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_archive_plantilla_data(
  p_reason     text,
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id          uuid;
  v_caller_name        text;
  v_batch_id           uuid := gen_random_uuid();
  v_now                timestamptz := now();
  v_plantilla_count    integer := 0;
  v_slots_count        integer := 0;

  -- Moses HQ cascades
  v_assign_count       integer := 0;
  v_slot_review_count  integer := 0;
  v_req_item_count     integer := 0;
  v_request_count      integer := 0;
  v_coverage_count     integer := 0;
  v_pool_slot_count    integer := 0;
  v_pool_vacancy_count integer := 0;
  v_moses_hq_count     integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only'
      USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR LENGTH(TRIM(p_reason)) < 10 THEN
    RAISE EXCEPTION 'archive_reason must be at least 10 characters'
      USING ERRCODE = '22000';
  END IF;

  v_caller_id   := public.get_current_profile_id();
  v_caller_name := public.get_my_full_name();

  -- Archive Plantilla rows
  UPDATE public.plantilla
  SET
    is_archived         = true,
    archived_at         = v_now,
    archived_by         = v_caller_id,
    archive_reason      = p_reason,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE is_deleted = false
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.plantilla.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.plantilla.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.plantilla.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.plantilla.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_plantilla_count = ROW_COUNT;

  -- Close open Plantilla Slots
  UPDATE public.plantilla_slots
  SET
    slot_status         = 'closed',
    closed_at           = v_now,
    closed_by           = v_caller_id,
    closure_reason_code = 'QA_RESET',
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE slot_status <> 'closed'
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.plantilla_slots.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.plantilla_slots.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.plantilla_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.plantilla_slots.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.plantilla_slots.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slots_count = ROW_COUNT;

  -- Deactivate active Employee Store Allocations for archived plantilla
  UPDATE public.employee_store_allocations
  SET
    is_active           = false,
    effective_end       = COALESCE(effective_end, CURRENT_DATE),
    qa_archive_batch_id = v_batch_id
  WHERE is_active = true
    AND plantilla_id IN (
      SELECT id FROM public.plantilla WHERE qa_archive_batch_id = v_batch_id
    );

  -- CASCADE: MOSES HQ
  -- 1. WORKFORCE ASSIGNMENTS
  UPDATE public.workforce_assignments
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_assignments.assigned_account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT a3.group_id
         FROM public.plantilla p
         JOIN public.accounts a3 ON a3.id = p.account_id
         WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_assign_count = ROW_COUNT;

  -- 2. POOL REQUEST ITEMS
  UPDATE public.workforce_pool_request_items
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_account_id, wpr.requesting_account_id, s.account_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_group_id, a.group_id, s.group_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.accounts a ON a.id = COALESCE(wpr.operational_account_id, wpr.requesting_account_id)
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_req_item_count = ROW_COUNT;

  -- 3. SLOT REVIEWS
  UPDATE public.workforce_slot_reviews
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT wps.account_id FROM public.workforce_pool_slots wps WHERE wps.vcode = public.workforce_slot_reviews.vcode LIMIT 1)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(v.group_id, a.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a ON a.id = v.account_id
         WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT a2.group_id
         FROM public.plantilla p
         JOIN public.accounts a2 ON a2.id = p.account_id
         WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT COALESCE(wps.group_id, a3.group_id)
         FROM public.workforce_pool_slots wps
         LEFT JOIN public.accounts a3 ON a3.id = wps.account_id
         WHERE wps.vcode = public.workforce_slot_reviews.vcode
         LIMIT 1)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slot_review_count = ROW_COUNT;

  -- 4. POOL SLOTS
  UPDATE public.workforce_pool_slots
  SET
    is_active           = false,
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_pool_slots.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_pool_slot_count = ROW_COUNT;

  -- 5. POOL REQUESTS
  UPDATE public.workforce_pool_requests
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_account_id,
        public.workforce_pool_requests.requesting_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_group_id,
        (SELECT a.group_id
         FROM public.accounts a
         WHERE a.id = COALESCE(
           public.workforce_pool_requests.operational_account_id,
           public.workforce_pool_requests.requesting_account_id
         )),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_request_count = ROW_COUNT;

  -- 6. VACANCY COVERAGE
  UPDATE public.vacancy_coverage
  SET
    archived_at         = v_now,
    archived_by         = v_caller_id,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE archived_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancy_coverage.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_coverage_count = ROW_COUNT;

  -- 7. POOL VACANCIES
  UPDATE public.vacancies
  SET
    is_archived         = true,
    archived_at         = v_now,
    archived_by_id      = v_caller_id,
    archived_by         = v_caller_name,
    archive_reason      = p_reason,
    status              = 'Archived',
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE is_pool_vacancy = true
    AND deleted_at IS NULL
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancies.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.vacancies.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancies.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancies.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.vacancies.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_pool_vacancy_count = ROW_COUNT;

  v_moses_hq_count := v_assign_count + v_slot_review_count + v_req_item_count
                    + v_request_count + v_coverage_count + v_pool_slot_count
                    + v_pool_vacancy_count;

  -- Register batch
  INSERT INTO public.system_archive_batches
    (archive_batch_id, action_type, reason, executed_by, executed_at,
     rollback_deadline, plantilla_count, vacancy_count, hr_emploc_count,
     moses_hq_count, status)
  VALUES
    (v_batch_id, 'plantilla', p_reason, v_caller_id, v_now,
     public.fn_compute_rollback_deadline(v_now, 72),
     v_plantilla_count, 0, 0, v_moses_hq_count, 'ACTIVE');

  -- Audit
  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, archived_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('plantilla_archive', v_batch_id, 'qa_archive', v_caller_id, p_reason, v_batch_id,
     jsonb_build_object(
       'archive_batch_id',        v_batch_id,
       'action_type',             'plantilla',
       'executed_by',             v_caller_id,
       'executed_at',             v_now,
       'reason',                  p_reason,
       'group_id',                p_group_id,
       'account_id',              p_account_id,
       'plantilla_count',         v_plantilla_count,
       'slots_count',             v_slots_count,
       'moses_hq_cascade',        true,
       'assignment_count',        v_assign_count,
       'slot_review_count',       v_slot_review_count,
       'request_item_count',      v_req_item_count,
       'request_count',           v_request_count,
       'coverage_count',          v_coverage_count,
       'pool_slot_count',         v_pool_slot_count,
       'pool_vacancy_count',      v_pool_vacancy_count,
       'moses_hq_count',          v_moses_hq_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id',        v_batch_id,
    'plantilla_count',         v_plantilla_count,
    'slots_count',             v_slots_count,
    'moses_hq_count',          v_moses_hq_count,
    'assignment_count',        v_assign_count,
    'slot_review_count',       v_slot_review_count,
    'request_item_count',      v_req_item_count,
    'request_count',           v_request_count,
    'coverage_count',          v_coverage_count,
    'pool_slot_count',         v_pool_slot_count,
    'pool_vacancy_count',      v_pool_vacancy_count,
    'executed_by',             v_caller_id,
    'executed_at',             v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_archive_plantilla_data(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_plantilla_data(text, uuid, uuid) TO authenticated, service_role;


-- ── §3. fn_archive_vacancy_data ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_archive_vacancy_data(
  p_reason     text,
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id       uuid;
  v_caller_name     text;
  v_batch_id        uuid := gen_random_uuid();
  v_now             timestamptz := now();
  v_vacancy_count   integer := 0;
  v_hc_count        integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only'
      USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR LENGTH(TRIM(p_reason)) < 10 THEN
    RAISE EXCEPTION 'archive_reason must be at least 10 characters'
      USING ERRCODE = '22000';
  END IF;

  v_caller_id   := public.get_current_profile_id();
  v_caller_name := public.get_my_full_name();

  -- Archive Vacancies
  UPDATE public.vacancies
  SET
    is_archived         = true,
    archived_at         = v_now,
    archived_by_id      = v_caller_id,
    archived_by         = v_caller_name,
    archive_reason      = p_reason,
    status              = 'Archived',
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancies.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.vacancies.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancies.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancies.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.vacancies.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_vacancy_count = ROW_COUNT;

  -- Archive Headcount Requests (pipeline vacancy representation)
  UPDATE public.headcount_requests
  SET
    is_archived         = true,
    archived_at         = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE is_archived = false
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.headcount_requests.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.headcount_requests.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.headcount_requests.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.headcount_requests.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.headcount_requests.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_hc_count = ROW_COUNT;

  -- Register batch
  INSERT INTO public.system_archive_batches
    (archive_batch_id, action_type, reason, executed_by, executed_at,
     rollback_deadline, plantilla_count, vacancy_count, hr_emploc_count, status)
  VALUES
    (v_batch_id, 'vacancy', p_reason, v_caller_id, v_now,
     public.fn_compute_rollback_deadline(v_now, 72), 0, v_vacancy_count, 0, 'ACTIVE');

  -- Audit
  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, archived_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('vacancy_archive', v_batch_id, 'qa_archive', v_caller_id, p_reason, v_batch_id,
     jsonb_build_object(
       'archive_batch_id',        v_batch_id,
       'action_type',             'vacancy',
       'executed_by',             v_caller_id,
       'executed_at',             v_now,
       'reason',                  p_reason,
       'group_id',                p_group_id,
       'account_id',              p_account_id,
       'vacancy_count',           v_vacancy_count,
       'headcount_request_count', v_hc_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id',          v_batch_id,
    'vacancy_count',             v_vacancy_count,
    'headcount_request_count',   v_hc_count,
    'executed_by',               v_caller_id,
    'executed_at',               v_now
  );
END;
$function$;

COMMENT ON FUNCTION public.fn_archive_vacancy_data(text, uuid, uuid) IS
  'Archives active Vacancies and Headcount Requests, optionally scoped by p_group_id and/or p_account_id. '
  'Registers one system_archive_batches row for rollback tracking. '
  'Super Admin only. Reason >= 10 characters required.';

REVOKE ALL ON FUNCTION public.fn_archive_vacancy_data(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_vacancy_data(text, uuid, uuid) TO authenticated, service_role;


-- ── §4. fn_archive_hr_emploc_data ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_archive_hr_emploc_data(
  p_reason     text,
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id       uuid;
  v_batch_id        uuid := gen_random_uuid();
  v_now             timestamptz := now();
  v_hr_emploc_count integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only'
      USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR LENGTH(TRIM(p_reason)) < 10 THEN
    RAISE EXCEPTION 'archive_reason must be at least 10 characters'
      USING ERRCODE = '22000';
  END IF;

  v_caller_id := public.get_current_profile_id();

  -- Archive HR Emploc rows (uses deleted_at as the exclusion mechanism)
  UPDATE public.hr_emploc
  SET
    deleted_at          = v_now,
    qa_archived_at      = v_now,
    qa_archived_by      = v_caller_id,
    qa_archive_reason   = p_reason,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.hr_emploc.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.hr_emploc.store_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.hr_emploc.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.hr_emploc.store_id),
        (SELECT COALESCE(v.group_id, a3.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a3 ON a3.id = v.account_id
         WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_hr_emploc_count = ROW_COUNT;

  -- Register batch
  INSERT INTO public.system_archive_batches
    (archive_batch_id, action_type, reason, executed_by, executed_at,
     rollback_deadline, plantilla_count, vacancy_count, hr_emploc_count, status)
  VALUES
    (v_batch_id, 'hr_emploc', p_reason, v_caller_id, v_now,
     public.fn_compute_rollback_deadline(v_now, 72), 0, 0, v_hr_emploc_count, 'ACTIVE');

  -- Audit
  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, archived_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('hr_emploc_archive', v_batch_id, 'qa_archive', v_caller_id, p_reason, v_batch_id,
     jsonb_build_object(
       'archive_batch_id',   v_batch_id,
       'action_type',        'hr_emploc',
       'executed_by',        v_caller_id,
       'executed_at',        v_now,
       'reason',             p_reason,
       'group_id',           p_group_id,
       'account_id',         p_account_id,
       'hr_emploc_count',    v_hr_emploc_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id',   v_batch_id,
    'hr_emploc_count',    v_hr_emploc_count,
    'executed_by',        v_caller_id,
    'executed_at',        v_now
  );
END;
$function$;

COMMENT ON FUNCTION public.fn_archive_hr_emploc_data(text, uuid, uuid) IS
  'Archives active HR Emploc rows (sets deleted_at), optionally scoped by p_group_id and/or p_account_id. '
  'Registers one system_archive_batches row for rollback tracking. '
  'Super Admin only. Reason >= 10 characters required.';

REVOKE ALL ON FUNCTION public.fn_archive_hr_emploc_data(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_hr_emploc_data(text, uuid, uuid) TO authenticated, service_role;


-- ── §5. fn_archive_moses_hq_data ──────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_archive_moses_hq_data(
  p_reason     text,
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id          uuid;
  v_caller_name        text;
  v_batch_id           uuid := gen_random_uuid();
  v_now                timestamptz := now();
  v_assign_count       integer := 0;
  v_slot_review_count  integer := 0;
  v_req_item_count     integer := 0;
  v_request_count      integer := 0;
  v_coverage_count     integer := 0;
  v_slot_count         integer := 0;
  v_pool_vacancy_count integer := 0;
  v_moses_hq_count     integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only'
      USING ERRCODE = '42501';
  END IF;

  IF p_reason IS NULL OR LENGTH(TRIM(p_reason)) < 10 THEN
    RAISE EXCEPTION 'archive_reason must be at least 10 characters'
      USING ERRCODE = '22000';
  END IF;

  v_caller_id   := public.get_current_profile_id();
  v_caller_name := public.get_my_full_name();

  -- 1. WORKFORCE ASSIGNMENTS
  UPDATE public.workforce_assignments
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_assignments.assigned_account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT a3.group_id
         FROM public.plantilla p
         JOIN public.accounts a3 ON a3.id = p.account_id
         WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_assign_count = ROW_COUNT;

  -- 2. POOL REQUEST ITEMS
  UPDATE public.workforce_pool_request_items
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_account_id, wpr.requesting_account_id, s.account_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_group_id, a.group_id, s.group_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.accounts a ON a.id = COALESCE(wpr.operational_account_id, wpr.requesting_account_id)
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_req_item_count = ROW_COUNT;

  -- 3. SLOT REVIEWS
  UPDATE public.workforce_slot_reviews
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT wps.account_id FROM public.workforce_pool_slots wps WHERE wps.vcode = public.workforce_slot_reviews.vcode LIMIT 1)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(v.group_id, a.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a ON a.id = v.account_id
         WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT a2.group_id
         FROM public.plantilla p
         JOIN public.accounts a2 ON a2.id = p.account_id
         WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT COALESCE(wps.group_id, a3.group_id)
         FROM public.workforce_pool_slots wps
         LEFT JOIN public.accounts a3 ON a3.id = wps.account_id
         WHERE wps.vcode = public.workforce_slot_reviews.vcode
         LIMIT 1)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slot_review_count = ROW_COUNT;

  -- 4. POOL SLOTS
  UPDATE public.workforce_pool_slots
  SET
    is_active           = false,
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_pool_slots.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slot_count = ROW_COUNT;

  -- 5. POOL REQUESTS
  UPDATE public.workforce_pool_requests
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_account_id,
        public.workforce_pool_requests.requesting_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_group_id,
        (SELECT a.group_id
         FROM public.accounts a
         WHERE a.id = COALESCE(
           public.workforce_pool_requests.operational_account_id,
           public.workforce_pool_requests.requesting_account_id
         )),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_request_count = ROW_COUNT;

  -- 6. VACANCY COVERAGE
  UPDATE public.vacancy_coverage
  SET
    archived_at         = v_now,
    archived_by         = v_caller_id,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE archived_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancy_coverage.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_coverage_count = ROW_COUNT;

  -- 7. POOL VACANCIES
  UPDATE public.vacancies
  SET
    is_archived         = true,
    archived_at         = v_now,
    archived_by_id      = v_caller_id,
    archived_by         = v_caller_name,
    archive_reason      = p_reason,
    status              = 'Archived',
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE is_pool_vacancy = true
    AND deleted_at IS NULL
    AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancies.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.vacancies.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancies.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancies.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.vacancies.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_pool_vacancy_count = ROW_COUNT;

  v_moses_hq_count := v_assign_count + v_slot_review_count + v_req_item_count
                    + v_request_count + v_coverage_count + v_slot_count
                    + v_pool_vacancy_count;

  -- Register batch
  INSERT INTO public.system_archive_batches
    (archive_batch_id, action_type, reason, executed_by, executed_at,
     rollback_deadline, plantilla_count, vacancy_count, hr_emploc_count,
     moses_hq_count, status)
  VALUES
    (v_batch_id, 'moses_hq', p_reason, v_caller_id, v_now,
     public.fn_compute_rollback_deadline(v_now, 72),
     0, 0, 0, v_moses_hq_count, 'ACTIVE');

  -- Audit
  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, archived_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('moses_hq_archive', v_batch_id, 'qa_archive', v_caller_id, p_reason, v_batch_id,
     jsonb_build_object(
       'archive_batch_id',        v_batch_id,
       'action_type',             'moses_hq',
       'executed_by',             v_caller_id,
       'executed_at',             v_now,
       'reason',                  p_reason,
       'group_id',                p_group_id,
       'account_id',              p_account_id,
       'assignment_count',        v_assign_count,
       'slot_review_count',       v_slot_review_count,
       'request_item_count',      v_req_item_count,
       'request_count',           v_request_count,
       'coverage_count',          v_coverage_count,
       'slot_count',              v_slot_count,
       'pool_vacancy_count',      v_pool_vacancy_count,
       'moses_hq_count',          v_moses_hq_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id',        v_batch_id,
    'moses_hq_count',          v_moses_hq_count,
    'assignment_count',        v_assign_count,
    'slot_review_count',       v_slot_review_count,
    'request_item_count',      v_req_item_count,
    'request_count',           v_request_count,
    'coverage_count',          v_coverage_count,
    'slot_count',              v_slot_count,
    'pool_vacancy_count',      v_pool_vacancy_count,
    'executed_by',             v_caller_id,
    'executed_at',             v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_archive_moses_hq_data(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_moses_hq_data(text, uuid, uuid) TO authenticated, service_role;


-- ── §6. fn_archive_all_operational_data ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_archive_all_operational_data(
  p_reason     text DEFAULT 'QA Reset Archive'::text,
  p_group_id   uuid DEFAULT NULL,
  p_account_id uuid DEFAULT NULL
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id          uuid;
  v_caller_name        text;
  v_batch_id           uuid := gen_random_uuid();
  v_now                timestamptz := now();
  v_plantilla_count    integer := 0;
  v_vacancy_count      integer := 0;
  v_hr_emploc_count    integer := 0;
  v_slots_count        integer := 0;
  v_hc_count           integer := 0;
  v_assign_count       integer := 0;
  v_slot_review_count  integer := 0;
  v_req_item_count     integer := 0;
  v_request_count      integer := 0;
  v_coverage_count     integer := 0;
  v_pool_slot_count    integer := 0;
  v_moses_hq_count     integer := 0;
BEGIN
  IF NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Access Denied: Super Admin only' USING ERRCODE = '42501';
  END IF;
  IF p_reason IS NULL OR LENGTH(TRIM(p_reason)) < 10 THEN
    RAISE EXCEPTION 'archive_reason must be at least 10 characters' USING ERRCODE = '22000';
  END IF;

  v_caller_id   := public.get_current_profile_id();
  v_caller_name := public.get_my_full_name();

  -- MODULE 1: PLANTILLA
  UPDATE public.plantilla
  SET is_archived = true, archived_at = v_now, archived_by = v_caller_id, archive_reason = p_reason,
      qa_archive_batch_id = v_batch_id, updated_at = v_now, updated_by = v_caller_id
  WHERE is_deleted = false AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.plantilla.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.plantilla.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.plantilla.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.plantilla.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_plantilla_count = ROW_COUNT;

  -- Deactivate active Employee Store Allocations for archived plantilla
  UPDATE public.employee_store_allocations
  SET
    is_active           = false,
    effective_end       = COALESCE(effective_end, CURRENT_DATE),
    qa_archive_batch_id = v_batch_id
  WHERE is_active = true
    AND plantilla_id IN (
      SELECT id FROM public.plantilla WHERE qa_archive_batch_id = v_batch_id
    );

  -- MODULE 2: VACANCIES (all, incl. pool vacancies)
  UPDATE public.vacancies
  SET is_archived = true, archived_at = v_now, archived_by_id = v_caller_id, archived_by = v_caller_name,
      archive_reason = p_reason, status = 'Archived', qa_archive_batch_id = v_batch_id,
      updated_at = v_now, updated_by = v_caller_id
  WHERE deleted_at IS NULL AND (is_archived = false OR is_archived IS NULL)
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancies.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.vacancies.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancies.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancies.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.vacancies.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_vacancy_count = ROW_COUNT;

  -- MODULE 3: HR EMPLOC
  UPDATE public.hr_emploc
  SET deleted_at = v_now, qa_archived_at = v_now, qa_archived_by = v_caller_id,
      qa_archive_reason = p_reason, qa_archive_batch_id = v_batch_id,
      updated_at = v_now, updated_by = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.hr_emploc.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.hr_emploc.store_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.hr_emploc.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.hr_emploc.store_id),
        (SELECT COALESCE(v.group_id, a3.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a3 ON a3.id = v.account_id
         WHERE v.id = public.hr_emploc.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_hr_emploc_count = ROW_COUNT;

  -- MODULE 4: PLANTILLA SLOTS
  UPDATE public.plantilla_slots
  SET slot_status = 'closed', closed_at = v_now, closed_by = v_caller_id,
      closure_reason_code = 'QA_RESET', qa_archive_batch_id = v_batch_id,
      updated_at = v_now, updated_by = v_caller_id
  WHERE slot_status <> 'closed'
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.plantilla_slots.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.plantilla_slots.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.plantilla_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.plantilla_slots.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.plantilla_slots.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slots_count = ROW_COUNT;

  -- MODULE 5: HEADCOUNT REQUESTS
  UPDATE public.headcount_requests
  SET is_archived = true, archived_at = v_now, qa_archive_batch_id = v_batch_id, updated_at = v_now
  WHERE is_archived = false
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.headcount_requests.account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.headcount_requests.store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.headcount_requests.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.headcount_requests.account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.headcount_requests.store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_hc_count = ROW_COUNT;

  -- MODULE 6: MOSES HQ (pool vacancies already archived in MODULE 2)
  UPDATE public.workforce_assignments
  SET deleted_at = v_now, qa_archive_batch_id = v_batch_id, updated_at = v_now, updated_by = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_assignments.assigned_group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_assignments.assigned_account_id),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_assignments.assigned_store_id),
        (SELECT a3.group_id
         FROM public.plantilla p
         JOIN public.accounts a3 ON a3.id = p.account_id
         WHERE p.id = public.workforce_assignments.employee_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_assign_count = ROW_COUNT;

  UPDATE public.workforce_slot_reviews
  SET deleted_at = v_now, qa_archive_batch_id = v_batch_id, updated_at = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT p.account_id FROM public.plantilla p WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT wps.account_id FROM public.workforce_pool_slots wps WHERE wps.vcode = public.workforce_slot_reviews.vcode LIMIT 1)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(v.group_id, a.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a ON a.id = v.account_id
         WHERE v.id = public.workforce_slot_reviews.vacancy_id),
        (SELECT a2.group_id
         FROM public.plantilla p
         JOIN public.accounts a2 ON a2.id = p.account_id
         WHERE p.id = public.workforce_slot_reviews.previous_employee_id),
        (SELECT COALESCE(wps.group_id, a3.group_id)
         FROM public.workforce_pool_slots wps
         LEFT JOIN public.accounts a3 ON a3.id = wps.account_id
         WHERE wps.vcode = public.workforce_slot_reviews.vcode
         LIMIT 1)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_slot_review_count = ROW_COUNT;

  UPDATE public.workforce_pool_request_items
  SET deleted_at = v_now, qa_archive_batch_id = v_batch_id, updated_at = v_now
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_account_id, wpr.requesting_account_id, s.account_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        (SELECT COALESCE(wpr.operational_group_id, a.group_id, s.group_id)
         FROM public.workforce_pool_requests wpr
         LEFT JOIN public.accounts a ON a.id = COALESCE(wpr.operational_account_id, wpr.requesting_account_id)
         LEFT JOIN public.stores s ON s.id = wpr.requesting_store_id
         WHERE wpr.id = public.workforce_pool_request_items.request_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_request_items.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_req_item_count = ROW_COUNT;

  UPDATE public.workforce_pool_requests
  SET deleted_at = v_now, qa_archive_batch_id = v_batch_id, updated_at = v_now, updated_by = v_caller_id
  WHERE deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_account_id,
        public.workforce_pool_requests.requesting_account_id,
        (SELECT s.account_id FROM public.stores s WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_requests.operational_group_id,
        (SELECT a.group_id
         FROM public.accounts a
         WHERE a.id = COALESCE(
           public.workforce_pool_requests.operational_account_id,
           public.workforce_pool_requests.requesting_account_id
         )),
        (SELECT COALESCE(s.group_id, a2.group_id)
         FROM public.stores s
         LEFT JOIN public.accounts a2 ON a2.id = s.account_id
         WHERE s.id = public.workforce_pool_requests.requesting_store_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_request_count = ROW_COUNT;

  UPDATE public.vacancy_coverage
  SET archived_at = v_now, archived_by = v_caller_id, qa_archive_batch_id = v_batch_id,
      updated_at = v_now, updated_by = v_caller_id
  WHERE archived_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.vacancy_coverage.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.vacancy_coverage.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.vacancy_coverage.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_coverage_count = ROW_COUNT;

  UPDATE public.workforce_pool_slots
  SET is_active = false, deleted_at = v_now, qa_archive_batch_id = v_batch_id,
      updated_at = v_now, updated_by = v_caller_id
  WHERE is_active = true AND deleted_at IS NULL
    AND (
      p_account_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.account_id,
        (SELECT v.account_id FROM public.vacancies v WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_account_id
    )
    AND (
      p_group_id IS NULL
      OR COALESCE(
        public.workforce_pool_slots.group_id,
        (SELECT a.group_id FROM public.accounts a WHERE a.id = public.workforce_pool_slots.account_id),
        (SELECT COALESCE(v.group_id, a2.group_id)
         FROM public.vacancies v
         LEFT JOIN public.accounts a2 ON a2.id = v.account_id
         WHERE v.id = public.workforce_pool_slots.vacancy_id)
      ) = p_group_id
    );
  GET DIAGNOSTICS v_pool_slot_count = ROW_COUNT;

  v_moses_hq_count := v_assign_count + v_slot_review_count + v_req_item_count
                    + v_request_count + v_coverage_count + v_pool_slot_count;

  INSERT INTO public.system_archive_batches
    (archive_batch_id, action_type, reason, executed_by, executed_at,
     rollback_deadline, plantilla_count, vacancy_count, hr_emploc_count, moses_hq_count, status)
  VALUES
    (v_batch_id, 'qa_reset', p_reason, v_caller_id, v_now,
     public.fn_compute_rollback_deadline(v_now, 72),
     v_plantilla_count, v_vacancy_count, v_hr_emploc_count, v_moses_hq_count, 'ACTIVE');

  INSERT INTO public.archival_audit_logs
    (module, record_id, action_type, archived_by, reason, archive_batch_id, payload_snapshot)
  VALUES
    ('qa_reset_enterprise', v_batch_id, 'qa_archive', v_caller_id, p_reason, v_batch_id,
     jsonb_build_object(
       'archive_batch_id', v_batch_id, 'action_type', 'qa_reset',
       'executed_by', v_caller_id, 'executed_at', v_now, 'reason', p_reason,
       'group_id', p_group_id, 'account_id', p_account_id,
       'plantilla_count', v_plantilla_count, 'vacancy_count', v_vacancy_count,
       'hr_emploc_count', v_hr_emploc_count, 'slots_count', v_slots_count,
       'headcount_request_count', v_hc_count,
       'moses_hq_assignment_count', v_assign_count, 'moses_hq_slot_review_count', v_slot_review_count,
       'moses_hq_req_item_count', v_req_item_count, 'moses_hq_request_count', v_request_count,
       'moses_hq_coverage_count', v_coverage_count, 'moses_hq_pool_slot_count', v_pool_slot_count,
       'moses_hq_count', v_moses_hq_count
     ));

  RETURN jsonb_build_object(
    'archive_batch_id', v_batch_id, 'plantilla_count', v_plantilla_count,
    'vacancy_count', v_vacancy_count, 'hr_emploc_count', v_hr_emploc_count,
    'slots_count', v_slots_count, 'headcount_request_count', v_hc_count,
    'moses_hq_count', v_moses_hq_count, 'moses_hq_assignment_count', v_assign_count,
    'moses_hq_request_count', v_request_count, 'moses_hq_pool_slot_count', v_pool_slot_count,
    'executed_by', v_caller_id, 'executed_at', v_now
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_archive_all_operational_data(text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_all_operational_data(text, uuid, uuid) TO authenticated, service_role;

COMMIT;
