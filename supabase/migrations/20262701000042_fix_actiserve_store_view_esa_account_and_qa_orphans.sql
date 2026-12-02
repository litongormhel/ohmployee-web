-- =============================================================================
-- Migration: 20262701000042_fix_actiserve_store_view_esa_account_and_qa_orphans.sql
-- Purpose:
--   1. Surgically patch public.update_plantilla_schedule (based on 20262606000133)
--      so Step 2a/2b/2c always resolve and stamp account_id, group_id,
--      roving_group_id, active_store_count, and effective_end = NULL on
--      public.employee_store_allocations.
--   2. Backfill existing active public.employee_store_allocations rows where
--      account_id IS NULL (e.g., ACTISERVE Store 1/2/3 & Ramitch Main/White Place)
--      and clear stale effective_end on those active rows.
--   3. Rule #20 QA-reset orphan store cleanup for ACTISERVE: archive the 6
--      QA-reset orphan stores (SM Caloocan, SM Caloocan 1, SM Caloocan 2,
--      SM Kalinga, SM Manda, Trinoma) that have zero active non-archived
--      plantilla, zero active allocations, and zero open vacancies, and close
--      SM Manda's dangling occupied slot pointing to a QA-archived plantilla
--      via fn_set_slot_status (ADR Rule 1 Slot Authority).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Surgical patch: public.update_plantilla_schedule
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_plantilla_schedule(
  p_plantilla_id uuid,
  p_schedule_days text,
  p_schedule_time text,
  p_dayoff text,
  p_store_allocations jsonb DEFAULT NULL::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_emp_no text;
  v_account text;
  v_account_id uuid;
  v_group_id uuid;
  v_coverage_group_id uuid;
  v_store_count int := 1;
  v_alloc_count int := 0;
  elem jsonb;
  v_store_id text;
  v_store_uuid uuid;
  v_store_name text;
  v_vcode text;
  v_sched_days text;
  v_sched_time text;
  v_percent numeric;
  v_filled_hc numeric;
  v_row_account_id uuid;
  v_row_group_id uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required.' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role_level(), 0) < 25 THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Insufficient role level to update plantilla schedule.' USING ERRCODE = '42501';
  END IF;

  IF p_plantilla_id IS NULL THEN
    RAISE EXCEPTION 'plantilla_id cannot be null' USING ERRCODE = '22004';
  END IF;

  -- Verify employee exists and get employee_no + account + lineage IDs
  SELECT p.employee_no, p.account, p.account_id, p.coverage_group_id
  INTO v_emp_no, v_account, v_account_id, v_coverage_group_id
  FROM public.plantilla p
  WHERE p.id = p_plantilla_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plantilla record not found for id %', p_plantilla_id USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.i_have_full_access() AND NOT (v_account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Target employee is outside your assigned account scope.' USING ERRCODE = '42501';
  END IF;

  -- Resolve canonical account_id and group_id from public.accounts if missing on plantilla
  IF v_account_id IS NULL AND v_account IS NOT NULL THEN
    SELECT a.id, a.group_id
    INTO v_account_id, v_group_id
    FROM public.accounts a
    WHERE upper(a.account_name) = upper(v_account)
    LIMIT 1;
  ELSIF v_account_id IS NOT NULL THEN
    SELECT a.group_id
    INTO v_group_id
    FROM public.accounts a
    WHERE a.id = v_account_id
    LIMIT 1;
  END IF;

  -- 1. Update public.plantilla record
  UPDATE public.plantilla
  SET
    schedule_days = COALESCE(p_schedule_days, schedule_days),
    schedule = COALESCE(p_schedule_days, schedule),
    schedule_time = COALESCE(p_schedule_time, schedule_time),
    dayoff = COALESCE(p_dayoff, dayoff),
    rest_day = COALESCE(p_dayoff, rest_day),
    deployment_type = CASE
      WHEN p_store_allocations IS NOT NULL AND jsonb_array_length(p_store_allocations) > 1 THEN 'Roving'
      WHEN p_store_allocations IS NOT NULL AND jsonb_array_length(p_store_allocations) = 1 THEN 'Stationary'
      ELSE deployment_type
    END,
    updated_at = NOW()
  WHERE id = p_plantilla_id;

  -- 2. Update public.employee_store_allocations
  IF p_store_allocations IS NOT NULL AND jsonb_array_length(p_store_allocations) > 0 THEN
    v_store_count := GREATEST(1, jsonb_array_length(p_store_allocations));

    FOR elem IN SELECT * FROM jsonb_array_elements(p_store_allocations)
    LOOP
      v_store_id := NULLIF(TRIM(COALESCE(elem->>'storeId', elem->>'store_id', '')), '');
      v_store_uuid := CASE
        WHEN v_store_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN v_store_id::uuid
        ELSE NULL
      END;
      v_store_name := NULLIF(TRIM(COALESCE(elem->>'storeName', elem->>'store_name', '')), '');
      v_vcode := NULLIF(TRIM(COALESCE(elem->>'vcode', elem->>'store_code', '')), '');
      v_sched_days := COALESCE(elem->>'scheduleDays', elem->>'schedule_days', p_schedule_days);
      v_sched_time := COALESCE(elem->>'scheduleTime', elem->>'schedule_time', p_schedule_time);
      v_percent := COALESCE((elem->>'allocationPercent')::numeric, (elem->>'allocation_percent')::numeric, 100);
      v_filled_hc := ROUND(v_percent / 100.0, 4);

      -- Resolve store-level account_id / group_id fallback
      v_row_account_id := v_account_id;
      v_row_group_id := v_group_id;
      IF v_store_uuid IS NOT NULL AND (v_row_account_id IS NULL OR v_row_group_id IS NULL) THEN
        SELECT COALESCE(v_row_account_id, s.account_id), COALESCE(v_row_group_id, s.group_id)
        INTO v_row_account_id, v_row_group_id
        FROM public.stores s
        WHERE s.id = v_store_uuid
        LIMIT 1;
      ELSIF v_vcode IS NOT NULL AND (v_row_account_id IS NULL OR v_row_group_id IS NULL) THEN
        SELECT COALESCE(v_row_account_id, s.account_id), COALESCE(v_row_group_id, s.group_id)
        INTO v_row_account_id, v_row_group_id
        FROM public.stores s
        WHERE upper(s.vcode) = upper(v_vcode)
        ORDER BY s.is_active DESC, s.created_at ASC
        LIMIT 1;
      END IF;

      -- Step 2a: Update existing active allocation row
      UPDATE public.employee_store_allocations
      SET
        filled_hc = COALESCE(v_filled_hc, filled_hc),
        schedule_days = v_sched_days,
        schedule_time = v_sched_time,
        vcode = COALESCE(v_vcode, vcode),
        store_id = COALESCE(v_store_uuid, store_id),
        account_id = COALESCE(account_id, v_row_account_id),
        group_id = COALESCE(group_id, v_row_group_id),
        roving_group_id = COALESCE(roving_group_id, v_coverage_group_id),
        active_store_count = v_store_count,
        effective_end = NULL
      WHERE (plantilla_id = p_plantilla_id OR (v_emp_no IS NOT NULL AND employee_no = v_emp_no))
        AND is_active = true
        AND (
          (v_vcode IS NOT NULL AND vcode = v_vcode)
          OR (v_store_id IS NOT NULL AND store_id::text = v_store_id)
          OR (v_store_name IS NOT NULL AND store_name = v_store_name)
        );

      -- Step 2b: If no active row existed for this store, reactivate the latest inactive row
      IF NOT FOUND THEN
        UPDATE public.employee_store_allocations
        SET
          filled_hc = COALESCE(v_filled_hc, filled_hc),
          schedule_days = v_sched_days,
          schedule_time = v_sched_time,
          vcode = COALESCE(v_vcode, vcode),
          store_id = COALESCE(v_store_uuid, store_id),
          account_id = COALESCE(account_id, v_row_account_id),
          group_id = COALESCE(group_id, v_row_group_id),
          roving_group_id = COALESCE(roving_group_id, v_coverage_group_id),
          active_store_count = v_store_count,
          is_active = true,
          effective_end = NULL
        WHERE id = (
          SELECT id FROM public.employee_store_allocations
          WHERE (plantilla_id = p_plantilla_id OR (v_emp_no IS NOT NULL AND employee_no = v_emp_no))
            AND (
              (v_vcode IS NOT NULL AND vcode = v_vcode)
              OR (v_store_id IS NOT NULL AND store_id::text = v_store_id)
              OR (v_store_name IS NOT NULL AND store_name = v_store_name)
            )
          ORDER BY created_at DESC
          LIMIT 1
        );
      END IF;

      -- Step 2c: If still not found, insert fresh allocation row with canonical account_id & group_id
      IF NOT FOUND THEN
        INSERT INTO public.employee_store_allocations (
          plantilla_id,
          employee_no,
          store_id,
          store_name,
          vcode,
          account_id,
          group_id,
          roving_group_id,
          active_store_count,
          filled_hc,
          schedule_days,
          schedule_time,
          effective_start,
          effective_end,
          is_active
        ) VALUES (
          p_plantilla_id,
          v_emp_no,
          v_store_uuid,
          v_store_name,
          v_vcode,
          v_row_account_id,
          v_row_group_id,
          v_coverage_group_id,
          v_store_count,
          COALESCE(v_filled_hc, 1.0),
          v_sched_days,
          v_sched_time,
          CURRENT_DATE,
          NULL,
          true
        );
      END IF;

      v_alloc_count := v_alloc_count + 1;
    END LOOP;
  ELSE
    -- If no array of store allocations provided, update any active allocation rows with global schedule
    UPDATE public.employee_store_allocations
    SET
      schedule_days = COALESCE(p_schedule_days, schedule_days),
      schedule_time = COALESCE(p_schedule_time, schedule_time),
      account_id = COALESCE(account_id, v_account_id),
      group_id = COALESCE(group_id, v_group_id)
    WHERE (plantilla_id = p_plantilla_id OR (v_emp_no IS NOT NULL AND employee_no = v_emp_no))
      AND is_active = true;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'plantilla_id', p_plantilla_id,
    'employee_no', v_emp_no,
    'updated_allocations', v_alloc_count
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.update_plantilla_schedule(uuid, text, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_plantilla_schedule(uuid, text, text, text, jsonb) TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Backfill active employee_store_allocations missing account_id / group_id
-- -----------------------------------------------------------------------------
WITH resolved AS (
  SELECT
    esa.id AS esa_id,
    COALESCE(esa.account_id, s.account_id, p.account_id, a.id) AS resolved_account_id,
    COALESCE(esa.group_id, s.group_id, a.group_id) AS resolved_group_id,
    COALESCE(esa.roving_group_id, p.coverage_group_id) AS resolved_roving_group_id,
    (
      SELECT GREATEST(1, COUNT(*)::int)
      FROM public.employee_store_allocations esa2
      WHERE esa2.plantilla_id = esa.plantilla_id
        AND esa2.is_active = true
    ) AS resolved_store_count
  FROM public.employee_store_allocations esa
  LEFT JOIN public.stores s ON s.id = esa.store_id
  LEFT JOIN public.plantilla p ON p.id = esa.plantilla_id
  LEFT JOIN public.accounts a ON a.id = COALESCE(s.account_id, p.account_id)
    OR (s.account_id IS NULL AND p.account_id IS NULL AND upper(a.account_name) = upper(p.account))
  WHERE esa.is_active = true
    AND (
      esa.account_id IS NULL
      OR esa.group_id IS NULL
      OR esa.effective_end IS NOT NULL
    )
)
UPDATE public.employee_store_allocations esa
SET
  account_id = COALESCE(esa.account_id, r.resolved_account_id),
  group_id = COALESCE(esa.group_id, r.resolved_group_id),
  roving_group_id = COALESCE(esa.roving_group_id, r.resolved_roving_group_id),
  active_store_count = GREATEST(COALESCE(esa.active_store_count, 1), r.resolved_store_count),
  effective_end = NULL
FROM resolved r
WHERE esa.id = r.esa_id;

-- -----------------------------------------------------------------------------
-- 3. Rule #20 QA-reset orphan store cleanup for ACTISERVE
--    Close dangling occupied slot pointing to a QA-archived plantilla on
--    SM Manda (VCAG5_0070) via fn_set_slot_status, then archive the 6 QA-reset
--    orphan stores ONLY when they hold zero active non-archived personnel,
--    zero active allocations, and zero open vacancies.
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_slot record;
  v_res jsonb;
BEGIN
  -- 3a. Release & close any occupied slot on ACTISERVE QA-orphan stores whose occupant is QA-archived
  FOR v_slot IN
    SELECT ps.id AS slot_id, ps.legacy_vcode
    FROM public.plantilla_slots ps
    JOIN public.stores s ON s.id = ps.store_id
    JOIN public.accounts a ON a.id = s.account_id
    JOIN public.plantilla p ON p.id = ps.current_occupant_plantilla_id
    WHERE upper(a.account_name) = 'ACTISERVE'
      AND s.vcode IN ('VCAG5_0069', 'VCAG5_0070', 'VCAG5_0071', 'VCAG5_0072', 'VCAG5_0073', 'ACT-G5-004')
      AND ps.slot_status IN ('occupied', 'filled')
      AND COALESCE(p.is_archived, false) = true
      AND p.qa_archive_batch_id IS NOT NULL
  LOOP
    -- Step 1: occupied -> open via fn_set_slot_status
    v_res := public.fn_set_slot_status(
      p_slot_id => v_slot.slot_id,
      p_new_status => 'open',
      p_reason_code => 'QA_RESET',
      p_performed_by => NULL,
      p_remarks => 'Release dangling slot held by QA-archived plantilla (20262701000042)'
    );
    IF COALESCE(v_res->>'status', '') = 'blocked' THEN
      RAISE EXCEPTION 'Failed to release QA-archived slot %: %', v_slot.slot_id, v_res;
    END IF;

    -- Step 2: open -> closed via fn_set_slot_status
    v_res := public.fn_set_slot_status(
      p_slot_id => v_slot.slot_id,
      p_new_status => 'closed',
      p_reason_code => 'STORE_CLOSED',
      p_performed_by => NULL,
      p_remarks => 'Close QA-reset orphan store slot (20262701000042)'
    );
    IF COALESCE(v_res->>'status', '') = 'blocked' THEN
      RAISE EXCEPTION 'Failed to close QA-reset slot %: %', v_slot.slot_id, v_res;
    END IF;

    -- Ensure any legacy closed/archived vacancy on that slot vcode is not accidentally reopened
    IF v_slot.legacy_vcode IS NOT NULL THEN
      UPDATE public.vacancies
      SET status = 'Closed', is_archived = true, updated_at = NOW()
      WHERE vcode = v_slot.legacy_vcode
        AND NOT EXISTS (
          SELECT 1 FROM public.plantilla_slots ps2
          WHERE ps2.legacy_vcode = v_slot.legacy_vcode
            AND ps2.slot_status IN ('open', 'pipeline', 'hr_processing', 'occupied', 'filled')
        );
    END IF;
  END LOOP;

  -- 3b. Archive the 6 QA-reset orphan stores in ACTISERVE (3-way sync via fn_stores_sync_legacy_upd)
  UPDATE public.stores s
  SET
    status = 'archived',
    is_active = false,
    is_archived = true,
    archived_at = COALESCE(s.archived_at, NOW()),
    updated_at = NOW()
  FROM public.accounts a
  WHERE s.account_id = a.id
    AND upper(a.account_name) = 'ACTISERVE'
    AND s.vcode IN ('VCAG5_0069', 'VCAG5_0070', 'VCAG5_0071', 'VCAG5_0072', 'VCAG5_0073', 'ACT-G5-004')
    AND COALESCE(s.is_archived, false) = false
    -- Safety guards: only archive if genuinely orphaned (0 active staff, 0 active ESAs, 0 non-closed slots, 0 open vacancies)
    AND NOT EXISTS (
      SELECT 1 FROM public.plantilla p
      WHERE (p.store_id = s.id OR p.vcode = s.vcode)
        AND COALESCE(p.is_archived, false) = false
        AND COALESCE(p.is_deleted, false) = false
        AND p.status IN ('Active', 'On Leave', 'On-Leave', 'For Deactivation', 'Pending Deactivation')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.employee_store_allocations esa
      WHERE esa.store_id = s.id AND esa.is_active = true
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.plantilla_slots ps
      WHERE ps.store_id = s.id
        AND ps.slot_status NOT IN ('closed', 'hc_reduced')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.vacancies v
      WHERE v.vcode = s.vcode
        AND COALESCE(v.is_archived, false) = false
        AND v.status NOT IN ('Closed', 'Cancelled', 'Archived')
    );
END $$;
