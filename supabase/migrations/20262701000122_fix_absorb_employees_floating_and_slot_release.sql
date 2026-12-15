-- =============================================================================
-- Fix: Absorb Employees — Employee-Only Absorption (Floating + Slot Release)
-- =============================================================================
-- Surgical diff from 20262701000057_security_audit_wave5_medium_rpc_scopes_and_atomic_flows.sql:
-- When absorbing employees from Source Account to Target Account, move ONLY the
-- employee to the Target Account as 'Floating' (floating_since = CURRENT_DATE),
-- clear store/roving bindings (store_name, vcode, store_id, coverage_group_id,
-- coverage_slot_id), release Source Account plantilla_slots via fn_set_slot_status
-- ('ABSORB_OUT') and coverage_slots, supersede active employee_store_allocations,
-- and reopen Source Account vacancies so Source stores never leak into Target.
-- =============================================================================

CREATE OR REPLACE FUNCTION public.absorb_employees(
  p_employee_ids uuid[],
  p_source_account_id uuid,
  p_target_account_id uuid,
  p_is_direct_execution boolean DEFAULT false,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_role_level          int;
  v_caller_role         text;
  v_caller_name         text;
  v_caller_profile_id   uuid;
  v_allowed_ids         uuid[];
  v_source_account_name text;
  v_target_account_name text;
  v_emp                 RECORD;
  v_slot                RECORD;
  v_emp_count           integer := 0;
  v_emp_nos             text[] := ARRAY[]::text[];
  v_admin_role          text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_employee_ids IS NULL OR COALESCE(array_length(p_employee_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'At least one employee ID is required' USING ERRCODE = '22023';
  END IF;

  IF p_source_account_id IS NULL OR p_target_account_id IS NULL THEN
    RAISE EXCEPTION 'Source and target account IDs are required' USING ERRCODE = '22023';
  END IF;

  IF p_source_account_id = p_target_account_id THEN
    RAISE EXCEPTION 'Source and target accounts must be different' USING ERRCODE = '22023';
  END IF;

  v_role_level := COALESCE(public.get_my_role_level(), 0);
  v_caller_role := COALESCE(NULLIF(trim(public.get_my_role()), ''), 'Encoder');
  v_caller_name := COALESCE(NULLIF(trim(public.get_my_full_name()), ''), 'Admin');
  v_caller_profile_id := public.get_current_profile_id();

  IF p_is_direct_execution THEN
    IF NOT public.i_have_full_access() THEN
      RAISE EXCEPTION 'Access denied: direct absorption requires Super Admin or Head Admin' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF v_role_level NOT IN (100, 90, 30) THEN
      RAISE EXCEPTION 'Access denied: absorption requires Data Team role' USING ERRCODE = '42501';
    END IF;
    IF NOT public.i_have_full_access() THEN
      v_allowed_ids := COALESCE(public.get_my_allowed_account_ids(), ARRAY[]::uuid[]);
      IF NOT (p_source_account_id = ANY(v_allowed_ids) AND p_target_account_id = ANY(v_allowed_ids)) THEN
        RAISE EXCEPTION 'Access denied: source or target account is outside your allowed scope' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  SELECT account_name INTO v_source_account_name
  FROM public.accounts
  WHERE id = p_source_account_id;

  IF v_source_account_name IS NULL THEN
    RAISE EXCEPTION 'Source account not found: %', p_source_account_id USING ERRCODE = 'P0002';
  END IF;

  SELECT account_name INTO v_target_account_name
  FROM public.accounts
  WHERE id = p_target_account_id;

  IF v_target_account_name IS NULL THEN
    RAISE EXCEPTION 'Target account not found: %', p_target_account_id USING ERRCODE = 'P0002';
  END IF;

  -- Lock and validate all target plantilla rows belong to source account
  FOR v_emp IN
    SELECT id, employee_no, employee_name, store_name, vcode, coverage_slot_id
    FROM public.plantilla
    WHERE id = ANY(p_employee_ids)
      AND account_id = p_source_account_id
      AND COALESCE(is_deleted, false) = false
    ORDER BY id
    FOR UPDATE
  LOOP
    v_emp_count := v_emp_count + 1;
    IF NULLIF(trim(COALESCE(v_emp.employee_no, '')), '') IS NOT NULL THEN
      v_emp_nos := array_append(v_emp_nos, v_emp.employee_no);
    END IF;

    IF p_is_direct_execution THEN
      -- 1. Release all occupied Source Account plantilla_slots for this employee
      FOR v_slot IN
        SELECT id, vcode
        FROM public.plantilla_slots
        WHERE current_occupant_plantilla_id = v_emp.id
          AND slot_status = 'occupied'
        FOR UPDATE
      LOOP
        PERFORM public.fn_set_slot_status(
          v_slot.id,
          'open',
          'ABSORB_OUT',
          v_caller_profile_id,
          'Employee absorbed to ' || v_target_account_name
        );

        IF NULLIF(trim(COALESCE(v_slot.vcode, '')), '') IS NOT NULL THEN
          UPDATE public.vacancies
          SET status = 'Open',
              is_archived = false,
              vacant_date = CURRENT_DATE,
              updated_at = now()
          WHERE vcode = v_slot.vcode;
        END IF;
      END LOOP;

      -- 2. Release roving coverage_slot if present
      IF v_emp.coverage_slot_id IS NOT NULL THEN
        UPDATE public.coverage_slots
        SET slot_status = 'open',
            current_occupant_plantilla_id = NULL,
            updated_at = now()
        WHERE id = v_emp.coverage_slot_id
          AND current_occupant_plantilla_id = v_emp.id;
      END IF;

      -- 3. Supersede active Source Account store allocations
      UPDATE public.employee_store_allocations
      SET is_active = false,
          effective_end = CURRENT_DATE,
          updated_at = now()
      WHERE plantilla_id = v_emp.id
        AND is_active = true;

      -- 4. Move ONLY the employee to Target Account as Floating (clear store/roving bindings)
      UPDATE public.plantilla
      SET account = v_target_account_name,
          account_id = p_target_account_id,
          status = 'Floating',
          floating_since = CURRENT_DATE,
          deployment_type = 'Stationary',
          store_name = NULL,
          vcode = NULL,
          store_id = NULL,
          coverage_group_id = NULL,
          coverage_slot_id = NULL,
          updated_at = now(),
          updated_by = v_caller_profile_id
      WHERE id = v_emp.id;

      INSERT INTO public.employee_transfers (
        emploc_no, employee_name, from_account, to_account,
        from_store, from_vcode, requested_by, requested_by_role,
        status, reason, reviewed_by, reviewed_at,
        plantilla_id, approved_by_user_id
      ) VALUES (
        COALESCE(NULLIF(v_emp.employee_no, ''), 'N/A'),
        v_emp.employee_name,
        v_source_account_name,
        v_target_account_name,
        v_emp.store_name,
        v_emp.vcode,
        v_caller_name,
        v_caller_role,
        'Approved',
        COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), 'Employee absorption'),
        v_caller_name,
        now(),
        v_emp.id,
        v_caller_profile_id
      );
    ELSE
      INSERT INTO public.employee_transfers (
        emploc_no, employee_name, from_account, to_account,
        from_store, from_vcode, requested_by, requested_by_role,
        status, reason, plantilla_id
      ) VALUES (
        COALESCE(NULLIF(v_emp.employee_no, ''), 'N/A'),
        v_emp.employee_name,
        v_source_account_name,
        v_target_account_name,
        v_emp.store_name,
        v_emp.vcode,
        v_caller_name,
        v_caller_role,
        'Pending',
        COALESCE(NULLIF(trim(COALESCE(p_notes, '')), ''), 'Batch employee absorption request'),
        v_emp.id
      );
    END IF;
  END LOOP;

  IF v_emp_count = 0 THEN
    RAISE EXCEPTION 'No eligible employees found in source account %', v_source_account_name USING ERRCODE = 'P0002';
  END IF;

  IF p_is_direct_execution AND COALESCE(array_length(v_emp_nos, 1), 0) > 0 THEN
    UPDATE public.hr_emploc
    SET account = v_target_account_name
    WHERE emploc_no = ANY(v_emp_nos);
  END IF;

  IF NOT p_is_direct_execution THEN
    FOREACH v_admin_role IN ARRAY ARRAY['Super Admin', 'Head Admin'] LOOP
      INSERT INTO public.notifications (
        recipient_role, title, message, notification_type, event_type,
        reference_type, reference_id
      ) VALUES (
        v_admin_role,
        'Employee Absorption Request',
        format('%s requested absorption of %s employees from "%s" to "%s".',
          v_caller_name, v_emp_count, v_source_account_name, v_target_account_name),
        'approval',
        'employee_absorption_request',
        'account_transfer',
        p_source_account_id::text
      );
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'direct', p_is_direct_execution,
    'count', v_emp_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.absorb_employees(uuid[], uuid, uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.absorb_employees(uuid[], uuid, uuid, boolean, text) TO authenticated;
