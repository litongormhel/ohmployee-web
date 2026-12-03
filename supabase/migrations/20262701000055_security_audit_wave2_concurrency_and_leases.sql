-- ============================================================================
-- Migration: 20262701000055_security_audit_wave2_concurrency_and_leases.sql
-- Purpose:   Security Audit Wave 2 — Concurrency Hardening, Atomic Push Leases,
--            Temp Override FK Ownership, Acting Session Uniqueness, Account
--            Rejection RPC (M8), and Quota Amendment employment_type Fix.
-- Scope:     High #14, High #15, High #16, M7, M8 + Wave 1 V5b column fix.
-- Parity:    Mirrored verbatim across ohmployee-web and OHMployee.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. Schema Hardening: user_scopes.temp_override_id FK & acting_sessions Index
-- ----------------------------------------------------------------------------

ALTER TABLE public.user_scopes
  ADD COLUMN IF NOT EXISTS temp_override_id uuid
  REFERENCES public.temp_permission_overrides(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_user_scopes_temp_override_id
  ON public.user_scopes (temp_override_id)
  WHERE temp_override_id IS NOT NULL;

-- Backfill currently active pre-Wave-2 overrides so their granted scopes are FK-owned
UPDATE public.user_scopes us
   SET temp_override_id = t.id
  FROM public.temp_permission_overrides t
 WHERE t.is_active = true
   AND t.revoked_at IS NULL
   AND (t.expires_at IS NULL OR t.expires_at > NOW())
   AND us.user_id = t.user_id
   AND us.temp_override_id IS NULL
   AND us.created_at >= t.created_at
   AND (
     (
       COALESCE(array_length(t.additional_accounts, 1), 0) > 0
       AND us.account_id = ANY(t.additional_accounts)
     )
     OR (
       COALESCE(array_length(t.additional_accounts, 1), 0) = 0
       AND us.account_id IS NULL
       AND us.group_id IN (
         SELECT g.id FROM public.groups g WHERE g.group_name = ANY(t.additional_groups)
       )
     )
   );

-- Pre-cleanup any historical duplicate active acting_sessions before creating partial unique index
WITH ranked AS (
  SELECT id,
         ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY started_at DESC, created_at DESC, id DESC) AS rn
    FROM public.acting_sessions
   WHERE is_active = true
)
UPDATE public.acting_sessions a
   SET is_active  = false,
       ended_at   = COALESCE(a.ended_at, NOW()),
       updated_at = NOW()
  FROM ranked r
 WHERE a.id = r.id
   AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_acting_sessions_one_active_per_user
  ON public.acting_sessions (user_id)
  WHERE is_active = true;

