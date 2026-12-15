-- Migration: 20262701000124_fix_qa_reset_close_coverage_slots.sql
-- Description: Close coverage_slots and dissolve coverage_groups in fn_archive_all_operational_data (QA Reset)

BEGIN;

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

  -- MODULE 4B: COVERAGE SLOTS & COVERAGE GROUPS
  UPDATE public.coverage_slots cs
  SET slot_status = 'closed'
  WHERE cs.slot_status <> 'closed'
    AND EXISTS (
      SELECT 1
      FROM public.coverage_groups cg
      LEFT JOIN public.accounts a ON a.id = cg.account_id
      WHERE cg.id = cs.coverage_group_id
        AND (p_account_id IS NULL OR cg.account_id = p_account_id)
        AND (p_group_id IS NULL OR a.group_id = p_group_id)
    );

  UPDATE public.coverage_groups cg
  SET status = 'dissolved'
  WHERE cg.status <> 'dissolved'
    AND (p_account_id IS NULL OR cg.account_id = p_account_id)
    AND (
      p_group_id IS NULL
      OR (SELECT a.group_id FROM public.accounts a WHERE a.id = cg.account_id) = p_group_id
    );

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

