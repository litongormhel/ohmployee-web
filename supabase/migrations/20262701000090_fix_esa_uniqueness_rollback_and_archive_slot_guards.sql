-- ============================================================================
-- Migration: 20262701000090_fix_esa_uniqueness_rollback_and_archive_slot_guards.sql
-- Purpose (Slice 3 — D4 + D1 + D2 + D5):
--   1. Deactivate leaked active employee_store_allocations belonging to archived
--      plantilla rows, deduplicate any remaining active (plantilla_id, store_id)
--      ties, and enforce partial unique index uq_esa_plantilla_store_active.
--   2. Surgical diff on approve_plantilla_import_batch (from ..000089):
--      deactivate prior active ESA rows by plantilla_id OR (employee_no, account_id)
--      and deduplicate import rows by upper(pir.vcode) before INSERT.
--   3. Surgical diff on rollback_plantilla_import_batch (from live ..000087):
--      exclude archived/deleted plantilla inside the store-deactivation ESA guard
--      and detach source_import_id from any batch-created store that legitimately
--      remains active.
--   4. Surgical diff on fn_archive_plantilla_data (from live ..000008):
--      deactivate active employee_store_allocations for archived plantilla rows.
--   5. Idempotent, data-conditional reconciliation:
--      - Close remaining occupied slots owned by archived plantilla (QA_RESET)
--      - Archive zero-occupant/zero-slot/zero-vacancy stores under rolled_back
--        batches (and detach source_import_id if any live store remains active)
--      - Soft-archive active coverage_group_stores links targeting archived stores
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. D4: Deactivate leaked ESA on archived plantilla, deduplicate, & lock index
-- ----------------------------------------------------------------------------
UPDATE public.employee_store_allocations esa
   SET is_active     = false,
       effective_end = COALESCE(esa.effective_end, CURRENT_DATE)
  FROM public.plantilla p
 WHERE p.id = esa.plantilla_id
   AND esa.is_active = true
   AND COALESCE(p.is_archived, false) = true;

WITH ranked AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY plantilla_id, store_id
      ORDER BY created_at DESC NULLS LAST, id DESC
    ) AS rn
  FROM public.employee_store_allocations
  WHERE is_active = true
    AND plantilla_id IS NOT NULL
    AND store_id IS NOT NULL
)
UPDATE public.employee_store_allocations esa
   SET is_active     = false,
       effective_end = COALESCE(esa.effective_end, CURRENT_DATE)
  FROM ranked r
 WHERE r.id = esa.id
   AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_esa_plantilla_store_active
  ON public.employee_store_allocations (plantilla_id, store_id)
  WHERE is_active = true
    AND plantilla_id IS NOT NULL
    AND store_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. D2: Close occupied slots whose occupant plantilla is archived (QA_RESET)
-- ----------------------------------------------------------------------------
UPDATE public.plantilla_slots ps
   SET slot_status                   = 'closed',
       current_occupant_plantilla_id = NULL,
       closed_at                     = COALESCE(ps.closed_at, p.archived_at, now()),
       closed_by                     = COALESCE(ps.closed_by, p.archived_by),
       closure_reason_code           = COALESCE(ps.closure_reason_code, 'QA_RESET'),
       qa_archive_batch_id           = COALESCE(ps.qa_archive_batch_id, p.qa_archive_batch_id),
       updated_at                    = now()
  FROM public.plantilla p
 WHERE ps.current_occupant_plantilla_id = p.id
   AND ps.slot_status = 'occupied'
   AND COALESCE(p.is_archived, false) = true;

-- ----------------------------------------------------------------------------
-- 3. D1: Reconcile active stores attached to rolled_back/rejected/failed batches
-- ----------------------------------------------------------------------------
UPDATE public.stores st
   SET is_active   = false,
       is_archived = true,
       status      = 'archived',
       archived_at = COALESCE(st.archived_at, now()),
       updated_at  = now()
  FROM public.plantilla_import_batches b
 WHERE b.id = st.source_import_id
   AND st.is_active = true
   AND b.status IN ('rolled_back', 'rejected', 'rollback_failed')
   AND NOT EXISTS (
     SELECT 1 FROM public.plantilla p
      WHERE p.store_id = st.id
        AND COALESCE(p.is_archived, false) = false
        AND COALESCE(p.is_deleted, false) = false
        AND p.status IN ('Active', 'On-Leave', 'On Leave', 'Pending Deactivation', 'For Deactivation')
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.employee_store_allocations a
     JOIN public.plantilla p2 ON p2.id = a.plantilla_id
      WHERE a.store_id = st.id
        AND a.is_active = true
        AND COALESCE(p2.is_archived, false) = false
        AND COALESCE(p2.is_deleted, false) = false
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.plantilla_slots ps
      WHERE ps.store_id = st.id
        AND ps.slot_status <> 'closed'
   )
   AND NOT EXISTS (
     SELECT 1 FROM public.vacancies v
      WHERE v.store_id = st.id
        AND COALESCE(v.is_archived, false) = false
        AND v.status = 'Open'
   );

-- If any store under a rolled_back batch genuinely remains active due to live
-- unarchived staff/slots/vacancies, detach source_import_id safely.
UPDATE public.stores st
   SET source_import_id = NULL,
       updated_at       = now()
  FROM public.plantilla_import_batches b
 WHERE b.id = st.source_import_id
   AND st.is_active = true
   AND b.status IN ('rolled_back', 'rejected', 'rollback_failed');

-- ----------------------------------------------------------------------------
-- 4. D5: Soft-archive active coverage_group_stores links to archived stores
-- ----------------------------------------------------------------------------
UPDATE public.coverage_group_stores cgs
   SET is_archived = true,
       archived_at = COALESCE(cgs.archived_at, s.archived_at, now())
  FROM public.stores s
 WHERE s.id = cgs.store_id
   AND COALESCE(s.is_archived, false) = true
   AND (cgs.archived_at IS NULL OR COALESCE(cgs.is_archived, false) = false);

