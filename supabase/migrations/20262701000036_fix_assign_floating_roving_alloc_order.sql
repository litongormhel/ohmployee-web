-- Migration: 20262701000023_assign_floating_to_store_or_cg.sql
-- Description: Extend assign_floating_employee_to_store to support Coverage Group (Roving) assignment
--              via p_coverage_group_id DEFAULT NULL, and fix overly broad VCAG% roving prefix check.

CREATE OR REPLACE FUNCTION public.assign_floating_employee_to_store(
  p_plantilla_id uuid,
  p_target_store_id uuid DEFAULT NULL,
  p_assignment_type text DEFAULT 'Stationary'::text,
  p_coverage_group_id uuid DEFAULT NULL,
  p_cg_code text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_emp                public.plantilla%ROWTYPE;
  v_store              public.stores%ROWTYPE;
  v_slot               public.plantilla_slots%ROWTYPE;
  v_vac                public.vacancies%ROWTYPE;
  v_cg                 public.coverage_groups%ROWTYPE;
  v_cg_id              uuid;
  v_cg_slot            public.coverage_slots%ROWTYPE;
  v_anchor_store       public.stores%ROWTYPE;
  v_cgs                RECORD;
  v_member_count       int := 0;
  v_hc_share           numeric := 1.0;
  v_is_roving_conflict boolean := false;
  v_active_alloc_count int := 0;
  v_cg_count           int := 0;
  v_slot_result        jsonb;
  v_actor_profile_id   uuid;
BEGIN
  -- ── 1. Authentication & Capability Guard ─────────────────────────────────
  SELECT id INTO v_actor_profile_id FROM public.users_profile WHERE auth_user_id = auth.uid() LIMIT 1;
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  -- Allow Ops (OM, HRCO, ATL, TL via _can_act_on_plantilla) or Super Admin / Head Admin
  IF NOT (public.i_have_full_access() OR public._can_act_on_plantilla(p_plantilla_id, 'reassign')) THEN
    RAISE EXCEPTION 'forbidden: Ops or Data Team role required to assign store to floating personnel'
      USING ERRCODE = '42501';
  END IF;

  -- ── 2. Fetch Employee With Lock ──────────────────────────────────────────
  SELECT * INTO v_emp
  FROM public.plantilla
  WHERE id = p_plantilla_id
    AND COALESCE(is_deleted, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plantilla employee not found: %', p_plantilla_id
      USING ERRCODE = 'P0002';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'forbidden: employee account out of scope'
      USING ERRCODE = '42501';
  END IF;

  -- ── 3A. Coverage Group (Roving) Assignment Branch ────────────────────────
  v_cg_id := p_coverage_group_id;
  IF v_cg_id IS NULL AND NULLIF(TRIM(p_cg_code), '') IS NOT NULL THEN
    SELECT id INTO v_cg_id
    FROM public.coverage_groups
    WHERE coverage_code = TRIM(p_cg_code)
      AND archived_at IS NULL
    LIMIT 1;
  END IF;

  IF v_cg_id IS NOT NULL THEN
    SELECT * INTO v_cg
    FROM public.coverage_groups
    WHERE id = v_cg_id
      AND archived_at IS NULL
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'coverage group not found or archived: %', v_cg_id
        USING ERRCODE = 'P0002';
    END IF;

    IF v_cg.account_id IS DISTINCT FROM v_emp.account_id THEN
      RAISE EXCEPTION 'cross-account coverage group assignment is not permitted'
        USING ERRCODE = '22023';
    END IF;

    SELECT COUNT(*) INTO v_member_count
    FROM public.coverage_group_stores cgs
    WHERE cgs.coverage_group_id = v_cg_id
      AND cgs.archived_at IS NULL;

    IF v_member_count < 1 THEN
      RAISE EXCEPTION 'coverage group has no active member stores'
        USING ERRCODE = '22023';
    END IF;

    v_hc_share := ROUND(1.0 / v_member_count::numeric, 4);

    -- Resolve anchor store (first anchor or first member)
    SELECT s.* INTO v_anchor_store
    FROM public.coverage_group_stores cgs
    JOIN public.stores s ON s.id = cgs.store_id
    WHERE cgs.coverage_group_id = v_cg_id
      AND cgs.archived_at IS NULL
    ORDER BY COALESCE(cgs.is_anchor, false) DESC, s.store_name ASC
    LIMIT 1;

    -- Claim open coverage_slots row if present
    SELECT * INTO v_cg_slot
    FROM public.coverage_slots
    WHERE coverage_group_id = v_cg_id
      AND slot_status = 'open'
    ORDER BY slot_ordinal ASC
    LIMIT 1
    FOR UPDATE;

    IF v_cg_slot.id IS NOT NULL THEN
      UPDATE public.coverage_slots
      SET
        slot_status = 'active',
        current_occupant_plantilla_id = p_plantilla_id,
        updated_at = NOW()
      WHERE id = v_cg_slot.id;
    END IF;

    -- Transition Employee: Floating -> Active Roving
    UPDATE public.plantilla
    SET
      store_id            = v_anchor_store.id,
      store_name          = v_anchor_store.store_name,
      area                = COALESCE(v_anchor_store.area_city, v_anchor_store.area_province, area),
      province_id         = COALESCE(v_anchor_store.id, province_id),
      deployment_type     = 'Roving',
      coverage_group_id   = v_cg_id,
      coverage_slot_id    = COALESCE(v_cg_slot.id, coverage_slot_id),
      status              = 'Active',
      vcode               = COALESCE(v_anchor_store.vcode, vcode),
      separation_status   = NULL,
      inactive_at         = NULL,
      inactive_by         = NULL,
      date_of_separation  = NULL,
      resignation_date    = NULL,
      remarks             = NULL,
      deactivation_reason = NULL,
      for_deactivation_at = NULL,
      for_deactivation_by = NULL,
      deactivated_at      = NULL,
      deactivated_by      = NULL,
      updated_at          = NOW(),
      updated_by          = auth.uid()
    WHERE id = p_plantilla_id
    RETURNING * INTO v_emp;

    -- Deactivate prior active allocations for this employee
    UPDATE public.employee_store_allocations
    SET is_active = false
    WHERE plantilla_id = p_plantilla_id AND is_active = true;

    -- Claim open plantilla_slots & insert allocations for each member store
    FOR v_cgs IN
      SELECT cgs.store_id, s.store_name, s.vcode
      FROM public.coverage_group_stores cgs
      JOIN public.stores s ON s.id = cgs.store_id
      WHERE cgs.coverage_group_id = v_cg_id
        AND cgs.archived_at IS NULL
    LOOP
      SELECT * INTO v_slot
      FROM public.plantilla_slots
      WHERE store_id = v_cgs.store_id
        AND slot_status = 'open'
      ORDER BY slot_ordinal ASC
      LIMIT 1
      FOR UPDATE;

      IF v_slot.id IS NOT NULL THEN
        v_slot_result := public.fn_set_slot_status(
          v_slot.id,
          'occupied',
          'REPLACEMENT',
          v_actor_profile_id,
          'Floating employee assigned to roving coverage group',
          p_plantilla_id
        );

        IF (v_slot_result->>'status') = 'blocked' THEN
          RAISE EXCEPTION 'Slot transition blocked: %', (v_slot_result->>'blocked_reason')
            USING ERRCODE = '22023';
        END IF;
      END IF;

      INSERT INTO public.employee_store_allocations (
        plantilla_id, employee_no, store_id, store_name, vcode, filled_hc, is_active, created_at
      ) VALUES (
        p_plantilla_id, COALESCE(v_emp.employee_no, ''), v_cgs.store_id, v_cgs.store_name, v_cgs.vcode, v_hc_share, true, NOW()
      );
    END LOOP;

    RETURN jsonb_build_object(
      'success', true,
      'id', v_emp.id,
      'employee_name', v_emp.employee_name,
      'employee_no', v_emp.employee_no,
      'coverage_group_id', v_cg_id,
      'store_id', v_anchor_store.id,
      'store_name', v_anchor_store.store_name,
      'vcode', v_emp.vcode,
      'status', v_emp.status,
      'deployment_type', v_emp.deployment_type
    );
  END IF;

  -- ── 3B. Stationary Store Assignment Branch ───────────────────────────────
  IF p_target_store_id IS NULL THEN
    RAISE EXCEPTION 'Either p_target_store_id or p_coverage_group_id is required'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_store
  FROM public.stores
  WHERE id = p_target_store_id
    AND COALESCE(is_active, true) = true
    AND COALESCE(status, 'active') <> 'archived';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target store not found or inactive: %', p_target_store_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_store.account_id IS DISTINCT FROM v_emp.account_id THEN
    RAISE EXCEPTION 'cross-account store assignment is not permitted'
      USING ERRCODE = '22023';
  END IF;

  -- ── 4. Roving Route & Coverage Group Conflict Guard ──────────────────────
  SELECT COUNT(*) INTO v_cg_count
  FROM public.coverage_group_stores cgs
  WHERE cgs.store_id = v_store.id
    AND cgs.archived_at IS NULL;

  IF v_cg_count > 0 OR v_store.vcode ILIKE 'CG-%' THEN
    v_is_roving_conflict := true;
  END IF;

  IF NOT v_is_roving_conflict THEN
    SELECT COUNT(*) INTO v_active_alloc_count
    FROM public.employee_store_allocations esa
    WHERE (esa.store_id = v_store.id OR LOWER(TRIM(esa.store_name)) = LOWER(TRIM(v_store.store_name)))
      AND esa.is_active = true
      AND esa.filled_hc > 0
      AND esa.filled_hc < 1.0;

    IF v_active_alloc_count > 0 THEN
      v_is_roving_conflict := true;
    END IF;
  END IF;

  IF v_is_roving_conflict THEN
    RAISE EXCEPTION 'Cannot assign stationary floating personnel to a roving coverage route store branch'
      USING ERRCODE = '22023';
  END IF;

  -- ── 5. Slot Authority: Claim Open Slot (Rule 1) ──────────────────────────
  SELECT * INTO v_slot
  FROM public.plantilla_slots
  WHERE store_id = v_store.id
    AND slot_status = 'open'
  ORDER BY slot_ordinal ASC
  LIMIT 1
  FOR UPDATE;

  IF v_slot.id IS NOT NULL THEN
    v_slot_result := public.fn_set_slot_status(
      v_slot.id,
      'occupied',
      'REPLACEMENT',
      v_actor_profile_id,
      'Floating employee assigned to store',
      p_plantilla_id
    );

    IF (v_slot_result->>'status') = 'blocked' THEN
      RAISE EXCEPTION 'Slot transition blocked: %', (v_slot_result->>'blocked_reason')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── 6. Transition Employee: Floating -> Active Stationary (Rule 7) ────────
  UPDATE public.plantilla
  SET
    store_id            = v_store.id,
    store_name          = v_store.store_name,
    area                = COALESCE(v_store.area_city, v_store.area_province, area),
    province_id         = COALESCE(v_store.id, province_id),
    deployment_type     = 'Stationary',
    coverage_group_id   = NULL,
    coverage_slot_id    = NULL,
    status              = 'Active',
    vcode               = COALESCE(v_store.vcode, vcode),
    separation_status   = NULL,
    inactive_at         = NULL,
    inactive_by         = NULL,
    date_of_separation  = NULL,
    resignation_date    = NULL,
    remarks             = NULL,
    deactivation_reason = NULL,
    for_deactivation_at = NULL,
    for_deactivation_by = NULL,
    deactivated_at      = NULL,
    deactivated_by      = NULL,
    updated_at          = NOW(),
    updated_by          = auth.uid()
  WHERE id = p_plantilla_id
  RETURNING * INTO v_emp;

  -- ── 7. Synchronize Open Vacancy (if any) ──────────────────────────────────
  SELECT * INTO v_vac
  FROM public.vacancies
  WHERE (store_id = v_store.id OR (v_store.vcode IS NOT NULL AND vcode = v_store.vcode))
    AND LOWER(status) = 'open'
  LIMIT 1;

  IF v_vac.id IS NOT NULL THEN
    UPDATE public.vacancies
    SET status = 'Filled', updated_at = NOW()
    WHERE id = v_vac.id;
  END IF;

  -- ── 8. Return Confirmation Payload ───────────────────────────────────────
  RETURN jsonb_build_object(
    'success', true,
    'id', v_emp.id,
    'employee_name', v_emp.employee_name,
    'employee_no', v_emp.employee_no,
    'store_id', v_store.id,
    'store_name', v_store.store_name,
    'vcode', v_emp.vcode,
    'status', v_emp.status,
    'deployment_type', v_emp.deployment_type,
    'slot_id', v_slot.id
  );
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) TO service_role;

-- Repair Antonelli's 3 active roving allocations on Staging
UPDATE public.employee_store_allocations
SET is_active = true
WHERE id IN (
  '7aaee035-68ae-4f45-a033-7b0f22180386',
  '5686fcf7-c4a7-4cb1-904a-89abaab13d98',
  'cc667b35-4009-4b4d-863b-74e37b0c3c99'
);