-- ----------------------------------------------------------------------------
-- 1A. Bugfix: submit_headcount_amendment_request (v_vacancy.employment_type)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_headcount_amendment_request(
  p_target_vcode    text,
  p_current_target  integer,
  p_proposed_target integer,
  p_reason          text,
  p_account_id      uuid DEFAULT NULL,
  p_store_id        uuid DEFAULT NULL,
  p_position_id     uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_role       text := public.get_my_role();
  v_caller_id         uuid := public.get_current_profile_id();
  v_caller_name       text := public.get_my_full_name();
  v_vacancy           public.vacancies%ROWTYPE;
  v_account           public.accounts%ROWTYPE;
  v_store             public.stores%ROWTYPE;
  v_position          public.positions%ROWTYPE;
  v_group             public.groups%ROWTYPE;
  v_account_id        uuid;
  v_store_id          uuid := p_store_id;
  v_position_id       uuid := p_position_id;
  v_store_name        text;
  v_account_name      text;
  v_position_name     text;
  v_group_name        text;
  v_group_id          uuid;
  v_safety_floor      integer := 1;
  v_occupied_count    integer := 0;
  v_hr_proc_count     integer := 0;
  v_pipeline_count    integer := 0;
  v_request_id        uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  -- RBAC guard: Ops or Full access (explicitly reject Encoder role_level = 30 when not Ops)
  IF NOT (public.i_have_full_access() OR public.i_am_ops())
     OR (public.get_my_role_level() = 30 AND NOT public.i_am_ops()) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: Only Ops roles and Administrators may submit quota amendment requests.'
      USING ERRCODE = '42501';
  END IF;

  -- Validate inputs
  IF p_target_vcode IS NULL OR btrim(p_target_vcode) = '' THEN
    RAISE EXCEPTION 'VCODE_REQUIRED: Target VCode must be provided.'
      USING ERRCODE = '22023';
  END IF;

  IF p_proposed_target IS NULL OR p_proposed_target < 1 THEN
    RAISE EXCEPTION 'INVALID_PROPOSED_TARGET: Proposed target quota must be at least 1.'
      USING ERRCODE = '22023';
  END IF;

  IF p_proposed_target = p_current_target THEN
    RAISE EXCEPTION 'NO_CHANGE: Proposed target quota must be different from current quota.'
      USING ERRCODE = '22023';
  END IF;

  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'JUSTIFICATION_REQUIRED: A valid justification (minimum 5 characters) is required.'
      USING ERRCODE = '22023';
  END IF;

  -- Resolve Profile
  IF v_caller_id IS NULL THEN
    v_caller_id := public.get_my_profile_id();
  END IF;

  IF v_caller_role IS NULL THEN
    SELECT up.role, up.id INTO v_caller_role, v_caller_id
    FROM public.users_profile up
    WHERE up.auth_user_id = auth.uid()
      AND up.is_active = true
    LIMIT 1;
  END IF;

  -- Retrieve Vacancy
  SELECT * INTO v_vacancy
  FROM public.vacancies
  WHERE vcode = p_target_vcode
    AND deleted_at IS NULL
  LIMIT 1;

  IF v_vacancy.id IS NULL THEN
    RAISE EXCEPTION 'VACANCY_NOT_FOUND: Vacancy with VCode % does not exist.', p_target_vcode
      USING ERRCODE = 'P0002';
  END IF;

  -- Authoritative account binding from target vacancy (blocks caller p_account_id IDOR bypass)
  IF p_account_id IS NOT NULL
     AND v_vacancy.account_id IS NOT NULL
     AND p_account_id IS DISTINCT FROM v_vacancy.account_id THEN
    RAISE EXCEPTION 'ACCOUNT_MISMATCH: Supplied account_id does not match target VCode account.'
      USING ERRCODE = '42501';
  END IF;

  v_account_id := COALESCE(v_vacancy.account_id, p_account_id);
  IF v_store_id IS NULL THEN
    v_store_id := v_vacancy.store_id;
  END IF;
  IF v_position_id IS NULL THEN
    v_position_id := v_vacancy.position_id;
  END IF;

  -- Account-scope guard for Ops callers (uuid = ANY(uuid[]))
  IF NOT public.i_have_full_access()
     AND NOT (
       v_account_id = ANY(public.get_my_allowed_account_ids())
       OR (v_vacancy.account IS NOT NULL AND v_vacancy.account = ANY(public.get_my_allowed_accounts()))
     ) THEN
    RAISE EXCEPTION 'OUT_OF_SCOPE: You are not authorized to submit quota amendments for this account.'
      USING ERRCODE = '42501';
  END IF;

  -- If position_id is still null, resolve from vacancy_requirements or positions
  IF v_position_id IS NULL THEN
    SELECT vr.position_id INTO v_position_id
    FROM public.vacancy_requirements vr
    WHERE vr.vacancy_id = v_vacancy.id
    LIMIT 1;
  END IF;
  IF v_position_id IS NULL AND v_vacancy.position IS NOT NULL THEN
    SELECT p.id INTO v_position_id
    FROM public.positions p
    WHERE lower(trim(p.position_name)) = lower(trim(v_vacancy.position))
    LIMIT 1;
  END IF;

  IF v_position_id IS NULL THEN
    RAISE EXCEPTION 'POSITION_NOT_FOUND: Could not resolve position for VCode %.', p_target_vcode
      USING ERRCODE = '22023';
  END IF;

  -- Retrieve Account snapshots
  SELECT * INTO v_account FROM public.accounts WHERE id = v_account_id;
  v_account_name := v_account.account_name;
  v_group_id := v_account.group_id;

  SELECT * INTO v_group FROM public.groups WHERE id = v_group_id;
  v_group_name := v_group.group_name;

  IF v_store_id IS NOT NULL THEN
    SELECT * INTO v_store FROM public.stores WHERE id = v_store_id;
    v_store_name := v_store.store_name;
  ELSE
    v_store_name := v_vacancy.store_name;
  END IF;

  SELECT * INTO v_position FROM public.positions WHERE id = v_position_id;
  v_position_name := COALESCE(v_position.position_name, v_vacancy.position);

  -- Safety Floor check if reducing
  IF p_proposed_target < p_current_target THEN
    SELECT
      COUNT(*) FILTER (WHERE slot_status IN ('occupied', 'filled')),
      COUNT(*) FILTER (WHERE slot_status = 'hr_processing'),
      COUNT(*) FILTER (WHERE slot_status = 'pipeline')
    INTO v_occupied_count, v_hr_proc_count, v_pipeline_count
    FROM public.plantilla_slots
    WHERE legacy_vcode = p_target_vcode;

    v_safety_floor := GREATEST(1, v_occupied_count + v_hr_proc_count + v_pipeline_count);

    IF p_proposed_target < v_safety_floor THEN
      RAISE EXCEPTION 'QUOTA_REDUCTION_BLOCKED: Proposed target % cannot be lower than active commitments floor % (Occupied: %, HR Processing: %, Pipeline: %)',
        p_proposed_target, v_safety_floor, v_occupied_count, v_hr_proc_count, v_pipeline_count
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Insert headcount_request
  INSERT INTO public.headcount_requests (
    account_id,
    store_id,
    position_id,
    employment_type,
    workforce_type,
    request_type,
    target_vcode,
    previous_target,
    proposed_target,
    headcount_needed,
    urgency,
    reason,
    status,
    group_id,
    account_name_snapshot,
    store_name_snapshot,
    position_name_snapshot,
    group_name_snapshot,
    requested_by_user_id,
    requested_by_name,
    requested_by_role,
    area,
    city_municipality
  ) VALUES (
    v_account_id,
    v_store_id,
    v_position_id,
    COALESCE(v_vacancy.employment_type, 'Stationary'),
    CASE
      WHEN lower(COALESCE(v_vacancy.employment_type, '')) LIKE '%roving%' THEN 'roving'
      ELSE 'stationary'
    END,
    'Quota Amendment',
    p_target_vcode,
    p_current_target,
    p_proposed_target,
    abs(p_proposed_target - p_current_target),
    'Medium',
    btrim(p_reason),
    'pending',
    v_group_id,
    v_account_name,
    v_store_name,
    v_position_name,
    v_group_name,
    v_caller_id,
    COALESCE(v_caller_name, 'Ops Lead'),
    COALESCE(v_caller_role, 'Operations'),
    COALESCE(v_store.province, v_store.area_province, v_vacancy.province),
    COALESCE(v_store.area_city, v_vacancy.area_name)
  ) RETURNING id INTO v_request_id;

  RETURN jsonb_build_object(
    'ok',              true,
    'success',         true,
    'request_id',      v_request_id,
    'target_vcode',    p_target_vcode,
    'previous_target', p_current_target,
    'proposed_target', p_proposed_target,
    'delta',           p_proposed_target - p_current_target
  );
END;
$$;

REVOKE ALL ON FUNCTION public.submit_headcount_amendment_request(text, integer, integer, text, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_headcount_amendment_request(text, integer, integer, text, uuid, uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 1B. High #14 — Slot & Headcount Over-Allocation Concurrency Guards
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._assign_and_deploy_emploc_core(
  p_hr_emploc_id uuid,
  p_employee_no text,
  p_confirm_reuse boolean DEFAULT false,
  p_reuse_reason text DEFAULT NULL::text,
  p_actor_profile_id uuid DEFAULT NULL::uuid,
  p_source_fn text DEFAULT 'assign_and_deploy_core'::text
)
 RETURNS plantilla
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor_profile_id uuid := COALESCE(p_actor_profile_id, public.get_my_profile_id());
  v_actor_name       text := public.get_my_full_name();
  v_clean_id         text := btrim(COALESCE(p_employee_no, ''));
  v_emp              public.hr_emploc;
  v_app              public.applicants;
  v_pl               public.plantilla;
  v_existing_pl      public.plantilla;
  v_slot_id          uuid := NULL;
  v_slot_auth        jsonb;
  v_pool_slot_id     uuid := NULL;
  v_is_pool          boolean := false;
  v_pool_type_id     uuid;
  v_home_account_id  uuid;
  v_home_acct        public.accounts;
  v_formatted_name   text;
  v_norm_name        text;
  v_reg              public.employee_number_registry;
  v_match            jsonb;
  v_is_rehire        boolean := false;
  v_dup_reg          public.employee_number_registry;
  v_dup_match        jsonb;
  r_cand             RECORD;
  r_link             RECORD;
  v_contact_number   text;
BEGIN
  -- 1. Format validation (rejects empty, spaces, (PENDING), invalid chars)
  IF v_clean_id = '' OR upper(v_clean_id) = '(PENDING)' OR v_clean_id !~ '^[A-Za-z0-9._-]+$' THEN
    RAISE EXCEPTION 'INVALID_EMPLOYEE_ID: Employee number "%" is invalid.', v_clean_id
      USING ERRCODE = '22023';
  END IF;

  -- 2. Lock target HR Emploc row
  SELECT * INTO v_emp
  FROM public.hr_emploc
  WHERE id = p_hr_emploc_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'HR_RECORD_NOT_FOUND: HR record % does not exist.', p_hr_emploc_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_emp.status = 'Moved to Plantilla' THEN
    SELECT * INTO v_existing_pl FROM public.plantilla WHERE hr_emploc_id = p_hr_emploc_id LIMIT 1;
    IF v_existing_pl.id IS NOT NULL THEN
      RETURN v_existing_pl;
    END IF;
  END IF;

  -- 3. RBAC Check: Super Admin (100), Head Admin (90), HR Personnel (25), or authorized assigners
  IF NOT (
    public.i_have_full_access()
    OR public.get_my_role_level() IN (90, 25)
    OR (
      public.get_my_role_level() = 30
      AND v_emp.status = 'Pending Emploc'
    )
    OR (
      v_emp.status IN ('Pending', 'Pending Emploc')
      AND (
        public.i_have_full_access()
        OR public.get_my_role_level() >= 20
        OR v_emp.account = ANY(public.get_my_allowed_accounts())
        OR v_emp.account_id = ANY(public.get_my_allowed_account_ids())
      )
    )
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: You do not have permission to assign employee numbers and deploy.'
      USING ERRCODE = '42501';
  END IF;

  -- 4. Scope Guard
  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts()))
     AND NOT (v_emp.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'OUT_OF_SCOPE: Account % is outside your scope.', v_emp.account
      USING ERRCODE = '42501';
  END IF;

  -- 5. Load applicant row for additional snapshots
  IF v_emp.applicant_id IS NOT NULL THEN
    SELECT * INTO v_app FROM public.applicants WHERE id = v_emp.applicant_id;
  END IF;

  -- Resolve inherited contact number
  v_contact_number := COALESCE(
    NULLIF(trim(v_emp.contact_number_snapshot), ''),
    NULLIF(trim(v_app.contact_number), '')
  );

  -- Safe name formatting without invalid column references on v_emp
  IF v_app.id IS NOT NULL AND (v_app.last_name IS NOT NULL OR v_app.first_name IS NOT NULL) THEN
    v_formatted_name := public.fn_format_employee_name_full(
      v_app.last_name,
      v_app.first_name,
      v_app.middle_name
    );
  ELSE
    v_formatted_name := COALESCE(NULLIF(trim(v_emp.employee_name_snapshot), ''), NULLIF(trim(v_emp.applicant_name), ''));
  END IF;

  -- 6. Slot Authority checks
  v_is_pool := (COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Pool');
  IF v_is_pool THEN
    SELECT wpr.pool_type_id, wpr.requesting_account_id
      INTO v_pool_type_id, v_home_account_id
    FROM public.workforce_pool_requests wpr
    WHERE wpr.id = v_emp.pool_request_id;
  ELSE
    IF v_emp.slot_id IS NOT NULL THEN
      SELECT id INTO v_slot_id
      FROM public.plantilla_slots
      WHERE id = v_emp.slot_id
        AND closed_at IS NULL
        AND slot_status IN ('hr_processing', 'open', 'pipeline')
      FOR UPDATE;

      IF v_slot_id IS NULL THEN
        RAISE EXCEPTION 'SLOT_UNAVAILABLE: Target slot % is already occupied, closed, or unavailable.', v_emp.slot_id
          USING ERRCODE = '22023';
      END IF;
    ELSIF v_emp.vcode IS NOT NULL THEN
      SELECT id INTO v_slot_id
      FROM public.plantilla_slots
      WHERE legacy_vcode = v_emp.vcode
        AND closed_at IS NULL
        AND slot_status IN ('hr_processing', 'open', 'pipeline')
      ORDER BY slot_ordinal ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED;
    END IF;
  END IF;

  -- 7. INSERT INTO PLANTILLA
  IF v_is_pool THEN
    SELECT * INTO v_home_acct FROM accounts WHERE id = COALESCE(v_home_account_id, v_emp.account_id);

    INSERT INTO plantilla (
      account,              account_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,             last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,          pagibig_no,
      date_hired,           vacancy_id,              vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      is_pool_employee,     pool_type_id,
      requesting_account,   requesting_account_id,   requesting_store_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,              updated_by,
      created_at,           updated_at
    )
    VALUES (
      COALESCE(v_home_acct.account_name, v_emp.account), COALESCE(v_home_acct.id, v_emp.account_id),
      NULL, NULL,
      v_emp.position,           v_emp.position_id_snapshot,
      v_clean_id,               v_clean_id,
      v_formatted_name,         v_formatted_name,
      v_app.first_name,         v_app.middle_name,       v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot,       v_emp.philhealth_snapshot,    v_emp.pagibig_snapshot,
      v_emp.hired_date,         v_emp.vacancy_id,             v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name,          v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot,  v_emp.area_name_snapshot,
      v_emp.id,
      true,                     v_pool_type_id,
      v_emp.account,            v_emp.account_id,             v_emp.store_id,
      'Pool',
      'Active',                 CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

  ELSIF v_emp.coverage_slot_id IS NOT NULL OR COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Coverage' THEN
    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,         pagibig_no,
      date_hired,           vacancy_id,            vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      coverage_slot_id,     coverage_group_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,            updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
      v_emp.store_id, v_emp.store_name,
      v_emp.position, v_emp.position_id_snapshot,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.coverage_slot_id, v_emp.coverage_group_id,
      'Coverage',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_emp.coverage_slot_id IS NOT NULL THEN
      PERFORM public.fn_occupy_coverage_slot(
        p_coverage_slot_id => v_emp.coverage_slot_id,
        p_plantilla_id     => v_pl.id,
        p_performed_by     => v_actor_profile_id,
        p_source_fn        => p_source_fn
      );
    END IF;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);

  ELSIF COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Roving' THEN
    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,         pagibig_no,
      date_hired,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      roving_assignment_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,            updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.province_id,
      v_emp.position, v_emp.position_id_snapshot,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.roving_assignment_id,
      'Roving',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    INSERT INTO public.plantilla_store_links (
      plantilla_id, roving_assignment_id, hr_emploc_store_link_id,
      vacancy_id, vcode, store_name, account,
      status, linked_at, linked_by, created_by, updated_by
    )
    SELECT
      v_pl.id, sl.roving_assignment_id, sl.id,
      sl.vacancy_id, sl.vcode, sl.store_name, sl.account,
      'Active', NOW(), v_actor_profile_id, v_actor_profile_id, v_actor_profile_id
    FROM public.hr_emploc_store_links sl
    WHERE sl.hr_emploc_id = v_emp.id
      AND sl.status = 'Confirmed'
      AND sl.deleted_at IS NULL
      AND sl.vcode IS NOT NULL
    ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL) DO NOTHING;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);

  ELSE
    -- Pure stationary path
    INSERT INTO plantilla (
      account,              account_id,            chain_id,             store_id,
      store_name,           position,              position_id,
      province_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,           last_name,
      civil_status,         date_of_birth,
      contact_no,
      sss_no,               philhealth_no,          pagibig_no,
      date_hired,           vacancy_id,              vacancy_code_snapshot,
      vcode,
      hrco_name,            hrco_user_id_snapshot,
      om_user_id_snapshot,  atl_user_id_snapshot,
      area,                 area_name_snapshot,
      hr_emploc_id,
      deployment_type,
      status,               tagged_at,
      moved_by_user_id,     created_by,             updated_by,
      created_at,           updated_at
    )
    VALUES (
      v_emp.account, v_emp.account_id, v_emp.chain_id, v_emp.store_id,
      v_emp.store_name, v_emp.position, v_emp.position_id_snapshot,
      v_emp.province_id,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
      v_emp.vcode,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      'Stationary',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_slot_id IS NOT NULL THEN
      v_slot_auth := public.fn_set_slot_status(
        p_slot_id               => v_slot_id,
        p_new_status            => 'occupied',
        p_reason_code           => NULL,
        p_performed_by          => v_actor_profile_id,
        p_remarks               => 'Occupied by employee ' || v_clean_id,
        p_occupant_plantilla_id => v_pl.id
      );

      IF COALESCE(v_slot_auth->>'status', '') = 'blocked' THEN
        RAISE EXCEPTION 'SLOT_TRANSITION_BLOCKED: %',
          COALESCE(v_slot_auth->>'blocked_reason', v_slot_auth->>'reason', 'Slot transition blocked')
          USING ERRCODE = '22023';
      END IF;
    END IF;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);
  END IF;

  -- 8. Mark HR Emploc row as Moved to Plantilla
  UPDATE public.hr_emploc
  SET
    status                = 'Moved to Plantilla',
    emploc_no             = v_clean_id,
    moved_to_plantilla_at = NOW(),
    moved_to_plantilla_by = v_actor_profile_id,
    updated_at            = NOW()
  WHERE id = p_hr_emploc_id;

  RETURN v_pl;
END;
$function$;

REVOKE ALL ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) TO authenticated;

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
    AND closed_at IS NULL
    AND slot_status = 'open'
  ORDER BY slot_ordinal ASC
  LIMIT 1
  FOR UPDATE SKIP LOCKED;

  IF v_slot.id IS NULL THEN
    RAISE EXCEPTION 'NO_OPEN_SLOT: Store % has no available open slot for floating deployment.', v_store.store_name
      USING ERRCODE = '22023';
  END IF;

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

REVOKE ALL ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.confirm_applicant_onboard(
  p_applicant_id uuid,
  p_last_name text DEFAULT NULL::text,
  p_first_name text DEFAULT NULL::text,
  p_middle_name text DEFAULT NULL::text,
  p_full_name text DEFAULT NULL::text,
  p_contact_number text DEFAULT NULL::text,
  p_remarks text DEFAULT NULL::text,
  p_roving_assignment_id uuid DEFAULT NULL::uuid,
  p_hired_by_user_id uuid DEFAULT NULL::uuid,
  p_endorsed_by_deployer_id uuid DEFAULT NULL::uuid,
  p_endorsed_by_name text DEFAULT NULL::text,
  p_hired_date date DEFAULT NULL::date,
  p_vacancy_requirement_id uuid DEFAULT NULL::uuid
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_role        text    := public.get_my_role();
  v_role_level  integer := public.get_my_role_level();
  v_profile_id  uuid    := public.get_my_profile_id();
  v_actor_name  text    := public.get_my_full_name();
  v_hired_by_id uuid;
  v_app         public.applicants%ROWTYPE;
  v_vac         public.vacancies%ROWTYPE;
  v_hr          public.hr_emploc%ROWTYPE;
  v_is_roving   boolean;
  v_store_link_id uuid;
  v_late_result   jsonb;
  v_existing_plt      public.plantilla%ROWTYPE;
  v_roving_id         uuid;
  v_new_roving        boolean := false;
  v_plt_store_link_id uuid;
  v_existing_employee_no text;
  v_roving_hr_found   boolean := false;
  v_resolved_requirement_id uuid;
  v_slot_sync_result  jsonb;
  v_cg_store_id       uuid;
  v_target_slot       record;
  v_req_pos_id        uuid;
  v_req_pos_name      text;
BEGIN
  IF NOT (
    public.i_have_full_access()
    OR v_role_level = 30
    OR v_role IN ('OM', 'HRCO', 'ATL', 'TL', 'Operations Manager')
  ) THEN
    RAISE EXCEPTION 'forbidden: Ops Team, Data Team, or Super Admin required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_app
    FROM public.applicants
   WHERE id = p_applicant_id
  FOR UPDATE;

  IF NOT FOUND OR COALESCE(v_app.is_archived, false) THEN
    RAISE EXCEPTION 'applicant % not found or archived', p_applicant_id
      USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_app.status, 'New') IN (
    'Failed', 'Backout', 'Did Not Report', 'Rejected by Ops'
  ) THEN
    RAISE EXCEPTION
      'applicant % has terminal status % — cannot onboard',
      p_applicant_id, v_app.status
      USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_vac
    FROM public.vacancies
   WHERE vcode = v_app.vacancy_vcode
     AND deleted_at IS NULL
   ORDER BY created_at ASC
   LIMIT 1
  FOR UPDATE;

  -- If applicant is bound to a Coverage Group, delegate to confirm_coverage_group_onboarding
  IF v_app.coverage_group_id IS NOT NULL THEN
    v_cg_store_id := v_vac.store_id;
    IF v_cg_store_id IS NULL AND v_app.vacancy_vcode IS NOT NULL THEN
      SELECT s.id INTO v_cg_store_id
        FROM public.stores s
       WHERE upper(s.vcode) = upper(v_app.vacancy_vcode)
       LIMIT 1;
    END IF;

    IF v_cg_store_id IS NOT NULL THEN
      RETURN public.confirm_coverage_group_onboarding(
        p_applicant_id       => p_applicant_id,
        p_selected_store_ids => ARRAY[v_cg_store_id],
        p_hired_by_user_id   => p_hired_by_user_id,
        p_hired_date         => p_hired_date,
        p_remarks            => p_remarks
      );
    END IF;
  END IF;

  IF v_vac.id IS NULL THEN
    RAISE EXCEPTION 'vacancy % not found', v_app.vacancy_vcode
      USING ERRCODE = 'P0002';
  END IF;

  -- SEC-02 Scope Guard: verify target vacancy belongs to caller's allowed accounts
  IF NOT public.i_have_full_access()
     AND NOT (v_vac.account = ANY(public.get_my_allowed_accounts()))
     AND NOT (v_vac.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: vacancy % is outside caller account scope', v_vac.vcode
      USING ERRCODE = '42501';
  END IF;

  v_is_roving := COALESCE(p_roving_assignment_id, v_app.roving_assignment_id) IS NOT NULL;

  -- ── Idempotent Guard ──
  IF v_app.status = 'Confirmed Onboard' THEN
    IF v_is_roving THEN
      SELECT * INTO v_hr
        FROM public.hr_emploc
       WHERE roving_assignment_id = COALESCE(p_roving_assignment_id, v_app.roving_assignment_id)
         AND applicant_id = p_applicant_id
         AND deleted_at IS NULL
       LIMIT 1;
    ELSE
      SELECT * INTO v_hr
        FROM public.hr_emploc
       WHERE applicant_id = p_applicant_id
         AND deleted_at IS NULL
         AND (
           vcode = v_vac.vcode
           OR (applicant_name = v_app.full_name AND vcode = v_app.vacancy_vcode)
         )
       ORDER BY created_at DESC LIMIT 1;
    END IF;

    RETURN jsonb_build_object(
      'ok',               true,
      'applicant_id',     v_app.id,
      'applicant_status', v_app.status,
      'hr_emploc_id',     v_hr.id,
      'vcode',            v_app.vacancy_vcode,
      'idempotent',       true
    );
  END IF;

  -- Resolve requirement ID and specific requested position (locked under parent vacancy)
  v_resolved_requirement_id := COALESCE(p_vacancy_requirement_id, v_app.vacancy_requirement_id);

  IF v_resolved_requirement_id IS NOT NULL THEN
    PERFORM 1
      FROM public.vacancy_requirements
     WHERE id = v_resolved_requirement_id
    FOR UPDATE;
  ELSIF NOT v_is_roving THEN
    SELECT vr.id INTO v_resolved_requirement_id
      FROM public.vacancy_requirements vr
     WHERE vr.vacancy_id = v_vac.id
       AND GREATEST(
             (SELECT count(*) FROM public.plantilla p
               WHERE p.vacancy_requirement_id = vr.id
                 AND p.status = 'Active'
                 AND COALESCE(p.is_deleted, false) = false),
             (SELECT count(*) FROM public.applicants a
               WHERE a.vacancy_requirement_id = vr.id
                 AND a.status = 'Confirmed Onboard'
                 AND COALESCE(a.is_archived, false) = false
                 AND a.id <> p_applicant_id)
           ) < vr.hc_needed
     ORDER BY vr.created_at
     LIMIT 1
    FOR UPDATE;

    IF v_resolved_requirement_id IS NULL THEN
      SELECT id INTO v_resolved_requirement_id
        FROM public.vacancy_requirements
       WHERE vacancy_id = v_vac.id
       ORDER BY created_at
       LIMIT 1
      FOR UPDATE;
    END IF;
  END IF;

  -- Look up custom position if requirement specified
  IF v_resolved_requirement_id IS NOT NULL THEN
    SELECT vr.position_id, p.position_name
      INTO v_req_pos_id, v_req_pos_name
      FROM public.vacancy_requirements vr
      JOIN public.positions p ON p.id = vr.position_id
     WHERE vr.id = v_resolved_requirement_id;
  END IF;

  IF p_hired_by_user_id IS NOT NULL THEN
    v_hired_by_id := p_hired_by_user_id;
  ELSE
    v_hired_by_id := public.get_my_auth_uid();
  END IF;

  UPDATE public.applicants
     SET status               = 'Confirmed Onboard',
         last_name            = COALESCE(p_last_name,      last_name),
         first_name           = COALESCE(p_first_name,     first_name),
         middle_name          = COALESCE(p_middle_name,    middle_name),
         full_name            = COALESCE(p_full_name,      full_name),
         contact_number       = COALESCE(p_contact_number, contact_number),
         remarks              = COALESCE(p_remarks,        remarks),
         hired_date           = COALESCE(p_hired_date,     hired_date),
         hired_by             = v_hired_by_id::text,
         roving_assignment_id = COALESCE(
                                  p_roving_assignment_id,
                                  roving_assignment_id
                                ),
         vacancy_requirement_id = COALESCE(
                                    v_resolved_requirement_id,
                                    vacancy_requirement_id
                                  ),
         last_activity_at     = NOW(),
         last_activity_by     = v_profile_id,
         updated_at           = NOW()
   WHERE id = p_applicant_id;

  SELECT * INTO v_app FROM public.applicants WHERE id = p_applicant_id;

  -- Option A Fast-Track for existing Active Plantilla employee in same account
  SELECT plt.* INTO v_existing_plt
    FROM public.plantilla plt
   WHERE plt.account = v_vac.account
     AND (
       plt.employee_no ILIKE v_app.full_name
       OR LOWER(TRIM(plt.employee_name)) = LOWER(TRIM(v_app.full_name))
     )
     AND plt.status IN ('Active', 'On Leave')
     AND NOT COALESCE(plt.is_deleted, false)
     AND NOT COALESCE(plt.is_archived, false)
     AND plt.employee_no IS NOT NULL
   LIMIT 1
  FOR UPDATE;

  IF v_existing_plt.id IS NOT NULL THEN
    v_roving_id := COALESCE(v_existing_plt.roving_assignment_id, p_roving_assignment_id, v_app.roving_assignment_id);
    IF v_roving_id IS NULL AND v_existing_plt.coverage_slot_id IS NULL THEN
      INSERT INTO public.roving_assignments (
        master_applicant_id, account, account_id,
        primary_vcode, label, created_by, updated_by
      ) VALUES (
        v_app.id, v_vac.account, v_vac.account_id,
        COALESCE(v_existing_plt.vcode, v_vac.vcode),
        v_app.full_name,
        v_profile_id, v_profile_id
      ) RETURNING id INTO v_roving_id;

      UPDATE public.plantilla
         SET roving_assignment_id = v_roving_id,
             deployment_type      = 'Roving',
             updated_at           = NOW(),
             updated_by           = v_profile_id
       WHERE id = v_existing_plt.id;
    END IF;

    INSERT INTO public.plantilla_store_links (
      plantilla_id, roving_assignment_id, vacancy_id, vcode,
      store_name, account, status, linked_at, linked_by,
      created_by, updated_by
    ) VALUES (
      v_existing_plt.id,
      v_roving_id,
      v_vac.id,
      v_vac.vcode,
      v_vac.store_name,
      v_vac.account,
      'Active',
      NOW(),
      v_profile_id,
      v_profile_id,
      v_profile_id
    )
    ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL)
    DO UPDATE SET status = 'Active', unlinked_at = NULL, updated_at = NOW()
    RETURNING id INTO v_plt_store_link_id;

    FOR v_target_slot IN
      SELECT id, slot_status
        FROM public.plantilla_slots
       WHERE legacy_vcode = v_vac.vcode
         AND closed_at IS NULL
         AND slot_status IN ('open', 'pipeline', 'hr_processing')
       ORDER BY id
       FOR UPDATE
    LOOP
      IF v_target_slot.slot_status = 'pipeline' THEN
        v_slot_sync_result := public.fn_set_slot_status(
          p_slot_id               => v_target_slot.id,
          p_new_status            => 'hr_processing',
          p_reason_code           => 'REPLACEMENT',
          p_performed_by          => v_profile_id,
          p_remarks               => 'confirm_applicant_onboard: Option A fast-track pipeline->hr_processing for ' || v_vac.vcode,
          p_occupant_plantilla_id => NULL
        );
        IF COALESCE(v_slot_sync_result->>'status', '') = 'blocked' THEN
          RAISE EXCEPTION 'SLOT_TRANSITION_BLOCKED: %',
            COALESCE(v_slot_sync_result->>'blocked_reason', v_slot_sync_result->>'reason', 'Slot transition blocked')
            USING ERRCODE = '22023';
        END IF;
      END IF;

      v_slot_sync_result := public.fn_set_slot_status(
        p_slot_id               => v_target_slot.id,
        p_new_status            => 'occupied',
        p_reason_code           => NULL,
        p_performed_by          => v_profile_id,
        p_remarks               => 'confirm_applicant_onboard: Option A fast-track occupied by plantilla ' || v_existing_plt.id::text,
        p_occupant_plantilla_id => v_existing_plt.id
      );
      IF COALESCE(v_slot_sync_result->>'status', '') = 'blocked' THEN
        RAISE EXCEPTION 'SLOT_TRANSITION_BLOCKED: %',
          COALESCE(v_slot_sync_result->>'blocked_reason', v_slot_sync_result->>'reason', 'Slot transition blocked')
          USING ERRCODE = '22023';
      END IF;
    END LOOP;

    UPDATE public.vacancies
       SET status     = 'Filled',
           updated_at = NOW(),
           updated_by = v_profile_id
     WHERE id = v_vac.id;

    PERFORM public.fn_sync_employee_store_allocations(v_existing_plt.employee_no);

    RETURN jsonb_build_object(
      'ok',                      true,
      'applicant_id',            v_app.id,
      'applicant_status',        v_app.status,
      'hr_emploc_id',            NULL,
      'plantilla_id',            v_existing_plt.id,
      'plantilla_store_link_id', v_plt_store_link_id,
      'vcode',                   v_vac.vcode,
      'hired_by_user_id',        v_hired_by_id,
      'is_roving',               true,
      'fast_tracked',            true,
      'skipped_hr_emploc',       true
    );
  END IF;

  SELECT * INTO v_hr
    FROM public.hr_emploc
   WHERE applicant_id = p_applicant_id
     AND deleted_at IS NULL
   LIMIT 1;

  IF v_hr.id IS NOT NULL THEN
    UPDATE public.hr_emploc
       SET hr_status              = COALESCE(hr_status, 'Pending'),
           vacancy_requirement_id = COALESCE(vacancy_requirement_id, v_resolved_requirement_id),
           position_id_snapshot   = COALESCE(v_req_pos_id, v_hr.position_id_snapshot, v_vac.position_id),
           position               = COALESCE(v_req_pos_name, v_hr.position, v_vac.position),
           updated_at             = NOW()
      WHERE id = v_hr.id
     RETURNING * INTO v_hr;
  ELSE
    IF NOT v_is_roving THEN
      INSERT INTO public.hr_emploc (
        applicant_name, applicant_name_snapshot, applicant_id,
        vcode, vacancy_id, vacancy_code_snapshot,
        account, account_id, chain_id, store_id, province_id,
        area_name_snapshot, hrco_user_id_snapshot, om_user_id_snapshot,
        atl_user_id_snapshot, position_id_snapshot, position,
        store_name, hrco_name, status, hr_status, hired_date,
        deployed_by_user_id, created_by, updated_by, date_requested,
        assignment_type, roving_assignment_id, covered_stores,
        vacancy_requirement_id
      ) VALUES (
        v_app.full_name, v_app.full_name, v_app.id,
        v_vac.vcode, v_vac.id, v_vac.vcode,
        v_vac.account, v_vac.account_id, v_vac.chain_id, v_vac.store_id, v_vac.province_id,
        v_vac.area_name, v_vac.hrco_user_id, v_vac.om_user_id,
        v_vac.atl_user_id,
        COALESCE(v_req_pos_id, v_vac.position_id),
        COALESCE(v_req_pos_name, v_vac.position),
        v_vac.store_name, v_vac.hrco_name, 'Pending Emploc', 'Pending', v_app.hired_date,
        v_profile_id, v_profile_id, v_profile_id, NOW(),
        'Stationary'::public.hr_emploc_assignment_type,
        NULL, '[]'::jsonb,
        v_resolved_requirement_id
      )
      RETURNING * INTO v_hr;
    END IF;
  END IF;

  INSERT INTO public.employee_activity_log (
    emploc_no, vcode, activity_type, description, performed_by, metadata
  ) VALUES (
    COALESCE(v_hr.emploc_no, v_app.full_name),
    v_vac.vcode,
    'confirmed_onboard',
    'Applicant confirmed onboard and moved to HR Emploc for ' || v_vac.vcode,
    v_actor_name,
    jsonb_build_object(
      'applicant_id',               v_app.id,
      'hr_emploc_id',               v_hr.id,
      'vacancy_id',                 v_vac.id,
      'role',                       v_role,
      'hired_by_user_id',           v_hired_by_id,
      'endorsed_by_deployer_id',    p_endorsed_by_deployer_id,
      'endorsed_by_name',           p_endorsed_by_name,
      'is_roving',                  v_is_roving,
      'hired_date',                 v_app.hired_date,
      'late_store_linked',          v_late_result IS NOT NULL,
      'vacancy_requirement_id',     v_resolved_requirement_id,
      'movement_at',                NOW()
    )
  );

  RETURN jsonb_build_object(
    'ok',                      true,
    'applicant_id',            v_app.id,
    'applicant_status',        v_app.status,
    'hr_emploc_id',            v_hr.id,
    'vcode',                   v_vac.vcode,
    'hired_by_user_id',        v_hired_by_id,
    'is_roving',               v_is_roving
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text, date, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_sync_slot_to_hr_processing(
  p_vcode text,
  p_applicant_id uuid DEFAULT NULL::uuid,
  p_performed_by uuid DEFAULT NULL::uuid,
  p_source_fn text DEFAULT NULL::text,
  p_slot_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
/*
  Phase C upgrade — non-blocking pipeline→hr_processing slot sync (OHM2026_0045).
  Multi-slot hardened: resolves unowned available slots when p_slot_id is not provided,
  preventing duplicate key collisions on uq_hr_emploc_one_active_per_slot.
*/
DECLARE
  v_slot_id uuid;
  v_result  jsonb;
BEGIN

  -- ── 1. Explicit slot_id provided ──────────────────────────────────────────
  IF p_slot_id IS NOT NULL THEN
    v_slot_id := p_slot_id;
  END IF;

  -- ── 2. Fall back to applicant's already-bound slot_id ─────────────────────
  IF v_slot_id IS NULL AND p_applicant_id IS NOT NULL THEN
    SELECT slot_id INTO v_slot_id
    FROM   public.applicants
    WHERE  id = p_applicant_id
      AND  slot_id IS NOT NULL;
  END IF;

  -- ── 3. Fall back to locating an available unowned slot for this VCode ──────
  IF v_slot_id IS NULL THEN
    IF p_vcode IS NULL OR btrim(p_vcode) = '' THEN
      RAISE NOTICE
        'fn_sync_slot_to_hr_processing: skipped — p_vcode null/empty and p_slot_id null (source=%)',
        COALESCE(p_source_fn, 'unknown');
      RETURN NULL;
    END IF;

    -- Prioritize slots in 'pipeline' (already reserved for candidate), then 'open' slots.
    -- Crucially: exclude any slot that already belongs to an active (non-deleted) hr_emploc row.
    SELECT ps.id INTO v_slot_id
    FROM   public.plantilla_slots ps
    WHERE  ps.legacy_vcode = p_vcode
      AND  ps.is_roving    = false
      AND  ps.slot_status IN ('pipeline', 'open')
      AND  ps.closed_at IS NULL
      AND  ps.current_occupant_plantilla_id IS NULL
      AND  NOT EXISTS (
        SELECT 1 FROM public.hr_emploc he
        WHERE  he.slot_id = ps.id
          AND  he.deleted_at IS NULL
      )
    ORDER  BY
      CASE WHEN ps.slot_status = 'pipeline' THEN 0 ELSE 1 END,
      ps.slot_ordinal ASC, ps.created_at ASC, ps.id ASC
    LIMIT  1
    FOR UPDATE SKIP LOCKED;
  END IF;

  -- ── 4. Edge-case fallback for pre-slot legacy vacancies ────────────────────
  IF v_slot_id IS NULL THEN
    SELECT ps.id INTO v_slot_id
    FROM   public.plantilla_slots ps
    WHERE  ps.legacy_vcode = p_vcode
      AND  ps.is_roving    = false
      AND  NOT EXISTS (
        SELECT 1 FROM public.hr_emploc he
        WHERE  he.slot_id = ps.id
          AND  he.deleted_at IS NULL
      )
    ORDER  BY ps.slot_ordinal ASC
    LIMIT  1
    FOR UPDATE SKIP LOCKED;

    IF v_slot_id IS NULL THEN
      -- No available unowned slot for this VCODE
      RETURN NULL;
    END IF;
  END IF;

  -- ── 5. Transition slot to hr_processing ───────────────────────────────────
  SELECT public.fn_set_slot_status(
    p_slot_id               => v_slot_id,
    p_new_status            => 'hr_processing',
    p_reason_code           => 'REPLACEMENT',
    p_performed_by          => p_performed_by,
    p_remarks               => format(
      'Phase C / %s / VCODE=%s / applicant_id=%s / slot_id=%s',
      COALESCE(p_source_fn,    'unknown'),
      COALESCE(p_vcode,        'unknown'),
      COALESCE(p_applicant_id::text, 'null'),
      v_slot_id
    ),
    p_occupant_plantilla_id => NULL
  ) INTO v_result;

  IF (v_result->>'status') IN ('blocked', 'no_op') THEN
    RAISE NOTICE
      'fn_sync_slot_to_hr_processing: % for slot_id=% VCODE=% source=% — %',
      v_result->>'status',
      v_slot_id,
      COALESCE(p_vcode, 'unknown'),
      COALESCE(p_source_fn, 'unknown'),
      COALESCE(v_result->>'blocked_reason', 'same-state no_op');
  END IF;

  -- Ensure result always exposes the resolved slot_id
  IF v_result IS NOT NULL THEN
    v_result := v_result || jsonb_build_object('slot_id', v_slot_id);
  ELSE
    v_result := jsonb_build_object('status', 'ok', 'slot_id', v_slot_id);
  END IF;

  RETURN v_result;

EXCEPTION WHEN OTHERS THEN
  -- Non-blocking contract: log and skip. Host RPC transaction continues.
  RAISE NOTICE
    'fn_sync_slot_to_hr_processing: error for VCODE=% slot_id=% source=% — % (sqlstate=%)',
    COALESCE(p_vcode, 'null'),
    COALESCE(p_slot_id::text, 'null'),
    COALESCE(p_source_fn, 'unknown'),
    SQLERRM, SQLSTATE;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sync_slot_to_hr_processing(text, uuid, uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_sync_slot_to_hr_processing(text, uuid, uuid, text, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 1C. High #15 & M8 — Double-Approval / Double-Rejection Concurrency Guards
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_applicant_movement_request(
  p_request_id uuid,
  p_note       text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_me              public.users_profile%ROWTYPE;
  v_me_role_level   int;
  v_req             public.applicant_movement_requests%ROWTYPE;
  v_stages          text[];
  v_current_idx     int;
  v_next_stage      text;
  v_is_final        bool;
  v_next_approver   public.users_profile%ROWTYPE;
BEGIN
  -- ── Auth ──────────────────────────────────────────────────
  SELECT * INTO v_me FROM public.users_profile
  WHERE auth_user_id = auth.uid() AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: User not found' USING ERRCODE = '42501';
  END IF;

  SELECT r.role_level INTO v_me_role_level
  FROM public.roles r WHERE r.id = v_me.role_id;

  -- ── Fetch request (locked FOR UPDATE) ─────────────────────
  SELECT * INTO v_req FROM public.applicant_movement_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_NOT_FOUND: Request % not found', p_request_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- ── Support Re-execution of Failed Approved Requests ──────
  IF v_req.status = 'approved' AND v_req.execution_error IS NOT NULL THEN
    IF NOT (
      i_have_full_access()
      OR v_me.id = COALESCE(v_req.sa_approved_by, v_req.ha_approved_by, v_req.encoder_approved_by, v_req.requested_by)
    ) THEN
      RAISE EXCEPTION 'AMR_FORBIDDEN: Only SA/HA or the original approver can re-execute'
        USING ERRCODE = '42501';
    END IF;

    -- Clear error first (guarded against concurrent retry)
    UPDATE public.applicant_movement_requests
    SET execution_error = NULL, updated_at = now()
    WHERE id = p_request_id
      AND status = 'approved'
      AND execution_error IS NOT NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % is no longer eligible for retry.', p_request_id
        USING ERRCODE = '22023';
    END IF;

    BEGIN
      IF v_req.movement_type = 'TRANSFER' THEN
        PERFORM public.fn_amr_execute_transfer(p_request_id);
      ELSE
        PERFORM public.fn_amr_execute_swap(p_request_id);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Log execution failure but don't roll back approval
      UPDATE public.applicant_movement_requests
      SET execution_error = SQLERRM, updated_at = now()
      WHERE id = p_request_id;

      INSERT INTO public.applicant_movement_request_history (
        request_id, from_status, to_status, action,
        actor_id, actor_name, note
      ) VALUES (
        p_request_id, 'approved', 'approved', 'execution_failed',
        v_me.id, v_me.full_name,
        'Re-execution failed: ' || SQLERRM
      );
    END;

    -- Release reservation (idempotent)
    PERFORM public.fn_amr_release_reservation(p_request_id, 'approved');

    RETURN jsonb_build_object(
      'request_id',   p_request_id,
      'status',       'approved',
      'next_stage',   NULL,
      'is_final',     true,
      're_executed',  true
    );
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'AMR_INVALID: Request is not in pending status (current: %)', v_req.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- ── Authorize current approver ────────────────────────────
  CASE v_req.approval_stage
    WHEN 'encoder' THEN
      IF v_me_role_level <> 30 THEN
        IF NOT i_have_full_access() THEN
          RAISE EXCEPTION 'AMR_FORBIDDEN: Encoder stage requires Encoder role (or SA/HA override)'
            USING ERRCODE = '42501';
        END IF;
      END IF;
    WHEN 'ha' THEN
      IF NOT i_have_full_access() THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: HA stage requires Head Admin or Super Admin'
          USING ERRCODE = '42501';
      END IF;
    WHEN 'sa' THEN
      IF NOT (v_me_role_level >= 100) THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: SA stage requires Super Admin'
          USING ERRCODE = '42501';
      END IF;
    ELSE
      -- NULL (direct) — requester was SA/HA/same-account Encoder
      -- Only SA/HA can approve a "direct" request
      IF NOT i_have_full_access() THEN
        RAISE EXCEPTION 'AMR_FORBIDDEN: This request was submitted as direct approval — only SA/HA can confirm'
          USING ERRCODE = '42501';
      END IF;
  END CASE;

  -- ── Recalculate stages to find next ───────────────────────
  v_stages := public.fn_amr_determine_stages(
    v_req.requested_by_role_level,
    v_req.source_group_id,
    v_req.target_group_id,
    v_req.source_account_id,
    v_req.target_account_id
  );

  -- Find current index
  v_current_idx := array_position(v_stages, v_req.approval_stage);

  -- Next stage (if any)
  IF v_current_idx IS NULL OR v_current_idx >= array_length(v_stages, 1) THEN
    v_next_stage := NULL;
    v_is_final   := true;
  ELSE
    v_next_stage := v_stages[v_current_idx + 1];
    v_is_final   := false;
  END IF;

  -- If no stages array at all (direct), treat as final
  IF array_length(v_stages, 1) IS NULL THEN
    v_next_stage := NULL;
    v_is_final   := true;
  END IF;

  -- ── Stamp current stage approval ──────────────────────────
  UPDATE public.applicant_movement_requests
  SET
    approval_stage           = v_next_stage,
    status                   = CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    encoder_approved_by      = CASE WHEN v_req.approval_stage = 'encoder' THEN v_me.id ELSE encoder_approved_by END,
    encoder_approved_at      = CASE WHEN v_req.approval_stage = 'encoder' THEN now() ELSE encoder_approved_at END,
    ha_approved_by           = CASE WHEN v_req.approval_stage = 'ha' OR (v_req.approval_stage IS NULL AND i_have_full_access() AND NOT (v_me_role_level >= 100)) THEN v_me.id ELSE ha_approved_by END,
    ha_approved_at           = CASE WHEN v_req.approval_stage = 'ha' OR (v_req.approval_stage IS NULL AND i_have_full_access() AND NOT (v_me_role_level >= 100)) THEN now() ELSE ha_approved_at END,
    sa_approved_by           = CASE WHEN v_req.approval_stage = 'sa' OR (v_req.approval_stage IS NULL AND v_me_role_level >= 100) THEN v_me.id ELSE sa_approved_by END,
    sa_approved_at           = CASE WHEN v_req.approval_stage = 'sa' OR (v_req.approval_stage IS NULL AND v_me_role_level >= 100) THEN now() ELSE sa_approved_at END,
    updated_at               = now()
  WHERE id = p_request_id
    AND status = 'pending'
    AND approval_stage IS NOT DISTINCT FROM v_req.approval_stage;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % was already updated.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  -- ── Write history ─────────────────────────────────────────
  INSERT INTO public.applicant_movement_request_history (
    request_id, from_status, to_status, from_stage, to_stage,
    action, actor_id, actor_name, actor_role, actor_role_level, note
  ) VALUES (
    p_request_id,
    'pending',
    CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    v_req.approval_stage,
    v_next_stage,
    CASE WHEN v_is_final THEN 'approved_final' ELSE 'approved_stage' END,
    v_me.id,
    v_me.full_name,
    (SELECT role_name FROM public.roles WHERE id = v_me.role_id),
    v_me_role_level,
    COALESCE(p_note, 'Stage approved by ' || v_me.full_name)
  );

  -- ── Execute movement if final approval ────────────────────
  IF v_is_final THEN
    BEGIN
      IF v_req.movement_type = 'TRANSFER' THEN
        PERFORM public.fn_amr_execute_transfer(p_request_id);
      ELSE
        PERFORM public.fn_amr_execute_swap(p_request_id);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Log execution failure but don't roll back approval
      UPDATE public.applicant_movement_requests
      SET execution_error = SQLERRM, updated_at = now()
      WHERE id = p_request_id;

      INSERT INTO public.applicant_movement_request_history (
        request_id, from_status, to_status, action,
        actor_id, actor_name, note
      ) VALUES (
        p_request_id, 'approved', 'approved', 'execution_failed',
        v_me.id, v_me.full_name,
        'Execution failed: ' || SQLERRM
      );
    END;

    -- Release reservation
    PERFORM public.fn_amr_release_reservation(p_request_id, 'approved');

    -- Notify requester of approval
    PERFORM public.notify_user(
      (SELECT auth_user_id FROM public.users_profile WHERE id = v_req.requested_by),
      v_req.requested_by_role,
      'Applicant Movement Request Approved — ' || v_req.request_number,
      'Your ' || v_req.movement_type || ' request for vacancy ' || v_req.target_vacancy_vcode || ' has been approved and executed.',
      'approved',
      'applicant_movement',
      'applicant_movement',
      p_request_id::text,
      '/requests/applicant-movement/' || p_request_id::text,
      NULL
    );

  ELSE
    -- Notify next stage approver
    DECLARE
      v_next_role text := CASE v_next_stage
        WHEN 'encoder' THEN 'Encoder'
        WHEN 'ha'      THEN 'Head Admin'
        WHEN 'sa'      THEN 'Super Admin'
      END;
    BEGIN
      FOR v_next_approver IN
        SELECT up.* FROM public.users_profile up
        JOIN public.roles r ON r.id = up.role_id
        WHERE r.role_name = v_next_role
          AND up.is_active = true
          AND up.auth_user_id IS NOT NULL
          AND (v_next_role NOT IN ('Encoder') OR (
            up.group_id = v_req.source_group_id
            OR up.group_id = v_req.target_group_id
          ))
      LOOP
        PERFORM public.notify_user(
          v_next_approver.auth_user_id,
          v_next_role,
          'Action Required: Applicant Movement Request — ' || v_req.request_number,
          'Encoder has approved stage. Your review is now required for ' || v_req.movement_type || ' request.',
          'approval_required',
          'applicant_movement',
          'applicant_movement',
          p_request_id::text,
          '/requests/applicant-movement/' || p_request_id::text,
          NULL
        );
      END LOOP;
    END;
  END IF;

  RETURN jsonb_build_object(
    'request_id',   p_request_id,
    'status',       CASE WHEN v_is_final THEN 'approved' ELSE 'pending' END,
    'next_stage',   v_next_stage,
    'is_final',     v_is_final
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_applicant_movement_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_applicant_movement_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_applicant_movement_request(
  p_request_id uuid,
  p_reason     text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_me            public.users_profile%ROWTYPE;
  v_me_role_level int;
  v_req           public.applicant_movement_requests%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.users_profile
  WHERE auth_user_id = auth.uid() AND is_active = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: User not found' USING ERRCODE = '42501';
  END IF;

  SELECT r.role_level INTO v_me_role_level
  FROM public.roles r WHERE r.id = v_me.role_id;

  SELECT * INTO v_req FROM public.applicant_movement_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'AMR_NOT_FOUND: Request % not found', p_request_id
      USING ERRCODE = 'no_data_found';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'AMR_INVALID: Only pending requests can be rejected (current: %)', v_req.status
      USING ERRCODE = 'check_violation';
  END IF;

  -- Must be the current stage approver or SA/HA
  IF NOT (
    i_have_full_access()
    OR (v_req.approval_stage = 'encoder' AND v_me_role_level = 30)
    OR (v_req.approval_stage = 'ha' AND i_have_full_access())
    OR (v_req.approval_stage = 'sa' AND v_me_role_level >= 100)
    OR (v_req.approval_stage IS NULL AND i_have_full_access())
  ) THEN
    RAISE EXCEPTION 'AMR_FORBIDDEN: You do not have permission to reject this request at stage %', v_req.approval_stage
      USING ERRCODE = '42501';
  END IF;

  IF nullif(trim(coalesce(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION 'AMR_INVALID: Rejection reason is required'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.applicant_movement_requests
  SET status           = 'rejected',
      rejected_by      = v_me.id,
      rejected_at      = now(),
      rejection_reason = p_reason,
      updated_at       = now()
  WHERE id = p_request_id
    AND status = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Movement request % was already processed.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  PERFORM public.fn_amr_release_reservation(p_request_id, 'rejected');

  INSERT INTO public.applicant_movement_request_history (
    request_id, from_status, to_status, from_stage, to_stage,
    action, actor_id, actor_name, actor_role, actor_role_level, note
  ) VALUES (
    p_request_id, 'pending', 'rejected', v_req.approval_stage, NULL,
    'rejected', v_me.id, v_me.full_name,
    (SELECT role_name FROM public.roles WHERE id = v_me.role_id),
    v_me_role_level,
    'Rejected: ' || p_reason
  );

  -- Notify requester
  PERFORM public.notify_user(
    (SELECT auth_user_id FROM public.users_profile WHERE id = v_req.requested_by),
    v_req.requested_by_role,
    'Applicant Movement Request Rejected — ' || v_req.request_number,
    'Your ' || v_req.movement_type || ' request for vacancy ' || v_req.target_vacancy_vcode || ' was rejected. Reason: ' || p_reason,
    'rejected',
    'applicant_movement',
    'applicant_movement',
    p_request_id::text,
    '/requests/applicant-movement/' || p_request_id::text,
    NULL
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_applicant_movement_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_applicant_movement_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_deactivation_requests_batch(
  p_request_ids   uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_processor_id       uuid;
  v_batch_id           uuid;
  v_valid_count        int;
  v_input_count        int;
  v_invalid_ids        uuid[];
  v_requestor_rec      RECORD;
  v_deact_rec          RECORD;  -- Phase 6.4: per-plantilla slot sync loop
  v_notifications_sent int := 0;
  v_approved_count     int;
BEGIN
  -- ── Auth guard ───────────────────────────────────────────────
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_am_backoffice() OR public.i_have_full_access()) THEN
    RAISE EXCEPTION 'Insufficient permissions — Backoffice role required'
      USING ERRCODE = '42501';
  END IF;

  v_processor_id := public.get_current_profile_id();
  IF v_processor_id IS NULL THEN
    RAISE EXCEPTION 'No active profile found for authenticated user'
      USING ERRCODE = '42501';
  END IF;

  -- ── Input validation ─────────────────────────────────────────
  v_input_count := array_length(p_request_ids, 1);

  IF v_input_count IS NULL OR v_input_count = 0 THEN
    RAISE EXCEPTION 'p_request_ids must be a non-empty array'
      USING ERRCODE = '22023';
  END IF;

  -- Acquire deterministic row locks in id order to prevent deadlocks & double-approvals
  PERFORM 1
    FROM public.employee_deactivation_requests
   WHERE id = ANY(p_request_ids)
   ORDER BY id
   FOR UPDATE;

  -- Verify all IDs exist AND are Pending — fail whole batch if any invalid
  SELECT COUNT(*) INTO v_valid_count
    FROM public.employee_deactivation_requests
   WHERE id = ANY(p_request_ids)
     AND status = 'Pending'
     AND is_archived = false;

  IF v_valid_count <> v_input_count THEN
    SELECT array_agg(unnested) INTO v_invalid_ids
    FROM unnest(p_request_ids) AS unnested
    WHERE unnested NOT IN (
      SELECT id FROM public.employee_deactivation_requests
       WHERE id = ANY(p_request_ids)
         AND status = 'Pending'
         AND is_archived = false
    );

    RAISE EXCEPTION 'Batch validation failed: % of % request(s) are not in Pending status or do not exist. Invalid IDs: %',
      (v_input_count - v_valid_count), v_input_count, v_invalid_ids
      USING ERRCODE = 'P0001';
  END IF;

  -- ── Generate shared batch_id ─────────────────────────────────
  v_batch_id := gen_random_uuid();

  -- ── Approve all requests ─────────────────────────────────────
  UPDATE public.employee_deactivation_requests SET
    status                    = 'Approved',
    batch_id                  = v_batch_id,
    processed_by_profile_id   = v_processor_id,
    processed_at              = NOW(),
    updated_at                = NOW()
  WHERE id = ANY(p_request_ids)
    AND status = 'Pending'
    AND is_archived = false;

  GET DIAGNOSTICS v_approved_count = ROW_COUNT;

  IF v_approved_count <> v_input_count THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Only % of % deactivation request(s) remained Pending.',
      v_approved_count, v_input_count
      USING ERRCODE = '22023';
  END IF;

  -- ── Update plantilla rows ────────────────────────────────────
  UPDATE public.plantilla p SET
    status                    = 'Deactivated',
    deactivated_at            = NOW(),
    deactivated_by            = v_processor_id,
    deactivated_visible_until = NOW() + INTERVAL '15 days',
    inactive_visible_until    = NULL,
    updated_at                = NOW()
  FROM public.employee_deactivation_requests r
  WHERE r.id = ANY(p_request_ids)
    AND p.id = r.plantilla_id;

  -- ── Audit log — one row per approved request ─────────────────
  INSERT INTO public.employee_deactivation_audit_log (
    request_id,
    plantilla_id,
    action,
    performed_by_profile_id,
    metadata
  )
  SELECT
    r.id,
    r.plantilla_id,
    'APPROVED',
    v_processor_id,
    jsonb_build_object(
      'batch_size',   v_approved_count,
      'batch_id',     v_batch_id
    )
  FROM public.employee_deactivation_requests r
  WHERE r.id = ANY(p_request_ids);

  -- ── Phase 6.4: non-blocking slot occupied→open sync per deactivated plantilla ─
  -- Wires the deactivation approval into the slot lifecycle model so each matching
  -- plantilla slot reopens (occupied→open) and its occupant link is cleared.
  -- fn_sync_slot_to_open is non-blocking: errors are logged via RAISE NOTICE and
  -- never propagate into this batch approval. Roving carve-out is handled inside
  -- fn_sync_slot_to_open (deployment_type = 'Roving' → skip).
  -- Reason code RESIGNED: deactivation batch carries no per-employee separation type;
  -- RESIGNED is the canonical code for occupant departure / slot reopen.
  FOR v_deact_rec IN
    SELECT r.plantilla_id
      FROM public.employee_deactivation_requests r
     WHERE r.id = ANY(p_request_ids)
  LOOP
    PERFORM public.fn_sync_slot_to_open(
      p_plantilla_id => v_deact_rec.plantilla_id,
      p_reason_code  => 'RESIGNED',
      p_performed_by => v_processor_id,
      p_source_fn    => 'approve_deactivation_requests_batch'
    );
  END LOOP;

  -- ── Notifications — one per unique requestor ──────────────────
  -- recipient_user_id references auth.users(id) via users_profile.auth_user_id.
  -- Profiles with no linked auth user are skipped silently so a missing
  -- linkage never aborts the whole approval batch.
  -- OHM2026_2064: fixed to use auth_user_id (not requestor_profile_id) to avoid
  -- notifications_user_id_fkey FK violation.
  FOR v_requestor_rec IN
    SELECT
      r.requestor_profile_id,
      COUNT(*)::int AS request_count,
      COALESCE(ro.role_name, 'ops') AS requestor_role,
      up.auth_user_id AS requestor_auth_user_id
    FROM public.employee_deactivation_requests r
    LEFT JOIN public.users_profile up ON up.id = r.requestor_profile_id
    LEFT JOIN public.roles ro ON ro.id = up.role_id
    WHERE r.id = ANY(p_request_ids)
    GROUP BY r.requestor_profile_id, ro.role_name, up.auth_user_id
  LOOP
    IF v_requestor_rec.requestor_auth_user_id IS NULL THEN
      CONTINUE;
    END IF;

    INSERT INTO public.notifications (
      recipient_role,
      recipient_user_id,
      notification_type,
      event_type,
      title,
      message,
      deep_link_route,
      reference_type,
      reference_id
    ) VALUES (
      COALESCE(v_requestor_rec.requestor_role, 'ops'),
      v_requestor_rec.requestor_auth_user_id,
      'deactivation',
      'DEACTIVATION_PROCESSED',
      'Deactivation Requests Processed',
      v_requestor_rec.request_count || ' deactivation request(s) have been approved.',
      '/deactivation/my-requests',
      'deactivation_batch',
      v_batch_id::text
    );

    v_notifications_sent := v_notifications_sent + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'approved',           v_approved_count,
    'batch_id',           v_batch_id,
    'notifications_sent', v_notifications_sent
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_deactivation_requests_batch(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_deactivation_requests_batch(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_deactivation_requests_batch(
  p_request_ids   uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_processor_id        uuid;
  v_batch_id            uuid;
  v_valid_count         int;
  v_input_count         int;
  v_invalid_ids         uuid[];
  v_requestor_rec       RECORD;
  v_notifications_sent  int := 0;
  v_rejected_count      int;
BEGIN
  -- ── Auth guard ───────────────────────────────────────────────
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_am_backoffice() OR public.i_have_full_access()) THEN
    RAISE EXCEPTION 'Insufficient permissions — Backoffice role required'
      USING ERRCODE = '42501';
  END IF;

  v_processor_id := public.get_current_profile_id();
  IF v_processor_id IS NULL THEN
    RAISE EXCEPTION 'No active profile found for authenticated user'
      USING ERRCODE = '42501';
  END IF;

  -- ── Input validation ─────────────────────────────────────────
  v_input_count := array_length(p_request_ids, 1);

  IF v_input_count IS NULL OR v_input_count = 0 THEN
    RAISE EXCEPTION 'p_request_ids must be a non-empty array'
      USING ERRCODE = '22023';
  END IF;

  -- Acquire deterministic row locks in id order to prevent deadlocks & double-rejections
  PERFORM 1
    FROM public.employee_deactivation_requests
   WHERE id = ANY(p_request_ids)
   ORDER BY id
   FOR UPDATE;

  SELECT COUNT(*) INTO v_valid_count
    FROM public.employee_deactivation_requests
   WHERE id = ANY(p_request_ids)
     AND status = 'Pending'
     AND is_archived = false;

  IF v_valid_count <> v_input_count THEN
    SELECT array_agg(unnested) INTO v_invalid_ids
    FROM unnest(p_request_ids) AS unnested
    WHERE unnested NOT IN (
      SELECT id FROM public.employee_deactivation_requests
       WHERE id = ANY(p_request_ids)
         AND status = 'Pending'
         AND is_archived = false
    );

    RAISE EXCEPTION 'Batch validation failed: % of % request(s) are not in Pending status or do not exist. Invalid IDs: %',
      (v_input_count - v_valid_count), v_input_count, v_invalid_ids
      USING ERRCODE = 'P0001';
  END IF;

  -- ── Generate shared batch_id ─────────────────────────────────
  v_batch_id := gen_random_uuid();

  -- ── Reject all requests ──────────────────────────────────────
  UPDATE public.employee_deactivation_requests SET
    status                    = 'Rejected',
    batch_id                  = v_batch_id,
    processed_by_profile_id   = v_processor_id,
    processed_at              = NOW(),
    updated_at                = NOW()
  WHERE id = ANY(p_request_ids)
    AND status = 'Pending'
    AND is_archived = false;

  GET DIAGNOSTICS v_rejected_count = ROW_COUNT;

  IF v_rejected_count <> v_input_count THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Only % of % deactivation request(s) remained Pending.',
      v_rejected_count, v_input_count
      USING ERRCODE = '22023';
  END IF;

  -- ── Update plantilla rows — reset to Rejected Deactivation ───
  -- Employee stays visible in Inactive tab; Ops may resubmit.
  UPDATE public.plantilla p SET
    status                  = 'Rejected Deactivation',
    inactive_visible_until  = NOW() + INTERVAL '30 days',
    updated_at              = NOW()
  FROM public.employee_deactivation_requests r
  WHERE r.id = ANY(p_request_ids)
    AND p.id = r.plantilla_id;

  -- ── Audit log ────────────────────────────────────────────────
  INSERT INTO public.employee_deactivation_audit_log (
    request_id,
    plantilla_id,
    action,
    performed_by_profile_id,
    metadata
  )
  SELECT
    r.id,
    r.plantilla_id,
    'REJECTED',
    v_processor_id,
    jsonb_build_object(
      'batch_size', v_rejected_count,
      'batch_id',   v_batch_id
    )
  FROM public.employee_deactivation_requests r
  WHERE r.id = ANY(p_request_ids);

  -- ── Notifications — one per unique requestor ──────────────────
  -- recipient_user_id references auth.users(id) via users_profile.auth_user_id.
  -- Profiles with no linked auth user are skipped silently so a missing
  -- linkage never aborts the whole rejection batch.
  FOR v_requestor_rec IN
    SELECT
      r.requestor_profile_id,
      COUNT(*)::int AS request_count,
      COALESCE(ro.role_name, 'ops') AS requestor_role,
      up.auth_user_id AS requestor_auth_user_id
    FROM public.employee_deactivation_requests r
    LEFT JOIN public.users_profile up ON up.id = r.requestor_profile_id
    LEFT JOIN public.roles ro ON ro.id = up.role_id
    WHERE r.id = ANY(p_request_ids)
    GROUP BY r.requestor_profile_id, ro.role_name, up.auth_user_id
  LOOP
    IF v_requestor_rec.requestor_auth_user_id IS NULL THEN
      CONTINUE;
    END IF;

    INSERT INTO public.notifications (
      recipient_role,
      recipient_user_id,
      notification_type,
      event_type,
      title,
      message,
      deep_link_route,
      reference_type,
      reference_id
    ) VALUES (
      COALESCE(v_requestor_rec.requestor_role, 'ops'),
      v_requestor_rec.requestor_auth_user_id,
      'deactivation',
      'DEACTIVATION_PROCESSED',
      'Deactivation Requests Processed',
      v_requestor_rec.request_count || ' deactivation request(s) have been rejected.',
      '/deactivation/my-requests',
      'deactivation_batch',
      v_batch_id::text
    );

    v_notifications_sent := v_notifications_sent + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'rejected',           v_rejected_count,
    'batch_id',           v_batch_id,
    'notifications_sent', v_notifications_sent
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_deactivation_requests_batch(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_deactivation_requests_batch(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_vacancy_closure_request(
  p_request_id   uuid,
  p_status       text,
  p_reviewed_by  text,
  p_remarks      text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_req RECORD;
  v_effective_role text;
  v_has_perm boolean := false;
BEGIN
  -- Authenticated check
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Authentication required.' USING ERRCODE = '42501';
  END IF;

  -- Status check
  IF p_status NOT IN ('Approved', 'Rejected') THEN
    RAISE EXCEPTION 'VALIDATION: Status must be either Approved or Rejected.' USING ERRCODE = '22023';
  END IF;

  -- RBAC Permission check
  v_has_perm := (
    public.is_super_admin()
    OR public.fn_current_user_can('vacancy', 'vacancy', 'approve_closure')
    OR public.fn_current_user_can('approvals', 'vacancy', 'approve_closure')
  );

  IF NOT v_has_perm THEN
    RAISE EXCEPTION 'FORBIDDEN: Insufficient permission to review vacancy closure requests.' USING ERRCODE = '42501';
  END IF;

  -- Target closure request lookup (locked FOR UPDATE)
  SELECT id, vacancy_vcode, status
  INTO v_req
  FROM public.vacancy_closure_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF v_req.id IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Vacancy closure request % not found.', p_request_id USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status != 'Pending' THEN
    RAISE EXCEPTION 'VALIDATION: Closure request % is already %.', p_request_id, v_req.status USING ERRCODE = '22023';
  END IF;

  -- Apply mutation (fires trigger on_closure_reviewed -> handle_closure_approval)
  UPDATE public.vacancy_closure_requests
  SET status = p_status,
      reviewed_by = p_reviewed_by,
      reviewed_at = NOW(),
      reviewer_remarks = p_remarks
  WHERE id = p_request_id
    AND status = 'Pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Closure request % was already reviewed.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'request_id', p_request_id,
    'vacancy_vcode', v_req.vacancy_vcode,
    'status', p_status
  );
END;
$$;

REVOKE ALL ON FUNCTION public.review_vacancy_closure_request(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_vacancy_closure_request(uuid, text, text, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_account_request_v2(
  p_request_id uuid,
  p_reason     text,
  p_remarks    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_uid     uuid := auth.uid();
  v_caller_profile uuid;
  v_req            public.account_requests%ROWTYPE;
  v_clean_reason   text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_clean_remarks  text := NULLIF(btrim(COALESCE(p_remarks, '')), '');
  v_notes          text;
BEGIN
  IF v_caller_uid IS NULL THEN
    RAISE EXCEPTION 'UNAUTHENTICATED: Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only Super Admin or Head Admin can reject account requests.'
      USING ERRCODE = '42501';
  END IF;

  IF v_clean_reason IS NULL THEN
    RAISE EXCEPTION 'VALIDATION: Rejection reason is required.'
      USING ERRCODE = '22023';
  END IF;

  v_caller_profile := public.get_my_profile_id();

  SELECT *
    INTO v_req
    FROM public.account_requests
   WHERE id = p_request_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Account request % not found.', p_request_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status::text <> 'pending' THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Account request % is already %.', p_request_id, v_req.status::text
      USING ERRCODE = '22023';
  END IF;

  v_notes := CASE
    WHEN v_clean_remarks IS NOT NULL THEN v_clean_reason || E'\n\n' || v_clean_remarks
    ELSE v_clean_reason
  END;

  UPDATE public.account_requests
     SET status           = 'rejected'::public.account_request_status,
         rejection_reason = v_clean_reason,
         notes            = v_notes,
         reviewed_by      = v_caller_uid,
         reviewed_at      = NOW(),
         rejected_by      = v_caller_profile,
         rejected_at      = NOW(),
         updated_at       = NOW()
   WHERE id = p_request_id
     AND status::text = 'pending';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Account request % was already processed.', p_request_id
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_uid,
    'User Access',
    'REJECT_REQUEST'::public.audit_action,
    p_request_id,
    to_jsonb(v_req),
    jsonb_build_object(
      'status',           'rejected',
      'rejection_reason', v_clean_reason,
      'notes',            v_notes,
      'reviewed_by',      v_caller_uid,
      'rejected_by',      v_caller_profile,
      'business_action',  'REJECT_ACCOUNT_REQUEST'
    )
  );

  RETURN jsonb_build_object(
    'ok',         true,
    'request_id', p_request_id,
    'status',     'rejected',
    'notes',      v_notes
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_account_request_v2(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_account_request_v2(uuid, text, text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 1D. High #16 & M7 — Super Admin Quorum, Temp Override FK & Acting Sessions
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_user_active(p_profile_id uuid, p_is_active boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id    UUID;
  v_caller_level INT;
  v_target_name  TEXT;
  v_target_role  TEXT;
  v_old_state    BOOLEAN;
  v_sync_acc     RECORD;
BEGIN
  v_caller_id := auth.uid();

  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level
    INTO v_caller_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_caller_id;

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Fetch target (locked FOR UPDATE) ──────────────────────────────────────
  SELECT up.full_name, r.role_name, up.is_active
    INTO v_target_name, v_target_role, v_old_state
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = p_profile_id
   FOR UPDATE OF up;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user profile not found: %', p_profile_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard: self-action blocked ─────────────────────────────────────────────
  IF EXISTS (
    SELECT 1 FROM public.users_profile
     WHERE id = p_profile_id AND auth_user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'cannot change your own active status'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: Head Admin cannot deactivate a Super Admin ─────────────────────
  IF NOT p_is_active
     AND v_target_role IN ('Super Admin', 'superAdmin', 'super_admin')
     AND COALESCE(v_caller_level, 0) < 100 THEN
    RAISE EXCEPTION 'only Super Admin can deactivate another Super Admin'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: cannot deactivate the last active Super Admin (serialized) ─────
  IF NOT p_is_active AND v_target_role IN ('Super Admin', 'superAdmin', 'super_admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

    IF (
      SELECT COUNT(*) FROM public.users_profile up2
      JOIN public.roles r2 ON r2.id = up2.role_id
      WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
        AND up2.is_active = TRUE
        AND up2.archived_at IS NULL
        AND up2.id <> p_profile_id
    ) = 0 THEN
      RAISE EXCEPTION 'cannot deactivate the last active Super Admin'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── Apply ─────────────────────────────────────────────────────────────────
  UPDATE public.users_profile
     SET is_active   = p_is_active,
         archived_at = CASE WHEN p_is_active THEN NULL ELSE archived_at END,
         archived_by = CASE WHEN p_is_active THEN NULL ELSE archived_by END,
         updated_at  = NOW()
   WHERE id = p_profile_id;

  -- ── Audit — fixed: explicit ::audit_action cast ───────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_id,
    'User Management',
    (CASE WHEN p_is_active THEN 'ACTIVATE_USER' ELSE 'DEACTIVATE_USER' END)::audit_action,
    p_profile_id,
    jsonb_build_object('is_active', v_old_state, 'full_name', v_target_name),
    jsonb_build_object('is_active', p_is_active, 'full_name', v_target_name)
  );

  -- ── Re-evaluate HRCO auto tags if target was/is HRCO ─────────────────────
  IF v_target_role = 'HRCO' THEN
    FOR v_sync_acc IN
      SELECT DISTINCT a.id AS account_id
        FROM public.user_scopes us
        JOIN public.accounts a ON (a.id = us.account_id OR (us.account_id IS NULL AND a.group_id = us.group_id))
       WHERE us.user_id = p_profile_id
    LOOP
      PERFORM public.fn_reevaluate_hrco_auto_tags(v_sync_acc.account_id);
    END LOOP;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_user_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_active(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_archive_user_account(
  p_profile_id UUID
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id    UUID;
  v_caller_level INT;
  v_target_name  TEXT;
  v_target_role  TEXT;
  v_target_active BOOLEAN;
BEGIN
  v_caller_id := auth.uid();

  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level
    INTO v_caller_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_caller_id;

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Fetch target (locked FOR UPDATE) ──────────────────────────────────────
  SELECT up.full_name, r.role_name, up.is_active
    INTO v_target_name, v_target_role, v_target_active
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = p_profile_id
   FOR UPDATE OF up;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user profile not found: %', p_profile_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard: self-archive blocked ───────────────────────────────────────────
  IF EXISTS (
    SELECT 1 FROM public.users_profile
     WHERE id = p_profile_id AND auth_user_id = v_caller_id
  ) THEN
    RAISE EXCEPTION 'cannot archive your own account'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: Head Admin cannot archive a Super Admin ────────────────────────
  IF v_target_role IN ('Super Admin', 'superAdmin', 'super_admin')
     AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'only Super Admin can archive another Super Admin account'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: cannot archive the last active Super Admin (serialized) ────────
  IF v_target_role IN ('Super Admin', 'superAdmin', 'super_admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

    IF (
      SELECT COUNT(*) FROM public.users_profile up2
      JOIN public.roles r2 ON r2.id = up2.role_id
      WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
        AND up2.is_active = TRUE
        AND up2.archived_at IS NULL
        AND up2.id <> p_profile_id
    ) = 0 THEN
      RAISE EXCEPTION 'cannot archive the last active Super Admin'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── Apply (soft archive only — no hard delete) ────────────────────────────
  UPDATE public.users_profile
     SET is_active   = FALSE,
         archived_at = NOW(),
         archived_by = v_caller_id,
         updated_at  = NOW()
   WHERE id = p_profile_id;

  -- ── Audit ─────────────────────────────────────────────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_id,
    'User Management',
    'ARCHIVE_USER'::audit_action,
    p_profile_id,
    jsonb_build_object('is_active', v_target_active, 'full_name', v_target_name),
    jsonb_build_object('is_active', FALSE, 'archived_at', NOW(), 'full_name', v_target_name)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.fn_archive_user_account(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_archive_user_account(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.upsert_user_profile_and_scopes(
  p_full_name   TEXT,
  p_email       TEXT,
  p_role_id     UUID,
  p_group_ids   UUID[],
  p_account_ids UUID[] DEFAULT '{}',
  p_profile_id  UUID DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_level  INT;
  v_caller_role   TEXT;
  v_target_level  INT;
  v_target_role   TEXT;
  v_profile_id    UUID := p_profile_id;
  v_gid           UUID;
  v_old_data      jsonb;
  v_old_role_name TEXT;
  v_has_accounts  BOOLEAN;
  v_sync_acc      RECORD;
BEGIN
  -- ── Auth ──────────────────────────────────────────────────────────────────
  SELECT r.role_level, r.role_name
    INTO v_caller_level, v_caller_role
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = auth.uid();

  IF COALESCE(v_caller_level, 0) < 90 THEN
    RAISE EXCEPTION 'unauthorized: requires Head Admin or higher'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard (a): Head Admin cannot create new users ─────────────────────────
  IF p_profile_id IS NULL AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'only Super Admin can create new user accounts'
      USING ERRCODE = '42501';
  END IF;

  -- ── Risk Control Gate (Phase 1) ────────────────────────────────────────────
  PERFORM public.fn_assert_risk_control_enabled('risk_role_editing');

  -- ── Resolve target role ───────────────────────────────────────────────────
  SELECT role_name, role_level
    INTO v_target_role, v_target_level
    FROM public.roles
   WHERE id = p_role_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'role not found: %', p_role_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard (b): cannot assign a role at or above own level ─────────────────
  IF COALESCE(v_target_level, 0) >= COALESCE(v_caller_level, 0)
     AND v_caller_level < 100 THEN
    RAISE EXCEPTION 'cannot assign a role at or above your own level (your level: %, role level: %)',
      v_caller_level, v_target_level
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard (c): every account in p_account_ids must belong to selected groups ──
  IF EXISTS (
    SELECT 1 FROM public.accounts a
    WHERE a.id = ANY(p_account_ids)
      AND NOT (a.group_id = ANY(p_group_ids))
  ) THEN
    RAISE EXCEPTION 'one or more accounts do not belong to selected groups'
      USING ERRCODE = '22023';
  END IF;

  -- ── Update or insert users_profile ────────────────────────────────────────
  IF v_profile_id IS NOT NULL THEN
    SELECT to_jsonb(up.*), r.role_name
      INTO v_old_data, v_old_role_name
      FROM public.users_profile up
      LEFT JOIN public.roles r ON r.id = up.role_id
     WHERE up.id = v_profile_id
     FOR UPDATE OF up;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'user profile not found: %', v_profile_id
        USING ERRCODE = 'P0002';
    END IF;

    -- Guard: cannot demote the last active Super Admin (serialized)
    IF v_old_role_name IN ('Super Admin', 'superAdmin', 'super_admin')
       AND v_target_role NOT IN ('Super Admin', 'superAdmin', 'super_admin') THEN
      PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

      IF (
        SELECT COUNT(*) FROM public.users_profile up2
        JOIN public.roles r2 ON r2.id = up2.role_id
        WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
          AND up2.is_active = TRUE
          AND up2.archived_at IS NULL
          AND up2.id <> v_profile_id
      ) = 0 THEN
        RAISE EXCEPTION 'cannot demote the last active Super Admin'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- When updating user role/scopes, restore active status and clear archived flags
    UPDATE public.users_profile
       SET full_name   = p_full_name,
           email       = p_email,
           role_id     = p_role_id,
           is_active   = TRUE,
           archived_at = NULL,
           archived_by = NULL,
           updated_at  = NOW()
     WHERE id = v_profile_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'user profile not found: %', v_profile_id
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    -- Only reachable by Super Admin (guard (a) above)
    INSERT INTO public.users_profile (full_name, email, role_id, is_active)
    VALUES (p_full_name, p_email, p_role_id, TRUE)
    RETURNING id INTO v_profile_id;
  END IF;

  -- ── Replace permanent scopes only (preserve active temp_override_id scopes) ─
  DELETE FROM public.user_scopes
   WHERE user_id = v_profile_id
     AND temp_override_id IS NULL;

  FOREACH v_gid IN ARRAY p_group_ids LOOP
    -- Check if this group has specific account restrictions in p_account_ids
    SELECT EXISTS (
      SELECT 1 FROM public.accounts WHERE id = ANY(p_account_ids) AND group_id = v_gid
    ) INTO v_has_accounts;

    IF v_has_accounts THEN
      -- Specific account scopes (promote any overlapping temp override scope to permanent)
      INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
      SELECT v_profile_id, v_gid, a.id, NULL
      FROM public.accounts a
      WHERE a.id = ANY(p_account_ids) AND a.group_id = v_gid
      ON CONFLICT (user_id, group_id, account_id)
      DO UPDATE SET temp_override_id = NULL;
    ELSE
      -- Only create group-level row if NO specific accounts were provided across the entire payload.
      -- If specific accounts WERE provided, do NOT create an un-pruned group-wide wildcard row!
      IF COALESCE(array_length(p_account_ids, 1), 0) = 0 THEN
        UPDATE public.user_scopes
           SET temp_override_id = NULL
         WHERE user_id    = v_profile_id
           AND group_id   = v_gid
           AND account_id IS NULL;

        IF NOT FOUND THEN
          INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
          VALUES (v_profile_id, v_gid, NULL, NULL);
        END IF;
      END IF;
    END IF;
  END LOOP;

  -- ── Audit — explicit ::audit_action cast ──────────────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    auth.uid(),
    'User Management',
    (CASE WHEN p_profile_id IS NULL THEN 'CREATE_USER' ELSE 'UPDATE_USER_ROLE' END)::audit_action,
    v_profile_id,
    v_old_data,
    jsonb_build_object(
      'full_name', p_full_name,
      'email',     p_email,
      'role_id',   p_role_id,
      'role_name', v_target_role,
      'group_ids', p_group_ids,
      'account_ids', p_account_ids
    )
  );

  -- ── Re-evaluate HRCO auto tags for affected accounts ───────────────────────
  FOR v_sync_acc IN
    SELECT DISTINCT a.id AS account_id
      FROM public.accounts a
     WHERE (a.id = ANY(p_account_ids))
        OR (a.group_id = ANY(p_group_ids))
  LOOP
    PERFORM public.fn_reevaluate_hrco_auto_tags(v_sync_acc.account_id);
  END LOOP;

  RETURN v_profile_id;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_user_profile_and_scopes(text, text, uuid, uuid[], uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.upsert_user_profile_and_scopes(text, text, uuid, uuid[], uuid[], uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.grant_temp_permission_override(
  p_user_id             uuid,
  p_additional_groups   text[],
  p_expires_at          timestamptz,
  p_reason              text      DEFAULT NULL,
  p_notify_user         boolean   DEFAULT true,
  p_granted_by          text      DEFAULT NULL,
  p_additional_accounts uuid[]    DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_override_id  uuid;
  v_group_name   text;
  v_group_id     uuid;
  v_acc_names    text[];
  v_has_accounts boolean;
BEGIN
  -- Auth: only SA or HA may call this RPC (trigger also validates on INSERT)
  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin or Head Admin can grant permission overrides.';
  END IF;

  IF p_user_id = public.get_my_profile_id() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Cannot grant a permission override to yourself.';
  END IF;

  IF p_expires_at IS NULL OR p_expires_at <= NOW() THEN
    RAISE EXCEPTION 'VALIDATION_ERROR: expires_at must be a future timestamp.';
  END IF;

  v_has_accounts := COALESCE(array_length(p_additional_accounts, 1), 0) > 0;

  IF v_has_accounts THEN
    SELECT COALESCE(array_agg(a.account_name ORDER BY a.account_name), '{}'::text[])
      INTO v_acc_names
      FROM public.accounts a
     WHERE a.id = ANY(p_additional_accounts);
  END IF;

  -- Insert the override record (trigger re-validates before row is written)
  INSERT INTO public.temp_permission_overrides (
    user_id,
    granted_by,
    additional_groups,
    additional_accounts,
    additional_account_names,
    reason,
    expires_at,
    is_active,
    notify_user
  ) VALUES (
    p_user_id,
    COALESCE(p_granted_by, public.get_my_profile_id()::text),
    p_additional_groups,
    CASE WHEN v_has_accounts THEN p_additional_accounts ELSE NULL END,
    CASE WHEN v_has_accounts THEN v_acc_names ELSE NULL END,
    NULLIF(TRIM(COALESCE(p_reason, '')), ''),
    p_expires_at,
    true,
    COALESCE(p_notify_user, true)
  )
  RETURNING id INTO v_override_id;

  -- Lock target profile row to serialize concurrent scope edits and override grants
  PERFORM 1 FROM public.users_profile WHERE id = p_user_id FOR UPDATE;

  -- Upsert temporary user_scopes tagged with temp_override_id (never overwrite permanent scopes)
  IF v_has_accounts THEN
    INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
    SELECT p_user_id, a.group_id, a.id, v_override_id
      FROM public.accounts a
     WHERE a.id = ANY(p_additional_accounts)
    ON CONFLICT (user_id, group_id, account_id) DO NOTHING;
  ELSE
    FOREACH v_group_name IN ARRAY p_additional_groups LOOP
      SELECT id INTO v_group_id
        FROM public.groups
       WHERE group_name = v_group_name
       LIMIT 1;

      IF v_group_id IS NOT NULL THEN
        IF NOT EXISTS (
          SELECT 1
            FROM public.user_scopes us
           WHERE us.user_id    = p_user_id
             AND us.group_id   = v_group_id
             AND us.account_id IS NULL
        ) THEN
          INSERT INTO public.user_scopes (user_id, group_id, account_id, temp_override_id)
          VALUES (p_user_id, v_group_id, NULL, v_override_id);
        END IF;
      END IF;
    END LOOP;
  END IF;

  -- In-app notification to the recipient
  IF COALESCE(p_notify_user, true) THEN
    INSERT INTO public.notifications (
      recipient_role,
      title,
      message,
      reference_type,
      reference_id
    ) VALUES (
      'Encoder',
      '🔑 Temporary Access Granted',
      COALESCE(p_granted_by, 'An admin') || ' granted you temporary access to: '
        || CASE
             WHEN v_has_accounts THEN array_to_string(v_acc_names, ', ')
             ELSE array_to_string(p_additional_groups, ', ')
           END
        || '. Expires: ' || to_char(p_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') || '.',
      'temp_permission',
      p_user_id
    );
  END IF;

  RETURN v_override_id;
END;
$$;

REVOKE ALL ON FUNCTION public.grant_temp_permission_override(uuid, text[], timestamptz, text, boolean, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_temp_permission_override(uuid, text[], timestamptz, text, boolean, text, uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_cleanup_temp_override_user_scopes(
  p_user_id             uuid,
  p_override_id         uuid,
  p_additional_groups   text[],
  p_additional_accounts uuid[],
  p_override_created    timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_scope            RECORD;
  v_other_override   uuid;
  v_group_name       text;
BEGIN
  -- Serialize against concurrent profile scope edits
  PERFORM 1 FROM public.users_profile WHERE id = p_user_id FOR UPDATE;

  -- Operate strictly on rows owned by this override (temp_override_id = p_override_id).
  -- Permanent scopes always have temp_override_id IS NULL and are never deleted here.
  FOR v_scope IN
    SELECT us.id, us.group_id, us.account_id
      FROM public.user_scopes us
     WHERE us.user_id          = p_user_id
       AND us.temp_override_id = p_override_id
     ORDER BY us.id
     FOR UPDATE
  LOOP
    v_other_override := NULL;

    IF v_scope.account_id IS NOT NULL THEN
      SELECT t.id INTO v_other_override
        FROM public.temp_permission_overrides t
       WHERE t.user_id = p_user_id
         AND t.id <> p_override_id
         AND t.is_active = true
         AND (t.expires_at IS NULL OR t.expires_at > NOW())
         AND t.revoked_at IS NULL
         AND v_scope.account_id = ANY(t.additional_accounts)
       ORDER BY t.expires_at DESC NULLS FIRST
       LIMIT 1;
    ELSE
      SELECT g.group_name INTO v_group_name
        FROM public.groups g
       WHERE g.id = v_scope.group_id
       LIMIT 1;

      IF v_group_name IS NOT NULL THEN
        SELECT t.id INTO v_other_override
          FROM public.temp_permission_overrides t
         WHERE t.user_id = p_user_id
           AND t.id <> p_override_id
           AND t.is_active = true
           AND (t.expires_at IS NULL OR t.expires_at > NOW())
           AND t.revoked_at IS NULL
           AND COALESCE(array_length(t.additional_accounts, 1), 0) = 0
           AND v_group_name = ANY(t.additional_groups)
         ORDER BY t.expires_at DESC NULLS FIRST
         LIMIT 1;
      END IF;
    END IF;

    IF v_other_override IS NOT NULL THEN
      UPDATE public.user_scopes
         SET temp_override_id = v_other_override
       WHERE id = v_scope.id;
    ELSE
      DELETE FROM public.user_scopes
       WHERE id = v_scope.id;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION public.revoke_temp_permission_override(
  p_override_id uuid,
  p_revoked_by  text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_target_user_id      uuid;
  v_additional_groups   text[];
  v_additional_accounts uuid[];
  v_override_created    timestamptz;
BEGIN
  -- Auth: only SA or HA may revoke
  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin or Head Admin can revoke permission overrides.'
      USING ERRCODE = '42501';
  END IF;

  -- Fetch and lock override (must exist and be active)
  SELECT user_id, additional_groups, additional_accounts, created_at
    INTO v_target_user_id, v_additional_groups, v_additional_accounts, v_override_created
    FROM public.temp_permission_overrides
   WHERE id = p_override_id
     AND is_active = true
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'NOT_FOUND: Override not found or already revoked.'
      USING ERRCODE = 'P0002';
  END IF;

  -- Mark the override as revoked (guarded against concurrent expiry/revocation)
  UPDATE public.temp_permission_overrides
     SET is_active  = false,
         revoked_at = NOW(),
         revoked_by = COALESCE(p_revoked_by, public.get_my_profile_id()::text)
   WHERE id = p_override_id
     AND is_active = true;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'CONCURRENT_STATE_CHANGE: Override % was already revoked or expired.', p_override_id
      USING ERRCODE = '22023';
  END IF;

  -- Idempotent FK-scoped cleanup (also fires safely if deactivation trigger runs)
  PERFORM public.fn_cleanup_temp_override_user_scopes(
    v_target_user_id,
    p_override_id,
    v_additional_groups,
    v_additional_accounts,
    v_override_created
  );
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_temp_permission_override(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.revoke_temp_permission_override(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.expire_temp_overrides()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id, user_id, additional_groups, additional_accounts, created_at
      FROM public.temp_permission_overrides
     WHERE is_active = true
       AND expires_at < NOW()
     ORDER BY id
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.temp_permission_overrides
       SET is_active = false
     WHERE id = r.id
       AND is_active = true;

    -- Idempotent safety net in case the deactivation trigger is unavailable.
    PERFORM public.fn_cleanup_temp_override_user_scopes(
      r.user_id, r.id, r.additional_groups, r.additional_accounts, r.created_at
    );
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.expire_temp_overrides() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expire_temp_overrides() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.start_acting_session(
    p_acting_role text,
    p_group_ids uuid[] DEFAULT '{}'::uuid[],
    p_account_ids uuid[] DEFAULT '{}'::uuid[],
    p_reason text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
    v_session_id uuid;
    v_is_real_sa boolean := false;
BEGIN
    -- Verify caller is physically a Super Admin on users_profile (or emergency recovery email)
    SELECT EXISTS (
        SELECT 1
        FROM public.users_profile up
        JOIN public.roles r ON r.id = up.role_id
        WHERE up.auth_user_id = auth.uid()
          AND (r.role_level >= 100 OR lower(trim(coalesce(up.email, ''))) = 'ohmpayatt@proton.me')
          AND coalesce(up.is_active, true) = true
    ) INTO v_is_real_sa;

    IF NOT v_is_real_sa THEN
        RAISE EXCEPTION 'Only Super Admin can start acting sessions';
    END IF;

    -- Serialize concurrent role switches for the same Super Admin
    PERFORM pg_advisory_xact_lock(hashtext('acting_session:' || auth.uid()::text));

    -- Deactivate any existing active session for this user
    UPDATE public.acting_sessions
    SET
        is_active = false,
        ended_at = now(),
        ended_by = auth.uid(),
        updated_at = now()
    WHERE user_id = auth.uid()
      AND is_active = true;

    -- Create new acting session
    INSERT INTO public.acting_sessions (
        user_id,
        acting_role,
        acting_group_ids,
        acting_account_ids,
        reason,
        created_by
    )
    VALUES (
        auth.uid(),
        p_acting_role,
        coalesce(p_group_ids, '{}'),
        coalesce(p_account_ids, '{}'),
        p_reason,
        auth.uid()
    )
    RETURNING id INTO v_session_id;

    PERFORM public.log_audit_event(
        'Switch Role',
        'START_ACTING_SESSION',
        v_session_id,
        null,
        jsonb_build_object(
            'acting_role', p_acting_role,
            'group_count', coalesce(array_length(p_group_ids, 1), 0),
            'account_count', coalesce(array_length(p_account_ids, 1), 0),
            'reason', p_reason
        )
    );

    RETURN v_session_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.start_acting_session(text, uuid[], uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_acting_session(text, uuid[], uuid[], text) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2A. High #16 — Atomic FCM Push Dispatch Lease Acquisition
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.acquire_push_dispatch_lease(
  p_notification_id     uuid,
  p_device_token_id     uuid,
  p_provider            text    DEFAULT 'fcm',
  p_stale_after_seconds integer DEFAULT 120,
  p_max_attempts        integer DEFAULT 5
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_claimed_id uuid;
BEGIN
  INSERT INTO public.notification_push_dispatches (
    notification_id,
    device_token_id,
    provider,
    status,
    attempts,
    last_attempt_at,
    updated_at
  ) VALUES (
    p_notification_id,
    p_device_token_id,
    COALESCE(NULLIF(btrim(p_provider), ''), 'fcm'),
    'processing',
    0,
    NOW(),
    NOW()
  )
  ON CONFLICT (notification_id, device_token_id) DO NOTHING
  RETURNING id INTO v_claimed_id;

  IF v_claimed_id IS NOT NULL THEN
    RETURN true;
  END IF;

  UPDATE public.notification_push_dispatches
     SET status          = 'processing',
         last_attempt_at = NOW(),
         updated_at      = NOW()
   WHERE notification_id = p_notification_id
     AND device_token_id = p_device_token_id
     AND attempts < GREATEST(1, COALESCE(p_max_attempts, 5))
     AND (
       status IN ('pending', 'failed')
       OR (
         status = 'processing'
         AND (
           last_attempt_at IS NULL
           OR last_attempt_at < NOW() - make_interval(secs => GREATEST(30, COALESCE(p_stale_after_seconds, 120)))
         )
       )
     )
  RETURNING id INTO v_claimed_id;

  RETURN v_claimed_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.acquire_push_dispatch_lease(uuid, uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.acquire_push_dispatch_lease(uuid, uuid, text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.record_push_dispatch_attempt(
  p_notification_id uuid,
  p_device_token_id uuid,
  p_status text,
  p_error_message text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  UPDATE public.notification_push_dispatches
  SET status = p_status,
      attempts = attempts + 1,
      last_attempt_at = now(),
      delivered_at = CASE WHEN p_status = 'delivered' THEN now() ELSE delivered_at END,
      error_message = p_error_message,
      updated_at = now()
  WHERE notification_id = p_notification_id
    AND device_token_id = p_device_token_id
    AND status <> 'delivered';
END;
$$;

REVOKE ALL ON FUNCTION public.record_push_dispatch_attempt(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_push_dispatch_attempt(uuid, uuid, text, text) TO service_role;