-- ----------------------------------------------------------------------------
-- 5. Surgical RPC Hardening
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.approve_plantilla_import_batch(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_uid            uuid := auth.uid();
  v_actor          uuid := public.get_current_profile_id();
  v_user_name      text;
  v_batch          public.plantilla_import_batches%ROWTYPE;
  v_acct_name      text;
  v_acct_hrco_id   uuid;
  v_acct_hrco_name text;

  -- Phase A locals
  v_srow               record;
  v_existing_store_id  uuid;
  v_new_store_id       uuid;
  v_old_store_snap     jsonb;
  v_pen_bool           boolean;
  v_stores_done        int := 0;

  -- Phase B locals
  v_vrow           record;
  v_emp_rec        record;
  v_store_rec      record;
  v_plantilla_id   uuid;
  v_primary_store_id uuid;
  v_parsed_rate    numeric;
  v_parsed_date_hired date;
  v_parsed_birthdate  date;
  v_norm_civil_status text;
  v_norm_suffix    text;
  v_store_cnt      int;
  v_filled         numeric(8,4);
  v_emp_name       text;
  v_old_plant_snap jsonb;
  v_old_slot_snap  jsonb;
  v_new_alloc_id   uuid;
  v_employees_done int := 0;
  v_alloc_done     int := 0;
  v_vacant_slots   int := 0;

  -- Target linkage locals
  v_store_acct_id     uuid;
  v_store_grp_id      uuid;
  v_target_account_id uuid;
  v_target_group_id   uuid;
  v_target_acct_name  text;

  -- HRCO resolution locals
  v_final_hrco_id   uuid;
  v_final_hrco_name text;
  v_needs_hrco      boolean;

  -- Slot claiming & assignment locals
  v_target_slot_id uuid;
  v_next_ordinal   int;
  v_batch_created_slot_ids uuid[] := '{}'::uuid[];

  -- Coverage group auto-provisioning locals (ADR-002 Invariants 3 & 4)
  v_cov_group_id    uuid;
  v_cov_cgcode      text;
  v_cov_slot_id     uuid;
  v_cov_slot_ord    int;
  v_cov_pos_id      uuid;
  v_cov_anchor_id   uuid;
  v_cov_store_ids   uuid[];
  v_cov_s_id        uuid;

  -- Commit counts & pre-commit guards
  v_blocked_cnt int := 0;
  v_committable int := 0;
  v_approved_timestamp timestamptz;

  -- Error handling
  v_err_state text;
  v_err_msg   text;
  v_err_out   text;
BEGIN
  IF NOT public.fn_can_approve_plantilla_import() THEN
    RAISE EXCEPTION 'forbidden: Head Admin or Super Admin required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_batch
    FROM public.plantilla_import_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_batch.status NOT IN ('pending_approval', 'commit_failed') THEN
    RAISE EXCEPTION 'INVALID_STATE: only pending_approval or commit_failed can be approved (current=%)', v_batch.status USING ERRCODE = '22023';
  END IF;

  SELECT full_name INTO v_user_name FROM public.users_profile WHERE id = v_actor;
  SELECT account_name, hrco_user_id INTO v_acct_name, v_acct_hrco_id
    FROM public.accounts WHERE id = v_batch.selected_account_id;

  IF v_acct_hrco_id IS NOT NULL THEN
    SELECT full_name INTO v_acct_hrco_name
      FROM public.users_profile
     WHERE id = v_acct_hrco_id;
  END IF;

  -- Pre-commit guard 1: Block approval strictly if there are hard-blocked rows
  SELECT count(*) INTO v_blocked_cnt
    FROM public.plantilla_import_rows
   WHERE batch_id = p_batch_id
     AND validation_status = 'blocked';

  IF v_blocked_cnt > 0 THEN
    RAISE EXCEPTION 'Cannot approve batch: % blocked rows must be resolved or removed first', v_blocked_cnt USING ERRCODE = '22023';
  END IF;

  -- Pre-commit guard 2: Committable includes valid and flagged rows with vcode
  SELECT count(*) INTO v_committable
    FROM public.plantilla_import_rows
   WHERE batch_id = p_batch_id
     AND validation_status IN ('valid', 'flagged')
     AND vcode IS NOT NULL;

  IF v_committable = 0 THEN
    RAISE EXCEPTION 'COMMIT_EMPTY: no committable rows in batch' USING ERRCODE = '22023';
  END IF;

  BEGIN
    -- ========================================================================
    -- Phase A: Store upsert for all committable rows (valid + flagged)
    -- ========================================================================
    FOR v_srow IN
      SELECT DISTINCT ON (vcode)
             vcode, store_name, mother_account, area_province, area_city,
             employment_type, with_penalty_raw, schedule_days, schedule_time,
             row_number, id AS row_id
        FROM public.plantilla_import_rows
       WHERE batch_id = p_batch_id
         AND validation_status IN ('valid', 'flagged')
         AND vcode IS NOT NULL
       ORDER BY vcode, row_number
    LOOP
      v_pen_bool := (lower(COALESCE(v_srow.with_penalty_raw,'')) IN ('yes','y','true','1'));

      SELECT to_jsonb(s.*) INTO v_old_store_snap
        FROM public.stores s
       WHERE upper(s.vcode) = upper(v_srow.vcode)
         AND (s.status = 'active' OR (s.account_id = v_batch.selected_account_id AND s.status = 'archived'))
       ORDER BY CASE WHEN s.status = 'active' THEN 1 ELSE 2 END, s.created_at LIMIT 1;

      IF v_old_store_snap IS NULL THEN
        INSERT INTO public.stores (
          vcode, store_name, mother_account, area_province, province, area_city,
          employment_type, with_penalty, schedule_days, schedule_time,
          group_id, account_id, status, hrco_user_id,
          created_by, updated_by, approved_by, approved_at, source_import_id
        ) VALUES (
          v_srow.vcode, v_srow.store_name, v_srow.mother_account,
          v_srow.area_province, v_srow.area_province, v_srow.area_city,
          COALESCE(v_srow.employment_type, 'stationary'), v_pen_bool, v_srow.schedule_days, v_srow.schedule_time,
          v_batch.selected_group_id, v_batch.selected_account_id, 'active', v_acct_hrco_id,
          v_uid, v_uid, v_uid, now(), p_batch_id
        ) RETURNING id INTO v_new_store_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, v_srow.row_id, 'store', v_new_store_id, 'insert', NULL, v_uid);
      ELSE
        v_existing_store_id := (v_old_store_snap->>'id')::uuid;

        UPDATE public.stores
           SET store_name       = v_srow.store_name,
               mother_account   = COALESCE(v_srow.mother_account, mother_account),
               area_province    = COALESCE(v_srow.area_province, area_province),
               province         = COALESCE(v_srow.area_province, province),
               area_city        = COALESCE(v_srow.area_city, area_city),
               employment_type  = COALESCE(v_srow.employment_type, employment_type),
               with_penalty     = COALESCE(v_pen_bool, with_penalty),
               schedule_days    = COALESCE(v_srow.schedule_days, schedule_days),
               schedule_time    = COALESCE(v_srow.schedule_time, schedule_time),
               account_id       = COALESCE(stores.account_id, v_batch.selected_account_id),
               group_id         = COALESCE(stores.group_id, v_batch.selected_group_id),
               hrco_user_id     = COALESCE(v_acct_hrco_id, hrco_user_id),
               status           = 'active',
               is_active        = true,
               is_archived      = false,
               archived_at      = NULL,
               updated_at       = now(),
               updated_by       = v_uid,
               approved_by      = v_uid,
               approved_at      = now(),
               source_import_id = p_batch_id
         WHERE id = v_existing_store_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, v_srow.row_id, 'store', v_existing_store_id, 'update', v_old_store_snap, v_uid);
      END IF;

      v_stores_done := v_stores_done + 1;
    END LOOP;

    -- ========================================================================
    -- Phase B1: Vacant Store Slot Creation (committable rows where employee_no IS NULL)
    -- ========================================================================
    FOR v_vrow IN
      SELECT vcode, store_name, position, area_province, area_city, id AS row_id
        FROM public.plantilla_import_rows pir
       WHERE pir.batch_id = p_batch_id
         AND pir.validation_status IN ('valid', 'flagged')
         AND pir.employee_no IS NULL
         AND pir.vcode IS NOT NULL
       ORDER BY pir.vcode, pir.row_number
    LOOP
      v_new_store_id := NULL;
      v_store_acct_id := NULL;
      v_store_grp_id := NULL;

      SELECT id, account_id, group_id
        INTO v_new_store_id, v_store_acct_id, v_store_grp_id
        FROM public.stores
       WHERE upper(vcode) = upper(v_vrow.vcode) AND status = 'active'
       ORDER BY created_at LIMIT 1;

      v_target_account_id := COALESCE(v_batch.selected_account_id, v_store_acct_id);
      v_target_group_id   := COALESCE(v_batch.selected_group_id, v_store_grp_id);

      IF v_target_account_id IS NOT NULL AND (v_acct_name IS NULL OR v_acct_name = 'Unknown Account') THEN
        SELECT account_name INTO v_target_acct_name FROM public.accounts WHERE id = v_target_account_id;
      ELSE
        v_target_acct_name := v_acct_name;
      END IF;

      -- Calculate next available ordinal for this store
      SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
        FROM public.plantilla_slots
       WHERE store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_vrow.vcode));

      INSERT INTO public.plantilla_slots (
        store_id, account_id, group_id,
        position, employment_type, is_roving,
        slot_status, slot_ordinal, legacy_vcode,
        current_occupant_plantilla_id,
        created_at, updated_at, created_by, updated_by
      ) VALUES (
        v_new_store_id, v_target_account_id, v_target_group_id,
        COALESCE(v_vrow.position, 'Merchandiser'), 'stationary', false,
        'open', v_next_ordinal::smallint, v_vrow.vcode, NULL,
        now(), now(), v_actor, v_actor
      ) RETURNING id INTO v_target_slot_id;

      v_batch_created_slot_ids := array_append(v_batch_created_slot_ids, v_target_slot_id);

      -- Sync vacancies record for shadow view
      INSERT INTO public.vacancies (
        vcode, account, position, store_name, area_city, province, area_name,
        required_headcount, status, store_id, account_id, group_id,
        hrco_user_id, hrco_name,
        created_at, updated_at, created_by
      ) VALUES (
        v_vrow.vcode,
        COALESCE(v_target_acct_name, v_acct_name, 'Unknown Account'),
        COALESCE(v_vrow.position, 'Merchandiser'),
        v_vrow.store_name,
        v_vrow.area_city,
        v_vrow.area_province,
        v_vrow.area_province || ' - ' || v_vrow.area_city,
        1, 'Open', v_new_store_id, v_target_account_id, v_target_group_id,
        v_acct_hrco_id, v_acct_hrco_name,
        now(), now(), v_actor
      ) ON CONFLICT (vcode) DO UPDATE
      SET status = 'Open',
          account = CASE
            WHEN EXCLUDED.account IS NOT NULL AND EXCLUDED.account <> 'Unknown Account' THEN EXCLUDED.account
            ELSE COALESCE(NULLIF(vacancies.account, 'Unknown Account'), EXCLUDED.account)
          END,
          position = EXCLUDED.position,
          store_name = EXCLUDED.store_name,
          area_city = EXCLUDED.area_city,
          province = EXCLUDED.province,
          area_name = EXCLUDED.area_name,
          store_id = COALESCE(EXCLUDED.store_id, vacancies.store_id),
          account_id = COALESCE(EXCLUDED.account_id, vacancies.account_id),
          group_id = COALESCE(EXCLUDED.group_id, vacancies.group_id),
          required_headcount = GREATEST(vacancies.required_headcount, 1),
          hrco_user_id = COALESCE(EXCLUDED.hrco_user_id, vacancies.hrco_user_id),
          hrco_name = COALESCE(EXCLUDED.hrco_name, vacancies.hrco_name),
          deleted_at = NULL,
          is_archived = false,
          updated_at = now();

      INSERT INTO public.slot_history (
        slot_id, account_id, action_type, old_value, new_value,
        reason_code, performed_by, remarks, created_at
      ) VALUES (
        v_target_slot_id, v_target_account_id, 'created',
        NULL, 'open',
        CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_VACANT_SLOT') THEN 'IMPORT_VACANT_SLOT' ELSE NULL END,
        v_actor,
        format('Vacant slot created by baseline import batch %s', p_batch_id), now()
      );

      INSERT INTO public.plantilla_import_commit_snapshots
        (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
      VALUES (p_batch_id, v_vrow.row_id, 'slot', v_target_slot_id, 'insert', NULL, v_uid);

      v_vacant_slots := v_vacant_slots + 1;
    END LOOP;

    -- ========================================================================
    -- Phase B2: Assigned Employee Upsert & Slot Provisioning (valid + flagged)
    -- Enforces LAST-ROW-WINS persistence for coalesced demographic, compensation & rest-day fields
    -- Enforces ADR-002 Invariants 3 & 4: Universal Automatic Coverage Group Provisioning
    -- ========================================================================
    FOR v_emp_rec IN
      SELECT
        employee_no,
        count(DISTINCT vcode)                                                       AS store_count,
        (array_agg(last_name   ORDER BY row_number DESC))[1]                        AS last_name,
        (array_agg(first_name  ORDER BY row_number DESC))[1]                        AS first_name,
        (array_agg(middle_name ORDER BY row_number DESC))[1]                        AS middle_name,
        (array_agg(suffix      ORDER BY row_number DESC) FILTER (WHERE suffix IS NOT NULL))[1] AS suffix,
        (array_agg(position    ORDER BY row_number DESC) FILTER (WHERE position IS NOT NULL))[1] AS position,
        (array_agg(vcode       ORDER BY row_number) FILTER (WHERE vcode IS NOT NULL))[1] AS primary_vcode,
        (array_agg(store_name  ORDER BY row_number) FILTER (WHERE store_name IS NOT NULL))[1] AS primary_store_name,
        (array_agg(mother_account ORDER BY row_number) FILTER (WHERE mother_account IS NOT NULL))[1] AS mother_account,
        (array_agg(area_province ORDER BY row_number) FILTER (WHERE area_province IS NOT NULL))[1] AS area_province,
        (array_agg(area_city ORDER BY row_number) FILTER (WHERE area_city IS NOT NULL))[1] AS area_city,
        (array_agg(civil_status ORDER BY row_number DESC) FILTER (WHERE civil_status IS NOT NULL))[1] AS civil_status,
        (array_agg(rate_raw ORDER BY row_number DESC) FILTER (WHERE rate_raw IS NOT NULL))[1] AS rate_raw,
        (array_agg(birthdate_raw ORDER BY row_number DESC) FILTER (WHERE birthdate_raw IS NOT NULL))[1] AS birthdate_raw,
        (array_agg(date_hired_raw ORDER BY row_number DESC) FILTER (WHERE date_hired_raw IS NOT NULL))[1] AS date_hired_raw,
        (array_agg(contact_raw ORDER BY row_number DESC) FILTER (WHERE contact_raw IS NOT NULL))[1] AS contact_raw,
        (array_agg(address_raw ORDER BY row_number DESC) FILTER (WHERE address_raw IS NOT NULL))[1] AS address_raw,
        (array_agg(schedule_days ORDER BY row_number DESC) FILTER (WHERE schedule_days IS NOT NULL))[1] AS schedule_days,
        (array_agg(schedule_time ORDER BY row_number DESC) FILTER (WHERE schedule_time IS NOT NULL))[1] AS schedule_time,
        (array_agg(dayoff_raw ORDER BY row_number DESC) FILTER (WHERE dayoff_raw IS NOT NULL))[1] AS dayoff_raw,
        (array_agg(coordinator_raw ORDER BY row_number DESC) FILTER (WHERE coordinator_raw IS NOT NULL))[1] AS coordinator_raw,
        bool_or(needs_hrco) AS needs_hrco_agg,
        (array_agg(resolved_hrco_user_id ORDER BY row_number DESC) FILTER (WHERE resolved_hrco_user_id IS NOT NULL))[1] AS hrco_id
        FROM public.plantilla_import_rows
       WHERE batch_id = p_batch_id
         AND validation_status IN ('valid', 'flagged')
         AND employee_no IS NOT NULL
       GROUP BY employee_no
    LOOP
      v_employees_done := v_employees_done + 1;
      v_store_cnt := v_emp_rec.store_count;
      v_filled    := round(1.0 / GREATEST(v_store_cnt, 1), 4);
      v_norm_suffix := public.fn_normalize_name_suffix(v_emp_rec.suffix);
      v_emp_name  := v_emp_rec.last_name || ', ' || v_emp_rec.first_name
                     || COALESCE(' ' || NULLIF(trim(v_emp_rec.middle_name), ''), '')
                     || COALESCE(' ' || v_norm_suffix, '');

      -- Resolve Primary Store ID
      v_primary_store_id := NULL;
      IF v_emp_rec.primary_vcode IS NOT NULL THEN
        SELECT id INTO v_primary_store_id
          FROM public.stores
         WHERE upper(vcode) = upper(v_emp_rec.primary_vcode) AND status = 'active'
         ORDER BY created_at LIMIT 1;
      END IF;

      -- Parse numeric rate and dates
      v_parsed_rate := public.safe_parse_numeric(v_emp_rec.rate_raw);
      v_parsed_date_hired := public.safe_parse_date(v_emp_rec.date_hired_raw);
      v_parsed_birthdate := public.safe_parse_date(v_emp_rec.birthdate_raw);
      v_norm_civil_status := CASE
        WHEN v_emp_rec.civil_status IS NULL THEN NULL
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'single' THEN 'Single'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'married' THEN 'Married'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) IN ('widowed', 'widow', 'widower') THEN 'Widowed'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'separated' THEN 'Separated'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'divorced' THEN 'Divorced'
        ELSE NULL
      END;

      -- HRCO resolution: row-level first, then Account assigned HRCO fallback
      v_final_hrco_id := COALESCE(v_emp_rec.hrco_id, v_acct_hrco_id);
      IF v_final_hrco_id IS NOT NULL THEN
        IF v_final_hrco_id = v_acct_hrco_id AND v_acct_hrco_name IS NOT NULL THEN
          v_final_hrco_name := v_acct_hrco_name;
        ELSE
          SELECT full_name INTO v_final_hrco_name
            FROM public.users_profile
           WHERE id = v_final_hrco_id;
        END IF;
        v_needs_hrco := false;
      ELSE
        v_final_hrco_name := NULL;
        v_needs_hrco := true;
      END IF;

      -- Plantilla lookup (active employees only; rolled-back inactive rows are NOT reused as update targets)
      v_plantilla_id := NULL;
      SELECT id INTO v_plantilla_id
        FROM public.plantilla
       WHERE employee_no = v_emp_rec.employee_no
         AND is_deleted = false
         AND status IN ('Active','For Deactivation','On Leave','Pending Deactivation','Floating')
       LIMIT 1;

      SELECT to_jsonb(p.*) INTO v_old_plant_snap
        FROM public.plantilla p WHERE id = v_plantilla_id;

      IF v_plantilla_id IS NULL THEN
        -- Insert new plantilla record with all inherited fields
        INSERT INTO public.plantilla (
          employee_name, employee_no, emploc_no, account, status,
          account_id, last_name, first_name, middle_name, suffix,
          mother_account, position, deployment_type,
          store_id, store_name, vcode,
          area, area_name_snapshot,
          civil_status, rate, daily_rate, birthdate, date_of_birth, date_hired,
          contact_no, address,
          schedule, schedule_days, schedule_time, dayoff, coordinator,
          hrco_user_id_snapshot, hrco_name, needs_hrco,
          source_baseline_import_batch_id, created_by, moved_by_user_id
        ) VALUES (
          v_emp_name, v_emp_rec.employee_no, v_emp_rec.employee_no, v_acct_name, 'Active',
          v_batch.selected_account_id, v_emp_rec.last_name, v_emp_rec.first_name, v_emp_rec.middle_name, v_norm_suffix,
          v_emp_rec.mother_account, v_emp_rec.position,
          CASE WHEN v_store_cnt > 1 THEN 'Roving' ELSE 'Stationary' END,
          v_primary_store_id, v_emp_rec.primary_store_name, v_emp_rec.primary_vcode,
          COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
          COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
          v_norm_civil_status,
          v_parsed_rate,
          v_parsed_rate,
          v_parsed_birthdate,
          v_parsed_birthdate,
          v_parsed_date_hired,
          v_emp_rec.contact_raw, v_emp_rec.address_raw,
          v_emp_rec.schedule_days, v_emp_rec.schedule_days, v_emp_rec.schedule_time,
          v_emp_rec.dayoff_raw, v_emp_rec.coordinator_raw,
          v_final_hrco_id, v_final_hrco_name, v_needs_hrco,
          p_batch_id, v_actor, v_actor
        ) RETURNING id INTO v_plantilla_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'plantilla', v_plantilla_id, 'insert', NULL, v_uid);
      ELSE
        -- Update existing plantilla record with inherited fields (last-row-wins)
        UPDATE public.plantilla
           SET employee_name      = v_emp_name,
               last_name          = v_emp_rec.last_name,
               first_name         = v_emp_rec.first_name,
               middle_name        = v_emp_rec.middle_name,
               suffix             = COALESCE(v_norm_suffix, suffix),
               mother_account     = COALESCE(v_emp_rec.mother_account, mother_account),
               position           = COALESCE(v_emp_rec.position, position),
               deployment_type    = CASE WHEN v_store_cnt > 1 THEN 'Roving' ELSE 'Stationary' END,
               store_id           = COALESCE(v_primary_store_id, store_id),
               store_name         = COALESCE(v_emp_rec.primary_store_name, store_name),
               vcode              = COALESCE(v_emp_rec.primary_vcode, vcode),
               rate               = COALESCE(v_parsed_rate, rate),
               daily_rate         = COALESCE(v_parsed_rate, daily_rate),
               date_hired         = COALESCE(v_parsed_date_hired, date_hired),
               address            = COALESCE(v_emp_rec.address_raw, address),
               contact_no         = COALESCE(v_emp_rec.contact_raw, contact_no),
               birthdate          = COALESCE(v_parsed_birthdate, birthdate),
               date_of_birth      = COALESCE(v_parsed_birthdate, date_of_birth),
               civil_status       = COALESCE(v_norm_civil_status, civil_status),
               schedule_days      = COALESCE(v_emp_rec.schedule_days, schedule_days),
               schedule_time      = COALESCE(v_emp_rec.schedule_time, schedule_time),
               dayoff             = COALESCE(v_emp_rec.dayoff_raw, dayoff),
               coordinator        = COALESCE(v_emp_rec.coordinator_raw, coordinator),
               hrco_user_id_snapshot = COALESCE(v_final_hrco_id, hrco_user_id_snapshot),
               hrco_name          = COALESCE(v_final_hrco_name, hrco_name),
               needs_hrco         = CASE WHEN v_final_hrco_id IS NOT NULL THEN false ELSE COALESCE(v_emp_rec.needs_hrco_agg, needs_hrco) END,
               updated_at         = now(),
               source_baseline_import_batch_id = p_batch_id
         WHERE id = v_plantilla_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'plantilla', v_plantilla_id, 'update', v_old_plant_snap, v_uid);
      END IF;

      -- ======================================================================
      -- Coverage Group Auto-Provisioning (ADR-002 Invariants 3 & 4)
      -- ======================================================================
      v_cov_group_id := NULL;
      v_cov_slot_id  := NULL;

      IF v_store_cnt > 1 THEN
        SELECT array_agg(DISTINCT s.id ORDER BY s.id)
          INTO v_cov_store_ids
          FROM public.plantilla_import_rows pir
          JOIN public.stores s ON upper(s.vcode) = upper(pir.vcode) AND s.status = 'active'
         WHERE pir.batch_id = p_batch_id
           AND pir.employee_no = v_emp_rec.employee_no
           AND pir.validation_status IN ('valid', 'flagged')
           AND s.account_id = v_batch.selected_account_id;

        IF COALESCE(array_length(v_cov_store_ids, 1), 0) > 1 THEN
          SELECT cgs.coverage_group_id
            INTO v_cov_group_id
            FROM public.coverage_group_stores cgs
            JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
           WHERE cg.account_id = v_batch.selected_account_id
             AND cg.archived_at IS NULL
             AND lower(COALESCE(cg.status, '')) <> 'archived'
             AND cgs.archived_at IS NULL
           GROUP BY cgs.coverage_group_id
          HAVING array_agg(cgs.store_id ORDER BY cgs.store_id) = v_cov_store_ids
           LIMIT 1;

          IF v_cov_group_id IS NULL THEN
            v_cov_cgcode   := public.fn_generate_cgcode_for_account(v_batch.selected_account_id);
            v_cov_group_id := gen_random_uuid();

            SELECT id INTO v_cov_pos_id
              FROM public.positions
             WHERE lower(position_name) = lower(v_emp_rec.position)
             LIMIT 1;

            IF v_cov_pos_id IS NULL THEN
              SELECT position_id INTO v_cov_pos_id
                FROM public.v_account_position_options
               WHERE account_id = v_batch.selected_account_id
               LIMIT 1;
            END IF;

            INSERT INTO public.coverage_groups (
              id, coverage_code, account_id, position_id, employment_type,
              required_headcount, status, area_name, created_by, created_at
            ) VALUES (
              v_cov_group_id, v_cov_cgcode, v_batch.selected_account_id, v_cov_pos_id,
              COALESCE(v_emp_rec.civil_status, 'Regular'), 1, 'open',
              COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
              v_actor, now()
            );

            v_cov_anchor_id := COALESCE(v_primary_store_id, v_cov_store_ids[1]);
            IF NOT (v_cov_anchor_id = ANY(v_cov_store_ids)) THEN
              v_cov_anchor_id := v_cov_store_ids[1];
            END IF;

            FOREACH v_cov_s_id IN ARRAY v_cov_store_ids LOOP
              INSERT INTO public.coverage_group_stores (
                coverage_group_id, store_id, is_anchor, added_by, added_at, hc_share
              ) VALUES (
                v_cov_group_id, v_cov_s_id, (v_cov_s_id = v_cov_anchor_id),
                v_actor, now(), round(1.0 / array_length(v_cov_store_ids, 1), 4)
              ) ON CONFLICT (coverage_group_id, store_id) WHERE (archived_at IS NULL)
              DO UPDATE SET hc_share = round(1.0 / array_length(v_cov_store_ids, 1), 4);
            END LOOP;
            PERFORM public.fn_recompute_cg_hc_shares(v_cov_group_id);
          END IF;

          SELECT id INTO v_cov_slot_id
            FROM public.coverage_slots
           WHERE coverage_group_id = v_cov_group_id
             AND current_occupant_plantilla_id = v_plantilla_id
           LIMIT 1;

          IF v_cov_slot_id IS NULL THEN
            SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_cov_slot_ord
              FROM public.coverage_slots
             WHERE coverage_group_id = v_cov_group_id;

            INSERT INTO public.coverage_slots (
              id, coverage_group_id, slot_ordinal, slot_status,
              current_occupant_plantilla_id, created_at, updated_at
            ) VALUES (
              gen_random_uuid(), v_cov_group_id, v_cov_slot_ord, 'active',
              v_plantilla_id, now(), now()
            ) RETURNING id INTO v_cov_slot_id;

            -- Sync required_headcount idempotently only when a new coverage slot is added
            -- (public.coverage_groups has no updated_at column)
            UPDATE public.coverage_groups
               SET required_headcount = GREATEST(required_headcount, (
                     SELECT count(*) FROM public.coverage_slots WHERE coverage_group_id = v_cov_group_id
                   ))
             WHERE id = v_cov_group_id;
          END IF;

          UPDATE public.plantilla
             SET coverage_group_id = v_cov_group_id,
                 coverage_slot_id  = v_cov_slot_id,
                 roving_assignment_id = NULL,
                 deployment_type   = 'Roving',
                 updated_at        = now()
           WHERE id = v_plantilla_id;
        END IF;
      END IF;

      -- Snapshot existing active allocations prior to deactivation for rollback restoration
      INSERT INTO public.plantilla_import_commit_snapshots
        (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
      SELECT
        p_batch_id, 'allocation', a.id, 'update', to_jsonb(a.*), v_uid
        FROM public.employee_store_allocations a
       WHERE a.is_active
         AND (
           a.plantilla_id = v_plantilla_id
           OR (a.employee_no = v_emp_rec.employee_no AND a.account_id = v_batch.selected_account_id)
         );

      -- Deactivate old allocations (plantilla_id OR employee_no + account_id to satisfy uq_esa_plantilla_store_active)
      UPDATE public.employee_store_allocations
         SET is_active = false, effective_end = CURRENT_DATE
       WHERE is_active
         AND (
           plantilla_id = v_plantilla_id
           OR (employee_no = v_emp_rec.employee_no AND account_id = v_batch.selected_account_id)
         );

      -- Store allocations loop (committable valid + flagged; case-insensitive distinct vcode)
      FOR v_store_rec IN
        SELECT DISTINCT ON (upper(pir.vcode))
               pir.vcode, pir.store_name, pir.schedule_days, pir.schedule_time
          FROM public.plantilla_import_rows pir
         WHERE pir.batch_id = p_batch_id
           AND pir.employee_no = v_emp_rec.employee_no
           AND pir.validation_status IN ('valid', 'flagged')
         ORDER BY upper(pir.vcode), pir.row_number
      LOOP
        v_new_store_id := NULL;
        v_store_acct_id := NULL;
        v_store_grp_id := NULL;

        SELECT id, account_id, group_id
          INTO v_new_store_id, v_store_acct_id, v_store_grp_id
          FROM public.stores
         WHERE upper(vcode) = upper(v_store_rec.vcode) AND status = 'active'
         ORDER BY created_at LIMIT 1;

        v_target_account_id := COALESCE(v_batch.selected_account_id, v_store_acct_id);
        v_target_group_id   := COALESCE(v_batch.selected_group_id, v_store_grp_id);

        INSERT INTO public.employee_store_allocations (
          plantilla_id, employee_no, roving_group_id,
          store_id, vcode, store_name,
          account_id, group_id,
          filled_hc, active_store_count,
          schedule_days, schedule_time,
          effective_start, is_active,
          source_import_batch_id, created_by
        ) VALUES (
          v_plantilla_id, v_emp_rec.employee_no, v_cov_group_id,
          v_new_store_id, v_store_rec.vcode, v_store_rec.store_name,
          v_target_account_id, v_target_group_id,
          v_filled, v_store_cnt,
          v_store_rec.schedule_days, v_store_rec.schedule_time,
          CURRENT_DATE, true,
          p_batch_id, v_actor
        ) RETURNING id INTO v_new_alloc_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'allocation', v_new_alloc_id, 'insert', NULL, v_uid);

        v_alloc_done := v_alloc_done + 1;

        -- Sync active roving link in plantilla_store_links for safe view consistency
        INSERT INTO public.plantilla_store_links (
          plantilla_id, vcode, store_name, account, status, linked_at
        ) VALUES (
          v_plantilla_id, v_store_rec.vcode, v_store_rec.store_name, v_acct_name, 'Active', now()
        ) ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL)
        DO UPDATE SET
          store_name = EXCLUDED.store_name,
          account = EXCLUDED.account,
          status = 'Active';

        v_target_slot_id := NULL;

        SELECT id INTO v_target_slot_id
          FROM public.plantilla_slots
         WHERE (store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode)))
           AND current_occupant_plantilla_id = v_plantilla_id
           AND slot_status IN ('occupied', 'filled')
         LIMIT 1;

        IF v_target_slot_id IS NOT NULL THEN
          UPDATE public.plantilla_slots
             SET store_id        = COALESCE(store_id, v_new_store_id),
                 account_id      = COALESCE(account_id, v_target_account_id),
                 group_id        = COALESCE(group_id, v_target_group_id),
                 position        = COALESCE(v_emp_rec.position, position),
                 is_roving       = (v_store_cnt > 1),
                 employment_type = CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
                 updated_at      = now(),
                 updated_by      = v_actor
           WHERE id = v_target_slot_id;
        ELSE
          SELECT id INTO v_target_slot_id
            FROM public.plantilla_slots
           WHERE (store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode)))
             AND slot_status = 'open'
             AND (v_batch_created_slot_ids IS NULL OR id <> ALL(v_batch_created_slot_ids))
           ORDER BY slot_ordinal ASC
           LIMIT 1;

          IF v_target_slot_id IS NOT NULL THEN
            SELECT to_jsonb(ps.*) INTO v_old_slot_snap
              FROM public.plantilla_slots ps
             WHERE id = v_target_slot_id;

            UPDATE public.plantilla_slots
               SET slot_status = 'occupied',
                   store_id = COALESCE(store_id, v_new_store_id),
                   account_id = COALESCE(account_id, v_target_account_id),
                   group_id = COALESCE(group_id, v_target_group_id),
                   position = COALESCE(v_emp_rec.position, position),
                   is_roving = (v_store_cnt > 1),
                   employment_type = CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
                   current_occupant_plantilla_id = v_plantilla_id,
                   updated_at = now(),
                   updated_by = v_actor
             WHERE id = v_target_slot_id;

            UPDATE public.vacancies
               SET status = 'Filled',
                   updated_at = now()
             WHERE upper(vcode) = upper(v_store_rec.vcode)
               AND status = 'Open';

            INSERT INTO public.slot_history (
              slot_id, account_id, action_type, old_value, new_value,
              reason_code, performed_by, remarks, created_at
            ) VALUES (
              v_target_slot_id, v_target_account_id, 'occupied',
              'open', 'occupied',
              CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_CLAIM_VACANT') THEN 'IMPORT_CLAIM_VACANT' ELSE NULL END,
              v_actor,
              format('Claimed vacant slot for employee %s via batch %s', v_emp_rec.employee_no, p_batch_id),
              now()
            );

            INSERT INTO public.plantilla_import_commit_snapshots
              (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
            VALUES (p_batch_id, 'slot', v_target_slot_id, 'update', v_old_slot_snap, v_uid);
          ELSE
            SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
              FROM public.plantilla_slots
             WHERE store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode));

            INSERT INTO public.plantilla_slots (
              store_id, account_id, group_id,
              position, employment_type, is_roving,
              slot_status, slot_ordinal, legacy_vcode,
              current_occupant_plantilla_id,
              created_at, updated_at, created_by, updated_by
            ) VALUES (
              v_new_store_id, v_target_account_id, v_target_group_id,
              COALESCE(v_emp_rec.position, 'Unknown'),
              CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
              (v_store_cnt > 1),
              'occupied', v_next_ordinal::smallint, v_store_rec.vcode,
              v_plantilla_id,
              now(), now(), v_actor, v_actor
            ) RETURNING id INTO v_target_slot_id;

            INSERT INTO public.slot_history (
              slot_id, account_id, action_type, old_value, new_value,
              reason_code, performed_by, remarks, created_at
            ) VALUES (
              v_target_slot_id, v_target_account_id, 'occupied',
              NULL, 'occupied',
              CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_OCCUPIED') THEN 'IMPORT_OCCUPIED' ELSE NULL END,
              v_actor,
              format('New occupied slot ordinal %s for employee %s', v_next_ordinal, v_emp_rec.employee_no),
              now()
            );

            INSERT INTO public.plantilla_import_commit_snapshots
              (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
            VALUES (p_batch_id, 'slot', v_target_slot_id, 'insert', NULL, v_uid);
          END IF;
        END IF;

      END LOOP;

      IF v_store_cnt > 1 THEN
        PERFORM public.fn_recompute_employee_allocation_hc(v_emp_rec.employee_no);
      END IF;

    END LOOP;

    -- Update batch status with ADR-002 rollback governance metadata
    v_approved_timestamp := clock_timestamp();
    UPDATE public.plantilla_import_batches
       SET status              = 'approved',
           approved_by         = v_uid,
           approved_at         = v_approved_timestamp,
           approved_by_name    = v_user_name,
           rejection_reason    = NULL,
           commit_error        = NULL,
           committed_stores    = v_stores_done,
           committed_employees = v_employees_done,
           stores_created      = v_stores_done,
           employees_created   = v_employees_done,
           allocations_created = v_alloc_done,
           rollback_ready      = true,
           updated_at          = v_approved_timestamp
     WHERE id = p_batch_id;

    RETURN jsonb_build_object(
      'success', true,
      'batch_id', p_batch_id,
      'status', 'approved',
      'stores_processed', v_stores_done,
      'employees_processed', v_employees_done,
      'allocations_created', v_alloc_done,
      'vacant_slots_created', v_vacant_slots,
      'rollback_ready', true,
      'approved_at', v_approved_timestamp
    );

  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      v_err_state = RETURNED_SQLSTATE,
      v_err_msg   = MESSAGE_TEXT;
    v_err_out := format('[%s] %s', v_err_state, v_err_msg);

    UPDATE public.plantilla_import_batches
       SET status       = 'commit_failed',
           commit_error = v_err_out
     WHERE id = p_batch_id;

    RAISE EXCEPTION 'COMMIT_FAILED: %', v_err_out USING ERRCODE = v_err_state;
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_plantilla_import_batch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_plantilla_import_batch(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.approve_plantilla_import_batch(uuid) IS
  'ADR-002 Invariant #16 Suffix + DOB Disambiguation + Invariants 3 & 4 Universal Automatic Coverage Group Provisioning.';

CREATE OR REPLACE FUNCTION public.rollback_plantilla_import_batch(p_batch_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid   uuid := auth.uid();
  v_actor uuid := public.get_current_profile_id();
  v_batch public.plantilla_import_batches%ROWTYPE;
  v_reason text := NULLIF(trim(COALESCE(p_reason, '')), '');
  v_archive_reason text;

  v_plantilla_restored      int := 0;
  v_plantilla_archived      int := 0;
  v_stores_restored         int := 0;
  v_stores_deactivated      int := 0;
  v_allocations_restored    int := 0;
  v_allocations_deactivated int := 0;
  v_slots_closed            int := 0;
  v_slots_restored          int := 0;
  v_roving_groups_archived  int := 0;

  v_prot_slot_id            uuid;
  v_prot_store_name         text;
  v_prot_occupant_name      text;
  v_prot_occupant_id        uuid;
BEGIN
  -- Auth
  IF NOT public.fn_can_approve_plantilla_import() THEN
    RAISE EXCEPTION 'forbidden: Head Admin or Super Admin required'
      USING ERRCODE = '42501';
  END IF;

  -- Lock + state check
  SELECT * INTO v_batch
    FROM public.plantilla_import_batches
   WHERE id = p_batch_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF v_batch.status <> 'approved' THEN
    RAISE EXCEPTION 'INVALID_STATE: only approved batches can be rolled back (current=%)',
      v_batch.status USING ERRCODE = '22023';
  END IF;

  IF NOT COALESCE(v_batch.rollback_ready, false) THEN
    RAISE EXCEPTION 'ROLLBACK_NOT_READY: batch has no completed rollback lineage'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
  ) THEN
    RAISE EXCEPTION 'ROLLBACK_NOT_READY: no commit snapshots found for batch'
      USING ERRCODE = '22023';
  END IF;

  v_archive_reason := 'Import batch rollback'
    || CASE WHEN v_reason IS NULL THEN '' ELSE ': ' || v_reason END;

  UPDATE public.plantilla_import_batches
     SET status = 'rollback_pending',
         rollback_error_detail = NULL,
         rollback_reason = v_reason,
         updated_at = now()
   WHERE id = p_batch_id;

  -- Entity rollback block. Any error rolls back all entity changes.
  BEGIN
    -- Refuse to restore older state if another import has superseded this one.
    IF EXISTS (
      SELECT 1
        FROM public.plantilla_import_commit_snapshots s
        JOIN public.plantilla p ON p.id = s.entity_id
       WHERE s.batch_id = p_batch_id
         AND s.entity_type = 'plantilla'
         AND s.action = 'update'
         AND (
           p.source_baseline_import_batch_id IS DISTINCT FROM p_batch_id
           OR p.updated_at > COALESCE(v_batch.approved_at, v_batch.updated_at)
         )
    ) THEN
      RAISE EXCEPTION 'ROLLBACK_UNSAFE: plantilla state has been superseded after batch %',
        p_batch_id USING ERRCODE = '40001';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.plantilla_import_commit_snapshots s
        JOIN public.stores st ON st.id = s.entity_id
       WHERE s.batch_id = p_batch_id
         AND s.entity_type = 'store'
         AND s.action = 'update'
         AND (
           st.source_import_id IS DISTINCT FROM p_batch_id
           OR st.updated_at > COALESCE(v_batch.approved_at, v_batch.updated_at)
         )
    ) THEN
      RAISE EXCEPTION 'ROLLBACK_UNSAFE: store state has been superseded after batch %',
        p_batch_id USING ERRCODE = '40001';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM (
          SELECT DISTINCT employee_no
            FROM public.plantilla_import_rows
           WHERE batch_id = p_batch_id
             AND validation_status IN ('valid','flagged')
             AND employee_no IS NOT NULL
         ) pir
        JOIN public.employee_store_allocations a
          ON upper(trim(a.employee_no)) = upper(trim(pir.employee_no))
       WHERE a.is_active
         AND a.source_import_batch_id IS DISTINCT FROM p_batch_id
    ) THEN
      RAISE EXCEPTION 'ROLLBACK_UNSAFE: allocations have been modified after batch %',
        p_batch_id USING ERRCODE = '40001';
    END IF;

    -- Protected occupant check: rollback must HARD BLOCK if any batch-created slot is occupied
    -- by a plantilla record that is not one of that batch's own inserted/updated plantilla rows.
    SELECT ps.id,
           COALESCE(st.store_name, ps.store_id::text),
           COALESCE(p.employee_name, ps.current_occupant_plantilla_id::text),
           ps.current_occupant_plantilla_id
      INTO v_prot_slot_id, v_prot_store_name, v_prot_occupant_name, v_prot_occupant_id
      FROM public.plantilla_slots ps
      JOIN public.plantilla_import_commit_snapshots s
        ON s.batch_id = p_batch_id
       AND s.entity_type = 'slot'
       AND s.action = 'insert'
       AND s.entity_id = ps.id
      LEFT JOIN public.stores st ON st.id = ps.store_id
      LEFT JOIN public.plantilla p ON p.id = ps.current_occupant_plantilla_id
     WHERE ps.current_occupant_plantilla_id IS NOT NULL
       AND ps.current_occupant_plantilla_id NOT IN (
         SELECT snap_p.entity_id
           FROM public.plantilla_import_commit_snapshots snap_p
          WHERE snap_p.batch_id = p_batch_id
            AND snap_p.entity_type = 'plantilla'
       )
     LIMIT 1;

    IF v_prot_slot_id IS NOT NULL THEN
      RAISE EXCEPTION 'ROLLBACK_BLOCKED_PROTECTED_OCCUPANT: slot % (store %) is occupied by % which is not part of batch %',
        v_prot_slot_id, v_prot_store_name, v_prot_occupant_name, p_batch_id
        USING ERRCODE = '40001';
    END IF;

    -- Batch-created allocations: deactivate
    UPDATE public.employee_store_allocations a
       SET is_active   = false
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'allocation'
       AND s.action = 'insert'
       AND s.entity_id = a.id
       AND a.source_import_batch_id = p_batch_id
       AND a.is_active;
    GET DIAGNOSTICS v_allocations_deactivated = ROW_COUNT;

    -- Batch-updated allocations: restore previous snapshot
    WITH snap AS (
      SELECT
        s.entity_id,
        jsonb_populate_record(NULL::public.employee_store_allocations, s.previous_snapshot) AS r
      FROM public.plantilla_import_commit_snapshots s
      WHERE s.batch_id = p_batch_id
        AND s.entity_type = 'allocation'
        AND s.action = 'update'
        AND s.previous_snapshot IS NOT NULL
    )
    UPDATE public.employee_store_allocations a
       SET is_active   = (snap.r).is_active,
           store_id    = (snap.r).store_id,
           account_id  = (snap.r).account_id,
           group_id    = (snap.r).group_id,
           vcode       = (snap.r).vcode,
           employee_no = (snap.r).employee_no
      FROM snap
     WHERE a.id = snap.entity_id;
    GET DIAGNOSTICS v_allocations_restored = ROW_COUNT;

    -- Batch-created plantilla rows: soft archive, never hard delete.
    UPDATE public.plantilla p
       SET is_archived   = true,
           archived_at   = now(),
           archived_by   = v_actor,
           archive_reason = v_archive_reason,
           status        = 'Inactive',
           updated_at    = now(),
           updated_by    = v_actor
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'plantilla'
       AND s.action = 'insert'
       AND s.entity_id = p.id
       AND p.source_baseline_import_batch_id = p_batch_id
       AND COALESCE(p.is_archived, false) = false;
    GET DIAGNOSTICS v_plantilla_archived = ROW_COUNT;

    -- Batch-updated plantilla rows: restore the prior row snapshot.
    WITH snap AS (
      SELECT
        s.entity_id,
        jsonb_populate_record(NULL::public.plantilla, s.previous_snapshot) AS r
      FROM public.plantilla_import_commit_snapshots s
      WHERE s.batch_id = p_batch_id
        AND s.entity_type = 'plantilla'
        AND s.action = 'update'
        AND s.previous_snapshot IS NOT NULL
    )
    UPDATE public.plantilla p
       SET employee_name                   = (snap.r).employee_name,
           employee_no                     = (snap.r).employee_no,
           account                         = (snap.r).account,
           status                          = (snap.r).status,
           emploc_no                       = (snap.r).emploc_no,
           vcode                           = (snap.r).vcode,
           position                        = (snap.r).position,
           created_at                      = (snap.r).created_at,
           hr_emploc_id                    = (snap.r).hr_emploc_id,
           vacancy_id                      = (snap.r).vacancy_id,
           vacancy_code_snapshot           = (snap.r).vacancy_code_snapshot,
           employee_name_snapshot          = (snap.r).employee_name_snapshot,
           account_id                      = (snap.r).account_id,
           chain_id                        = (snap.r).chain_id,
           store_id                        = (snap.r).store_id,
           province_id                     = (snap.r).province_id,
           area_name_snapshot              = (snap.r).area_name_snapshot,
           hrco_user_id_snapshot           = (snap.r).hrco_user_id_snapshot,
           om_user_id_snapshot             = (snap.r).om_user_id_snapshot,
           atl_user_id_snapshot            = (snap.r).atl_user_id_snapshot,
           position_id                     = (snap.r).position_id,
           rest_day                        = (snap.r).rest_day,
           resignation_date                = (snap.r).resignation_date,
           remarks                         = (snap.r).remarks,
           moved_by_user_id                = (snap.r).moved_by_user_id,
           created_by                      = (snap.r).created_by,
           updated_at                      = (snap.r).updated_at,
           updated_by                      = (snap.r).updated_by,
           store_name                      = (snap.r).store_name,
           area                            = (snap.r).area,
           rate                            = (snap.r).rate,
           schedule                        = (snap.r).schedule,
           deployment_type                 = (snap.r).deployment_type,
           has_penalty                     = (snap.r).has_penalty,
           date_hired                      = (snap.r).date_hired,
           coordinator                     = (snap.r).coordinator,
           hrco_name                       = (snap.r).hrco_name,
           last_name                       = (snap.r).last_name,
           first_name                      = (snap.r).first_name,
           middle_name                     = (snap.r).middle_name,
           date_of_separation              = (snap.r).date_of_separation,
           separation_status               = (snap.r).separation_status,
           tagged_at                       = (snap.r).tagged_at,
           inactive_at                     = (snap.r).inactive_at,
           inactive_by                     = (snap.r).inactive_by,
           for_deactivation_at             = (snap.r).for_deactivation_at,
           for_deactivation_by             = (snap.r).for_deactivation_by,
           deactivated_at                  = (snap.r).deactivated_at,
           deactivated_by                  = (snap.r).deactivated_by,
           deactivated_visible_until       = (snap.r).deactivated_visible_until,
           last_mika_synced_at             = (snap.r).last_mika_synced_at,
           last_mika_synced_by             = (snap.r).last_mika_synced_by,
           source_headcount_request_id     = (snap.r).source_headcount_request_id,
           is_deleted                      = (snap.r).is_deleted,
           over_headcount                  = (snap.r).over_headcount,
           deactivation_reason             = (snap.r).deactivation_reason,
           deletion_requested_at           = (snap.r).deletion_requested_at,
           deletion_requested_by           = (snap.r).deletion_requested_by,
           deletion_reason                 = (snap.r).deletion_reason,
           deletion_remarks                = (snap.r).deletion_remarks,
           deletion_approved_at            = (snap.r).deletion_approved_at,
           deletion_approved_by            = (snap.r).deletion_approved_by,
           sss_no                          = (snap.r).sss_no,
           philhealth_no                   = (snap.r).philhealth_no,
           pagibig_no                      = (snap.r).pagibig_no,
           atm_no                          = (snap.r).atm_no,
           civil_status                    = (snap.r).civil_status,
           date_of_birth                   = (snap.r).date_of_birth,
           transferred_from_store_id       = (snap.r).transferred_from_store_id,
           last_transfer_at                = (snap.r).last_transfer_at,
           last_transfer_by                = (snap.r).last_transfer_by,
           inactive_visible_until          = (snap.r).inactive_visible_until,
           is_archived                     = (snap.r).is_archived,
           archived_at                     = (snap.r).archived_at,
           archived_by                     = (snap.r).archived_by,
           archive_reason                  = (snap.r).archive_reason,
           restored_at                     = (snap.r).restored_at,
           restored_by                     = (snap.r).restored_by,
           source_baseline_import_batch_id = (snap.r).source_baseline_import_batch_id,
           roving_assignment_id            = (snap.r).roving_assignment_id,
           is_pool_employee                = (snap.r).is_pool_employee
      FROM snap
     WHERE p.id = snap.entity_id
       AND p.source_baseline_import_batch_id = p_batch_id;
    GET DIAGNOSTICS v_plantilla_restored = ROW_COUNT;

    -- Batch-updated stores: restore the prior row snapshot.
    WITH snap AS (
      SELECT
        s.entity_id,
        jsonb_populate_record(NULL::public.stores, s.previous_snapshot) AS r
      FROM public.plantilla_import_commit_snapshots s
      WHERE s.batch_id = p_batch_id
        AND s.entity_type = 'store'
        AND s.action = 'update'
        AND s.previous_snapshot IS NOT NULL
    )
    UPDATE public.stores st
       SET account_id       = (snap.r).account_id,
           store_name       = (snap.r).store_name,
           store_branch     = (snap.r).store_branch,
           area_city        = (snap.r).area_city,
           province         = (snap.r).province,
           is_active        = (snap.r).is_active,
           created_at       = (snap.r).created_at,
           updated_at       = (snap.r).updated_at,
           group_id         = (snap.r).group_id,
           hrco_user_id     = (snap.r).hrco_user_id,
           om_user_id       = (snap.r).om_user_id,
           vcode            = (snap.r).vcode,
           area_province    = (snap.r).area_province,
           with_penalty     = (snap.r).with_penalty,
           status           = (snap.r).status,
           created_by       = (snap.r).created_by,
           updated_by       = (snap.r).updated_by,
           approved_by      = (snap.r).approved_by,
           approved_at      = (snap.r).approved_at,
           source_import_id = (snap.r).source_import_id,
           employment_type  = (snap.r).employment_type
      FROM snap
     WHERE st.id = snap.entity_id
       AND st.source_import_id = p_batch_id;
    GET DIAGNOSTICS v_stores_restored = ROW_COUNT;

    -- Batch-created stores: deactivate only when no active plantilla/allocation remains.
    UPDATE public.stores st
       SET is_active   = false,
           status      = 'archived',
           updated_at  = now(),
           updated_by  = v_actor
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'store'
       AND s.action = 'insert'
       AND s.entity_id = st.id
       AND st.source_import_id = p_batch_id
       AND NOT EXISTS (
         SELECT 1
           FROM public.plantilla p
          WHERE p.store_id = st.id
            AND p.status IN ('Active','Pending Deactivation','On Leave','For Deactivation')
            AND COALESCE(p.is_archived, false) = false
            AND COALESCE(p.is_deleted, false) = false
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.employee_store_allocations a
           JOIN public.plantilla p2 ON p2.id = a.plantilla_id
          WHERE a.store_id = st.id
            AND a.is_active
            AND COALESCE(p2.is_archived, false) = false
            AND COALESCE(p2.is_deleted, false) = false
       );
    GET DIAGNOSTICS v_stores_deactivated = ROW_COUNT;

    -- Detach source_import_id from any batch-created store that legitimately stayed active
    -- (e.g. reused by live unarchived staff) so it is never linked to a rolled_back batch.
    UPDATE public.stores st
       SET source_import_id = NULL,
           updated_at       = now(),
           updated_by       = v_actor
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'store'
       AND s.action = 'insert'
       AND s.entity_id = st.id
       AND st.source_import_id = p_batch_id
       AND st.is_active = true;

    -- Batch-created plantilla slots: close if open or occupied by rolled-back occupant
    UPDATE public.plantilla_slots ps
       SET slot_status                 = 'closed',
           closure_reason_code         = 'IMPORT_ROLLBACK',
           current_occupant_plantilla_id = NULL,
           closed_at                   = now(),
           updated_at                  = now(),
           updated_by                  = v_actor
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'slot'
       AND s.action = 'insert'
       AND s.entity_id = ps.id;
    GET DIAGNOSTICS v_slots_closed = ROW_COUNT;

    -- Batch-updated plantilla slots (claimed open slots): restore previous snapshot
    WITH snap AS (
      SELECT s.entity_id, jsonb_populate_record(NULL::public.plantilla_slots, s.previous_snapshot) AS r
        FROM public.plantilla_import_commit_snapshots s
       WHERE s.batch_id = p_batch_id
         AND s.entity_type = 'slot'
         AND s.action = 'update'
         AND s.previous_snapshot IS NOT NULL
    )
    UPDATE public.plantilla_slots ps
       SET slot_status                   = (snap.r).slot_status,
           current_occupant_plantilla_id = (snap.r).current_occupant_plantilla_id,
           is_roving                     = (snap.r).is_roving,
           employment_type               = (snap.r).employment_type,
           position                      = (snap.r).position,
           updated_at                    = now(),
           updated_by                    = v_actor
      FROM snap
     WHERE ps.id = snap.entity_id;
    GET DIAGNOSTICS v_slots_restored = ROW_COUNT;

    -- Batch-created vacancies: archive if still open
    UPDATE public.vacancies v
       SET status     = 'Archived',
           is_archived = true,
           deleted_at = now(),
           closed_at  = now(),
           updated_at = now(),
           updated_by = v_actor
      FROM public.plantilla_import_commit_snapshots s
     WHERE s.batch_id = p_batch_id
       AND s.entity_type = 'vacancy'
       AND s.action = 'insert'
       AND s.entity_id = v.id
       AND v.status = 'Open';

    -- Batch-updated vacancies: restore previous snapshot
    WITH snap AS (
      SELECT s.entity_id, jsonb_populate_record(NULL::public.vacancies, s.previous_snapshot) AS r
        FROM public.plantilla_import_commit_snapshots s
       WHERE s.batch_id = p_batch_id
         AND s.entity_type = 'vacancy'
         AND s.action = 'update'
         AND s.previous_snapshot IS NOT NULL
    )
    UPDATE public.vacancies v
       SET status             = (snap.r).status,
           store_id           = (snap.r).store_id,
           store_name         = (snap.r).store_name,
           position           = (snap.r).position,
           required_headcount = (snap.r).required_headcount,
           employment_type    = (snap.r).employment_type,
           is_archived        = (snap.r).is_archived,
           deleted_at         = (snap.r).deleted_at,
           updated_at         = now(),
           updated_by         = v_actor
      FROM snap
     WHERE v.id = snap.entity_id;

    -- Roving groups created by this batch: close them if no active allocations remain.
    UPDATE public.import_roving_groups g
       SET archived_at = COALESCE(g.archived_at, now()),
           updated_at  = now()
     WHERE g.source_import_batch_id = p_batch_id
       AND NOT EXISTS (
         SELECT 1
           FROM public.employee_store_allocations a
          WHERE a.roving_group_id = g.id
            AND a.is_active
       );
    GET DIAGNOSTICS v_roving_groups_archived = ROW_COUNT;

    -- Mark rollback success.
    UPDATE public.plantilla_import_batches
       SET status               = 'rolled_back',
           rolled_back_by       = v_uid,
           rolled_back_at       = now(),
           rollback_reason      = v_reason,
           rollback_error_detail = NULL,
           updated_at           = now()
     WHERE id = p_batch_id;

    INSERT INTO public.audit_logs(actor_id, module, action, record_id, old_data, new_data)
    VALUES (
      v_uid,
      'plantilla_import_batches',
      'UPDATE',
      p_batch_id,
      jsonb_build_object('status', 'approved'),
      jsonb_build_object(
        'status',                  'rolled_back',
        'batch_id',                p_batch_id,
        'plantilla_restored',      v_plantilla_restored,
        'plantilla_archived',      v_plantilla_archived,
        'stores_restored',         v_stores_restored,
        'stores_deactivated',      v_stores_deactivated,
        'allocations_restored',    v_allocations_restored,
        'allocations_deactivated', v_allocations_deactivated,
        'slots_closed',            v_slots_closed,
        'slots_restored',          v_slots_restored,
        'roving_groups_archived',  v_roving_groups_archived,
        'reason',                  v_reason
      )
    );

    RETURN jsonb_build_object(
      'status',                  'rolled_back',
      'batch_id',                p_batch_id,
      'plantilla_restored',      v_plantilla_restored,
      'plantilla_archived',      v_plantilla_archived,
      'stores_restored',         v_stores_restored,
      'stores_deactivated',      v_stores_deactivated,
      'allocations_restored',    v_allocations_restored,
      'allocations_deactivated', v_allocations_deactivated,
      'slots_closed',            v_slots_closed,
      'slots_restored',          v_slots_restored,
      'reason',                  v_reason
    );

  EXCEPTION WHEN OTHERS THEN
    UPDATE public.plantilla_import_batches
       SET status               = 'rollback_failed',
           rollback_error_detail = format('[%s] %s', SQLSTATE, SQLERRM),
           rollback_reason      = v_reason,
           updated_at           = now()
     WHERE id = p_batch_id;

    INSERT INTO public.audit_logs(actor_id, module, action, record_id, old_data, new_data)
    VALUES (
      v_uid,
      'plantilla_import_batches',
      'UPDATE',
      p_batch_id,
      jsonb_build_object('status', 'approved'),
      jsonb_build_object(
        'status',   'rollback_failed',
        'batch_id', p_batch_id,
        'error',    format('[%s] %s', SQLSTATE, SQLERRM),
        'reason',   v_reason
      )
    );

    RETURN jsonb_build_object(
      'status',   'rollback_failed',
      'batch_id', p_batch_id,
      'error',    format('[%s] %s', SQLSTATE, SQLERRM),
      'reason',   v_reason
    );
  END;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_archive_plantilla_data(p_reason text)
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
    AND (is_archived = false OR is_archived IS NULL);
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
  WHERE slot_status <> 'closed';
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
  WHERE deleted_at IS NULL;
  GET DIAGNOSTICS v_assign_count = ROW_COUNT;

  -- 2. POOL REQUEST ITEMS
  UPDATE public.workforce_pool_request_items
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL;
  GET DIAGNOSTICS v_req_item_count = ROW_COUNT;

  -- 3. SLOT REVIEWS
  UPDATE public.workforce_slot_reviews
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now
  WHERE deleted_at IS NULL;
  GET DIAGNOSTICS v_slot_review_count = ROW_COUNT;

  -- 4. POOL SLOTS
  UPDATE public.workforce_pool_slots
  SET
    is_active           = false,
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL;
  GET DIAGNOSTICS v_pool_slot_count = ROW_COUNT;

  -- 5. POOL REQUESTS
  UPDATE public.workforce_pool_requests
  SET
    deleted_at          = v_now,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE deleted_at IS NULL;
  GET DIAGNOSTICS v_request_count = ROW_COUNT;

  -- 6. VACANCY COVERAGE
  UPDATE public.vacancy_coverage
  SET
    archived_at         = v_now,
    archived_by         = v_caller_id,
    qa_archive_batch_id = v_batch_id,
    updated_at          = v_now,
    updated_by          = v_caller_id
  WHERE archived_at IS NULL;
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
    AND (is_archived = false OR is_archived IS NULL);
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

REVOKE ALL ON FUNCTION public.rollback_plantilla_import_batch(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_plantilla_import_batch(uuid, text) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.fn_archive_plantilla_data(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_plantilla_data(text) TO authenticated, service_role;

COMMIT;
