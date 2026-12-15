-- Fix Coverage Group deployment store_name, plantilla_store_links, member plantilla_slots, and ESA sync
-- Surgical diff from:
--   1. 20262701000128_fix_assign_and_deploy_coverage_slot_sync.sql (public._assign_and_deploy_emploc_core)
--      - Resolve canonical anchor store (store_id, store_name, vcode) from coverage_group_stores instead of copying concatenated hr_emploc.store_name
--      - Insert active plantilla_store_links rows for all member stores of the coverage_group_id before fn_sync_employee_store_allocations
--      - Transition member stores' hr_processing/open/pipeline plantilla_slots to occupied via fn_set_slot_status and close fully-occupied Open vacancies
--   2. 20262701000044_anchor_first_roving_hc_remainder.sql (public.fn_sync_employee_store_allocations)
--      - Add defensive coverage_group_stores fallback in footprints CTE when plantilla_store_links rows are absent
--   3. Idempotent data repair for existing active coverage-group employees missing store_name/links/ESAs (including GARIGUEZ, JAMES ELMER MATTHEW ORTIZ)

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
  v_actor_profile_id   uuid := COALESCE(p_actor_profile_id, public.get_my_profile_id());
  v_actor_name         text := public.get_my_full_name();
  v_clean_id           text := btrim(COALESCE(p_employee_no, ''));
  v_emp                public.hr_emploc;
  v_app                public.applicants;
  v_pl                 public.plantilla;
  v_existing_pl        public.plantilla;
  v_slot_id            uuid := NULL;
  v_slot_auth          jsonb;
  v_cov_slot_status    text;
  v_pool_slot_id       uuid := NULL;
  v_is_pool            boolean := false;
  v_pool_type_id       uuid;
  v_home_account_id    uuid;
  v_home_acct          public.accounts;
  v_suffix             text;
  v_formatted_name     text;
  v_norm_name          text;
  v_reg                public.employee_number_registry;
  v_match              jsonb;
  v_is_rehire          boolean := false;
  v_dup_reg            public.employee_number_registry;
  v_dup_match          jsonb;
  v_cand_dob           date;
  r_cand               RECORD;
  r_link               RECORD;
  v_contact_number     text;
  v_anchor_store_id    uuid;
  v_anchor_store_name  text;
  v_anchor_vcode       text;
  r_cg_store           RECORD;
  v_member_slot_id     uuid;
  v_member_slot_status text;
BEGIN
  IF v_clean_id = '' OR upper(v_clean_id) = '(PENDING)' OR v_clean_id !~ '^[A-Za-z0-9._-]+$' THEN
    RAISE EXCEPTION 'INVALID_EMPLOYEE_ID: Employee number "%" is invalid.', v_clean_id
      USING ERRCODE = '22023';
  END IF;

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

  -- RBAC Check: requires minimum role_level >= 25 (blocks Viewer=10, Back Office=15, Recruitment=20)
  IF NOT (
    public.i_have_full_access()
    OR public.get_my_role_level() IN (90, 25)
    OR (
      public.get_my_role_level() = 30
      AND v_emp.status = 'Pending Emploc'
    )
    OR (
      v_emp.status IN ('Pending', 'Pending Emploc')
      AND public.get_my_role_level() >= 25
      AND (
        public.i_have_full_access()
        OR v_emp.account = ANY(public.get_my_allowed_accounts())
        OR v_emp.account_id = ANY(public.get_my_allowed_account_ids())
      )
    )
  ) THEN
    RAISE EXCEPTION 'UNAUTHORIZED: You do not have permission to assign employee numbers and deploy.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_emp.account = ANY(public.get_my_allowed_accounts()))
     AND NOT (v_emp.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'OUT_OF_SCOPE: Account % is outside your scope.', v_emp.account
      USING ERRCODE = '42501';
  END IF;

  IF v_emp.applicant_id IS NOT NULL THEN
    SELECT * INTO v_app FROM public.applicants WHERE id = v_emp.applicant_id;
  END IF;

  v_contact_number := COALESCE(
    NULLIF(trim(v_emp.contact_number_snapshot), ''),
    NULLIF(trim(v_app.contact_number), '')
  );

  v_suffix := COALESCE(
    public.fn_normalize_name_suffix(v_app.suffix),
    public.fn_normalize_name_suffix(v_emp.suffix)
  );

  IF v_app.id IS NOT NULL AND (v_app.last_name IS NOT NULL OR v_app.first_name IS NOT NULL) THEN
    v_formatted_name := public.fn_format_employee_name_full(
      v_app.last_name,
      v_app.first_name,
      v_app.middle_name
    );
  ELSE
    v_formatted_name := COALESCE(NULLIF(trim(v_emp.employee_name_snapshot), ''), NULLIF(trim(v_emp.applicant_name), ''));
  END IF;

  IF v_suffix IS NOT NULL AND v_formatted_name IS NOT NULL
     AND upper(v_formatted_name) NOT LIKE ('% ' || v_suffix) THEN
    v_formatted_name := v_formatted_name || ' ' || v_suffix;
  END IF;

  v_norm_name := public.fn_normalize_person_name(
    v_app.first_name,
    v_app.middle_name,
    v_app.last_name,
    v_suffix,
    v_formatted_name
  );

  -- 5. PERMANENT EMPLOYEE NUMBER REGISTRY LOCK RULES (a-d) WITH SUFFIX + DOB DISAMBIGUATION
  SELECT * INTO v_reg
  FROM public.employee_number_registry
  WHERE emploc_no = v_clean_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_reg.status IN ('assigned', 'rehire_reused') THEN
      v_match := public.fn_match_person_name(v_reg.normalized_name, v_norm_name);

      -- Rule a: Hard block if registered to a different person (including distinct suffix)
      IF (v_match->>'match')::boolean = false THEN
        RAISE EXCEPTION 'EMPLOYEE_NO_ALREADY_ASSIGNED: Employee number % is permanently registered to %',
          v_clean_id, v_reg.display_name
          USING ERRCODE = '23505',
                DETAIL = jsonb_build_object(
                  'code', 'EMPLOYEE_NO_ALREADY_ASSIGNED',
                  'employee_no', v_clean_id,
                  'registered_to', v_reg.display_name,
                  'registered_norm', v_reg.normalized_name,
                  'incoming_name', v_formatted_name,
                  'reason', v_match->>'reason'
                )::text;
      END IF;

      -- Rule b: Hard block if already active under this employee number
      IF EXISTS (
        SELECT 1 FROM public.plantilla p
        WHERE (p.employee_no = v_clean_id OR p.emploc_no = v_clean_id)
          AND p.status IN ('Active', 'On Leave', 'For Deactivation', 'Pending Deactivation')
          AND COALESCE(p.is_deleted, false) = false
          AND (p.hr_emploc_id IS NULL OR p.hr_emploc_id <> p_hr_emploc_id)
      ) OR EXISTS (
        SELECT 1 FROM public.hr_emploc h
        WHERE (h.employee_no = v_clean_id OR h.emploc_no = v_clean_id)
          AND h.status NOT IN ('Backout', 'Moved to Plantilla')
          AND h.id <> p_hr_emploc_id
          AND h.deleted_at IS NULL
      ) THEN
        RAISE EXCEPTION 'EMPLOYEE_ALREADY_ACTIVE: % already has an active placement or active Plantilla record with number %',
          v_formatted_name, v_clean_id
          USING ERRCODE = '23505',
                DETAIL = jsonb_build_object(
                  'code', 'EMPLOYEE_ALREADY_ACTIVE',
                  'employee_no', v_clean_id,
                  'person', v_formatted_name
                )::text;
      END IF;

      IF (v_match->>'type') = 'WARNING_MISSING_MIDDLE' THEN
        IF NOT p_confirm_reuse OR coalesce(btrim(p_reuse_reason), '') = '' THEN
          RAISE EXCEPTION 'MIDDLE_NAME_CONFIRM_REQUIRED: % matches % on first and last name, but one record is missing a middle name. Confirm with reason.',
            v_formatted_name, v_reg.display_name
            USING ERRCODE = '23505',
                  DETAIL = jsonb_build_object(
                    'code', 'MIDDLE_NAME_CONFIRM_REQUIRED',
                    'employee_no', v_clean_id,
                    'registered_to', v_reg.display_name,
                    'incoming_name', v_formatted_name,
                    'reason', v_match->>'reason'
                  )::text;
        END IF;
      END IF;

      -- Rule c: Rehire confirmation required when reusing prior number
      IF v_reg.source_hr_emploc_id IS DISTINCT FROM p_hr_emploc_id THEN
        IF NOT p_confirm_reuse OR coalesce(btrim(p_reuse_reason), '') = '' THEN
          RAISE EXCEPTION 'REHIRE_CONFIRM_REQUIRED: % was previously assigned number %. Confirm rehire reuse with reason.',
            v_formatted_name, v_clean_id
            USING ERRCODE = '23505',
                  DETAIL = jsonb_build_object(
                    'code', 'REHIRE_CONFIRM_REQUIRED',
                    'employee_no', v_clean_id,
                    'display_name', v_reg.display_name,
                    'first_assigned_at', v_reg.first_assigned_at,
                    'status', v_reg.status
                  )::text;
        END IF;
        v_is_rehire := true;
      END IF;
    END IF;
  END IF;

  -- Rule d: Cross-number namesake check (Suffix-aware + DOB disambiguation)
  IF v_norm_name IS NOT NULL AND v_norm_name <> '' THEN
    FOR r_cand IN (
      SELECT *
      FROM public.employee_number_registry reg
      WHERE reg.emploc_no <> v_clean_id
        AND reg.status IN ('assigned', 'rehire_reused')
        AND (
          split_part(reg.normalized_name, '|', 1) = split_part(v_norm_name, '|', 1)
          OR (split_part(reg.normalized_name, '|', 1) IN ('HAUTEA', 'HUATEA') AND split_part(v_norm_name, '|', 1) IN ('HAUTEA', 'HUATEA'))
          OR EXISTS (
            SELECT 1 FROM public.registry_name_aliases rna
            WHERE rna.normalized_name = reg.normalized_name OR rna.alias_normalized_name = reg.normalized_name
          )
        )
    ) LOOP
      v_dup_match := public.fn_match_person_name(r_cand.normalized_name, v_norm_name);
      IF (v_dup_match->>'match')::boolean = true THEN
        -- Resolve existing owner's DOB from Plantilla or HR Emploc
        SELECT COALESCE(p.date_of_birth, p.birthdate)
          INTO v_cand_dob
          FROM public.plantilla p
         WHERE (p.employee_no = r_cand.emploc_no OR p.emploc_no = r_cand.emploc_no)
           AND COALESCE(p.is_deleted, false) = false
           AND COALESCE(p.date_of_birth, p.birthdate) IS NOT NULL
         ORDER BY p.created_at DESC
         LIMIT 1;

        IF v_cand_dob IS NULL THEN
          SELECT h.birthdate_snapshot
            INTO v_cand_dob
            FROM public.hr_emploc h
           WHERE (h.employee_no = r_cand.emploc_no OR h.emploc_no = r_cand.emploc_no)
             AND h.birthdate_snapshot IS NOT NULL
           ORDER BY h.created_at DESC
           LIMIT 1;
        END IF;

        -- Distinct non-null DOB proves two different people (true namesake) -> skip
        IF v_emp.birthdate_snapshot IS NOT NULL AND v_cand_dob IS NOT NULL AND v_emp.birthdate_snapshot <> v_cand_dob THEN
          CONTINUE;
        END IF;

        -- Same DOB and already active -> hard block
        IF v_emp.birthdate_snapshot IS NOT NULL AND v_cand_dob IS NOT NULL AND v_emp.birthdate_snapshot = v_cand_dob
           AND (v_dup_match->>'type') <> 'WARNING_MISSING_MIDDLE'
           AND (
             EXISTS (
               SELECT 1 FROM public.plantilla p
               WHERE (p.employee_no = r_cand.emploc_no OR p.emploc_no = r_cand.emploc_no)
                 AND p.status IN ('Active', 'On Leave', 'For Deactivation', 'Pending Deactivation')
                 AND COALESCE(p.is_deleted, false) = false
                 AND (p.hr_emploc_id IS NULL OR p.hr_emploc_id <> p_hr_emploc_id)
             ) OR EXISTS (
               SELECT 1 FROM public.hr_emploc h
               WHERE (h.employee_no = r_cand.emploc_no OR h.emploc_no = r_cand.emploc_no)
                 AND h.status NOT IN ('Backout', 'Moved to Plantilla')
                 AND h.id <> p_hr_emploc_id
                 AND h.deleted_at IS NULL
             )
           ) THEN
          RAISE EXCEPTION 'EMPLOYEE_ALREADY_ACTIVE: % already has an active placement or active Plantilla record under Employee number %',
            v_formatted_name, r_cand.emploc_no
            USING ERRCODE = '23505',
                  DETAIL = jsonb_build_object(
                    'code', 'EMPLOYEE_ALREADY_ACTIVE',
                    'employee_no', r_cand.emploc_no,
                    'person', v_formatted_name
                  )::text;
        END IF;

        -- Otherwise require explicit confirmation with reason (Rule d)
        IF NOT p_confirm_reuse OR coalesce(btrim(p_reuse_reason), '') = '' THEN
          IF (v_dup_match->>'type') = 'WARNING_MISSING_MIDDLE' THEN
            RAISE EXCEPTION 'MIDDLE_NAME_CONFIRM_REQUIRED (POSSIBLE_DUPLICATE_PERSON): % matches % (Employee number %) on first and last name with one side missing middle name. Confirm with reason.',
              v_formatted_name, r_cand.display_name, r_cand.emploc_no
              USING ERRCODE = '23505',
                    DETAIL = jsonb_build_object(
                      'code', 'MIDDLE_NAME_CONFIRM_REQUIRED',
                      'secondary_code', 'POSSIBLE_DUPLICATE_PERSON',
                      'new_employee_no', v_clean_id,
                      'existing_employee_no', r_cand.emploc_no,
                      'display_name', r_cand.display_name
                    )::text;
          ELSE
            RAISE EXCEPTION 'POSSIBLE_DUPLICATE_PERSON: % is already registered with Employee number %. Confirm distinct person or duplicate assignment with reason.',
              v_formatted_name, r_cand.emploc_no
              USING ERRCODE = '23505',
                    DETAIL = jsonb_build_object(
                      'code', 'POSSIBLE_DUPLICATE_PERSON',
                      'new_employee_no', v_clean_id,
                      'existing_employee_no', r_cand.emploc_no,
                      'display_name', r_cand.display_name,
                      'match_type', v_dup_match->>'type'
                    )::text;
          END IF;
        END IF;
      END IF;
    END LOOP;
  END IF;

  v_is_pool := (COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Pool');
  IF NOT v_is_pool AND v_slot_id IS NOT NULL THEN
    v_slot_auth := public.fn_set_slot_status(
      p_slot_id      => v_slot_id,
      p_new_status   => 'hr_processing',
      p_reason_code  => NULL,
      p_performed_by => v_actor_profile_id,
      p_remarks      => '_assign_and_deploy_emploc_core: reserved for hr_emploc ' || p_hr_emploc_id::text
    );
    IF (v_slot_auth->>'status') NOT IN ('ok', 'no_op') THEN
      RAISE EXCEPTION 'SLOT_UNAVAILABLE: Slot % reservation blocked: %',
        v_slot_id, COALESCE(v_slot_auth->>'blocked_reason', 'unknown')
        USING ERRCODE = '22023';
    END IF;
  END IF;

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

  IF NOT v_is_pool AND v_slot_id IS NOT NULL THEN
    v_slot_auth := public.fn_set_slot_status(
      p_slot_id      => v_slot_id,
      p_new_status   => 'hr_processing',
      p_reason_code  => NULL,
      p_performed_by => v_actor_profile_id,
      p_remarks      => '_assign_and_deploy_emploc_core: reserved for hr_emploc ' || p_hr_emploc_id::text
    );
    IF (v_slot_auth->>'status') NOT IN ('ok', 'no_op') THEN
      RAISE EXCEPTION 'SLOT_UNAVAILABLE: Slot % reservation blocked: %',
        v_slot_id, COALESCE(v_slot_auth->>'blocked_reason', 'unknown')
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF v_is_pool THEN
    SELECT * INTO v_home_acct FROM accounts WHERE id = COALESCE(v_home_account_id, v_emp.account_id);

    INSERT INTO plantilla (
      account,              account_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,             last_name,        suffix,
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
      v_app.first_name,         v_app.middle_name,       v_app.last_name,   v_suffix,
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
      NULL,
      'Active',                 CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

  ELSIF v_emp.coverage_slot_id IS NOT NULL OR COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Coverage' THEN
    -- Resolve canonical anchor store instead of copying concatenated display string (e.g. "Store 1, Store 2, Store 3")
    v_anchor_store_id   := v_emp.store_id;
    v_anchor_store_name := v_emp.store_name;
    v_anchor_vcode      := v_emp.vcode;

    IF v_emp.coverage_group_id IS NOT NULL THEN
      SELECT s.id, s.store_name, s.vcode
        INTO v_anchor_store_id, v_anchor_store_name, v_anchor_vcode
        FROM public.coverage_group_stores cgs
        JOIN public.stores s ON s.id = cgs.store_id
       WHERE cgs.coverage_group_id = v_emp.coverage_group_id
         AND cgs.archived_at IS NULL
       ORDER BY COALESCE(cgs.is_anchor, false) DESC, s.store_name ASC
       LIMIT 1;

      v_anchor_store_id   := COALESCE(v_anchor_store_id, v_emp.store_id);
      v_anchor_store_name := COALESCE(v_anchor_store_name, v_emp.store_name);
      v_anchor_vcode      := COALESCE(v_anchor_vcode, v_emp.vcode);
    END IF;

    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      store_id,             store_name,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,            suffix,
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
      v_anchor_store_id, v_anchor_store_name,
      v_emp.position, v_emp.position_id_snapshot,
      v_clean_id, v_clean_id,
      v_formatted_name, v_formatted_name,
      v_app.first_name, v_app.middle_name, v_app.last_name, v_suffix,
      v_emp.civil_status_snapshot, v_emp.birthdate_snapshot,
      v_contact_number,
      v_emp.sss_snapshot, v_emp.philhealth_snapshot, v_emp.pagibig_snapshot,
      v_emp.hired_date, v_emp.vacancy_id, v_emp.vacancy_code_snapshot,
      v_anchor_vcode,
      v_emp.hrco_name, v_emp.hrco_user_id_snapshot,
      v_emp.om_user_id_snapshot, v_emp.atl_user_id_snapshot,
      v_emp.area_name_snapshot, v_emp.area_name_snapshot,
      v_emp.id,
      v_emp.coverage_slot_id, v_emp.coverage_group_id,
      'Roving',
      'Active', CURRENT_DATE,
      v_actor_profile_id, v_actor_profile_id, v_actor_profile_id,
      NOW(), NOW()
    )
    RETURNING * INTO v_pl;

    IF v_emp.coverage_slot_id IS NOT NULL THEN
      SELECT cs.slot_status
        INTO v_cov_slot_status
        FROM public.coverage_slots cs
       WHERE cs.id = v_emp.coverage_slot_id
      FOR UPDATE;

      IF v_cov_slot_status = 'open' THEN
        v_slot_auth := public.fn_set_coverage_slot_status(
          p_slot_id      => v_emp.coverage_slot_id,
          p_new_status   => 'pipeline',
          p_performed_by => v_actor_profile_id,
          p_remarks      => p_source_fn || ': open->pipeline before active deploy'
        );
        IF COALESCE(v_slot_auth->>'status', '') = 'blocked' THEN
          RAISE EXCEPTION 'COVERAGE_SLOT_BLOCKED: %',
            COALESCE(v_slot_auth->>'blocked_reason', v_slot_auth->>'reason', 'Coverage slot open->pipeline blocked')
            USING ERRCODE = '22023';
        END IF;
        v_cov_slot_status := 'pipeline';
      END IF;

      IF v_cov_slot_status = 'pipeline' THEN
        v_slot_auth := public.fn_set_coverage_slot_status(
          p_slot_id      => v_emp.coverage_slot_id,
          p_new_status   => 'hr_processing',
          p_performed_by => v_actor_profile_id,
          p_remarks      => p_source_fn || ': pipeline->hr_processing before active deploy'
        );
        IF COALESCE(v_slot_auth->>'status', '') = 'blocked' THEN
          RAISE EXCEPTION 'COVERAGE_SLOT_BLOCKED: %',
            COALESCE(v_slot_auth->>'blocked_reason', v_slot_auth->>'reason', 'Coverage slot pipeline->hr_processing blocked')
            USING ERRCODE = '22023';
        END IF;
      END IF;

      v_slot_auth := public.fn_sync_coverage_slot_to_active(
        p_coverage_slot_id => v_emp.coverage_slot_id,
        p_plantilla_id     => v_pl.id,
        p_performed_by     => v_actor_profile_id,
        p_source_fn        => p_source_fn
      );

      IF COALESCE(v_slot_auth->>'status', '') = 'blocked' THEN
        RAISE EXCEPTION 'COVERAGE_SLOT_BLOCKED: %',
          COALESCE(v_slot_auth->>'blocked_reason', v_slot_auth->>'reason', 'Coverage slot active transition blocked')
          USING ERRCODE = '22023';
      END IF;
    END IF;

    -- Seed plantilla_store_links and occupy member stores' plantilla_slots for the Coverage Group
    IF v_emp.coverage_group_id IS NOT NULL THEN
      INSERT INTO public.plantilla_store_links (
        plantilla_id, coverage_group_id,
        vcode, store_name, account,
        status, linked_at, linked_by, created_by, updated_by
      )
      SELECT
        v_pl.id, v_emp.coverage_group_id,
        s.vcode, s.store_name, v_emp.account,
        'Active', NOW(), v_actor_profile_id, v_actor_profile_id, v_actor_profile_id
      FROM public.coverage_group_stores cgs
      JOIN public.stores s ON s.id = cgs.store_id
      WHERE cgs.coverage_group_id = v_emp.coverage_group_id
        AND cgs.archived_at IS NULL
        AND s.vcode IS NOT NULL
      ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL) DO NOTHING;

      FOR r_cg_store IN (
        SELECT s.id AS store_id, s.vcode
        FROM public.coverage_group_stores cgs
        JOIN public.stores s ON s.id = cgs.store_id
        WHERE cgs.coverage_group_id = v_emp.coverage_group_id
          AND cgs.archived_at IS NULL
        ORDER BY COALESCE(cgs.is_anchor, false) DESC, s.store_name ASC
      ) LOOP
        v_member_slot_id := NULL;
        v_member_slot_status := NULL;

        SELECT ps.id, ps.slot_status
          INTO v_member_slot_id, v_member_slot_status
          FROM public.plantilla_slots ps
         WHERE ps.store_id = r_cg_store.store_id
           AND ps.closed_at IS NULL
           AND ps.archived_at IS NULL
           AND ps.slot_status IN ('hr_processing', 'open', 'pipeline')
         ORDER BY CASE ps.slot_status WHEN 'hr_processing' THEN 1 WHEN 'pipeline' THEN 2 ELSE 3 END,
                  ps.slot_ordinal ASC
         LIMIT 1
         FOR UPDATE SKIP LOCKED;

        IF v_member_slot_id IS NOT NULL THEN
          IF v_member_slot_status IN ('open', 'pipeline') THEN
            PERFORM public.fn_set_slot_status(
              p_slot_id      => v_member_slot_id,
              p_new_status   => 'hr_processing',
              p_reason_code  => NULL,
              p_performed_by => v_actor_profile_id,
              p_remarks      => p_source_fn || ': coverage member slot reserved for ' || v_clean_id
            );
          END IF;

          PERFORM public.fn_set_slot_status(
            p_slot_id               => v_member_slot_id,
            p_new_status            => 'occupied',
            p_reason_code           => NULL,
            p_performed_by          => v_actor_profile_id,
            p_remarks               => 'Occupied by coverage employee ' || v_clean_id,
            p_occupant_plantilla_id => v_pl.id
          );
        END IF;

        IF r_cg_store.vcode IS NOT NULL THEN
          UPDATE public.vacancies
             SET status     = 'Filled',
                 updated_at = NOW(),
                 updated_by = v_actor_profile_id
           WHERE vcode = r_cg_store.vcode
             AND status IN ('Open', 'For Sourcing')
             AND COALESCE(is_archived, false) = false
             AND deleted_at IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM public.plantilla_slots ps2
               WHERE ps2.store_id = r_cg_store.store_id
                 AND ps2.closed_at IS NULL
                 AND ps2.archived_at IS NULL
                 AND ps2.slot_status IN ('open', 'pipeline', 'hr_processing')
             );
        END IF;
      END LOOP;
    END IF;

    PERFORM public.fn_sync_employee_store_allocations(v_clean_id);

  ELSIF COALESCE(v_emp.assignment_type::text, 'Stationary') = 'Roving' THEN
    INSERT INTO plantilla (
      account,              account_id,           chain_id,             province_id,
      position,             position_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,          last_name,            suffix,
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
      v_app.first_name, v_app.middle_name, v_app.last_name, v_suffix,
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
    INSERT INTO plantilla (
      account,              account_id,            chain_id,             store_id,
      store_name,           position,              position_id,
      province_id,
      employee_no,          emploc_no,
      employee_name,        employee_name_snapshot,
      first_name,           middle_name,           last_name,            suffix,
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
      v_app.first_name, v_app.middle_name, v_app.last_name, v_suffix,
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

  -- Stamp permanent employee_number_registry
  INSERT INTO public.employee_number_registry (
    emploc_no, normalized_name, display_name, status,
    first_assigned_at, first_assigned_by, last_assigned_at, last_assigned_by,
    source_hr_emploc_id, source_plantilla_id,
    history
  ) VALUES (
    v_clean_id, COALESCE(v_norm_name, ''), COALESCE(v_formatted_name, v_clean_id),
    CASE WHEN v_is_rehire THEN 'rehire_reused' ELSE 'assigned' END,
    NOW(), v_actor_profile_id, NOW(), v_actor_profile_id,
    p_hr_emploc_id, v_pl.id,
    jsonb_build_array(
      jsonb_build_object(
        'action', CASE WHEN v_is_rehire THEN 'rehire_reuse' ELSE 'initial_assignment' END,
        'actor', v_actor_profile_id,
        'timestamp', now(),
        'source', p_source_fn,
        'reuse_reason', p_reuse_reason
      )
    )
  )
  ON CONFLICT (emploc_no) DO UPDATE SET
    normalized_name     = EXCLUDED.normalized_name,
    display_name        = EXCLUDED.display_name,
    status              = EXCLUDED.status,
    last_assigned_at    = NOW(),
    last_assigned_by    = v_actor_profile_id,
    source_hr_emploc_id = p_hr_emploc_id,
    source_plantilla_id = v_pl.id,
    history             = public.employee_number_registry.history || EXCLUDED.history;

  UPDATE public.hr_emploc
  SET
    status                = 'Moved to Plantilla',
    hr_status             = 'Transferred',
    emploc_no             = v_clean_id,
    suffix                = COALESCE(v_suffix, suffix),
    moved_to_plantilla_at = NOW(),
    moved_to_plantilla_by = v_actor_profile_id,
    updated_at            = NOW()
  WHERE id = p_hr_emploc_id;

  RETURN v_pl;
END;
$function$;

REVOKE ALL ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._assign_and_deploy_emploc_core(uuid, text, boolean, text, uuid, text) TO authenticated;


CREATE OR REPLACE FUNCTION public.fn_sync_employee_store_allocations(p_employee_no text)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_has_live   boolean;
  v_cnt        integer;
  v_total      numeric;
BEGIN
  IF p_employee_no IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.plantilla m
       WHERE m.employee_no = p_employee_no
         AND m.is_deleted = false
         AND COALESCE(m.is_archived, false) = false
         AND m.status IN ('Active','On Leave','For Deactivation','Pending Deactivation')
         AND m.source_employee_import_batch_id IS NULL
         AND m.source_baseline_import_batch_id IS NULL
    )
    OR EXISTS (
      SELECT 1 FROM public.employee_store_allocations a
       WHERE a.employee_no = p_employee_no
         AND a.is_active
         AND a.source_import_batch_id IS NULL
    )
  INTO v_has_live;

  IF NOT v_has_live THEN
    RETURN NULL;
  END IF;

  WITH masters AS (
    SELECT m.id AS plantilla_id, m.deployment_type, m.roving_assignment_id,
           m.store_id, m.vcode, m.store_name, m.account_id, m.hr_emploc_id,
           m.coverage_group_id
    FROM public.plantilla m
    WHERE m.employee_no = p_employee_no
      AND m.is_deleted = false
      AND COALESCE(m.is_archived, false) = false
      AND m.status IN ('Active','On Leave','For Deactivation','Pending Deactivation')
      AND m.source_employee_import_batch_id IS NULL
      AND m.source_baseline_import_batch_id IS NULL
  ),
  footprints AS (
    SELECT m.plantilla_id, psl.vcode, psl.store_name,
           NULL::uuid AS store_id_hint, NULL::uuid AS account_id_hint
    FROM masters m
    JOIN public.plantilla_store_links psl
      ON psl.plantilla_id = m.plantilla_id
     AND psl.status = 'Active'
     AND psl.deleted_at IS NULL
    WHERE m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL
    UNION ALL
    SELECT m.plantilla_id, hsl.vcode, hsl.store_name,
           NULL::uuid AS store_id_hint, NULL::uuid AS account_id_hint
    FROM masters m
    JOIN public.hr_emploc_store_links hsl
      ON hsl.deleted_at IS NULL
     AND hsl.status = 'Confirmed'
     AND (
       hsl.hr_emploc_id = m.hr_emploc_id
       OR hsl.roving_assignment_id = m.roving_assignment_id
     )
    WHERE m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL
    UNION ALL
    SELECT m.plantilla_id, psl.vcode, psl.store_name,
           s.id AS store_id_hint, m.account_id AS account_id_hint
    FROM masters m
    JOIN public.plantilla_store_links psl
      ON psl.plantilla_id = m.plantilla_id
     AND psl.coverage_group_id = m.coverage_group_id
     AND psl.status = 'Active'
     AND psl.deleted_at IS NULL
    LEFT JOIN public.stores s ON upper(s.vcode) = upper(psl.vcode) AND s.is_active = true
    WHERE m.deployment_type = 'Roving'
      AND m.coverage_group_id IS NOT NULL
      AND m.roving_assignment_id IS NULL
    UNION ALL
    -- Fallback: Coverage Group member stores when plantilla_store_links rows are absent
    SELECT m.plantilla_id, s.vcode, s.store_name,
           s.id AS store_id_hint, m.account_id AS account_id_hint
    FROM masters m
    JOIN public.coverage_group_stores cgs
      ON cgs.coverage_group_id = m.coverage_group_id
     AND cgs.archived_at IS NULL
    JOIN public.stores s
      ON s.id = cgs.store_id
     AND s.is_active = true
     AND s.vcode IS NOT NULL
    WHERE m.deployment_type = 'Roving'
      AND m.coverage_group_id IS NOT NULL
      AND m.roving_assignment_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.plantilla_store_links psl2
        WHERE psl2.plantilla_id = m.plantilla_id
          AND psl2.coverage_group_id = m.coverage_group_id
          AND psl2.status = 'Active'
          AND psl2.deleted_at IS NULL
      )
    UNION ALL
    SELECT m.plantilla_id, m.vcode, m.store_name,
           m.store_id AS store_id_hint, m.account_id AS account_id_hint
    FROM masters m
    WHERE NOT (m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL)
      AND NOT (m.deployment_type = 'Roving' AND m.coverage_group_id IS NOT NULL AND m.roving_assignment_id IS NULL)
      AND m.vcode IS NOT NULL
  ),
  resolved AS (
    SELECT DISTINCT ON (f.plantilla_id, upper(f.vcode))
           f.plantilla_id, f.vcode
    FROM footprints f
    WHERE f.vcode IS NOT NULL
  )
  UPDATE public.employee_store_allocations esa
     SET is_active = false,
         effective_end = CURRENT_DATE
   WHERE esa.employee_no = p_employee_no
     AND esa.is_active
     AND esa.source_import_batch_id IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM resolved r
       WHERE r.plantilla_id = esa.plantilla_id
         AND upper(r.vcode) = upper(esa.vcode)
     );

  WITH masters AS (
    SELECT m.id AS plantilla_id, m.deployment_type, m.roving_assignment_id,
           m.store_id, m.vcode, m.store_name, m.account_id, m.hr_emploc_id,
           m.coverage_group_id
    FROM public.plantilla m
    WHERE m.employee_no = p_employee_no
      AND m.is_deleted = false
      AND COALESCE(m.is_archived, false) = false
      AND m.status IN ('Active','On Leave','For Deactivation','Pending Deactivation')
      AND m.source_employee_import_batch_id IS NULL
      AND m.source_baseline_import_batch_id IS NULL
  ),
  footprints AS (
    SELECT m.plantilla_id, psl.vcode, psl.store_name,
           NULL::uuid AS store_id_hint, NULL::uuid AS account_id_hint,
           NULL::uuid AS coverage_group_id_hint
    FROM masters m
    JOIN public.plantilla_store_links psl
      ON psl.plantilla_id = m.plantilla_id
     AND psl.status = 'Active'
     AND psl.deleted_at IS NULL
    WHERE m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL
    UNION ALL
    SELECT m.plantilla_id, hsl.vcode, hsl.store_name,
           NULL::uuid AS store_id_hint, NULL::uuid AS account_id_hint,
           NULL::uuid AS coverage_group_id_hint
    FROM masters m
    JOIN public.hr_emploc_store_links hsl
      ON hsl.deleted_at IS NULL
     AND hsl.status = 'Confirmed'
     AND (
       hsl.hr_emploc_id = m.hr_emploc_id
       OR hsl.roving_assignment_id = m.roving_assignment_id
     )
    WHERE m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL
    UNION ALL
    SELECT m.plantilla_id, psl.vcode, psl.store_name,
           s.id AS store_id_hint, m.account_id AS account_id_hint,
           m.coverage_group_id AS coverage_group_id_hint
    FROM masters m
    JOIN public.plantilla_store_links psl
      ON psl.plantilla_id = m.plantilla_id
     AND psl.coverage_group_id = m.coverage_group_id
     AND psl.status = 'Active'
     AND psl.deleted_at IS NULL
    LEFT JOIN public.stores s ON upper(s.vcode) = upper(psl.vcode) AND s.is_active = true
    WHERE m.deployment_type = 'Roving'
      AND m.coverage_group_id IS NOT NULL
      AND m.roving_assignment_id IS NULL
    UNION ALL
    -- Fallback: Coverage Group member stores when plantilla_store_links rows are absent
    SELECT m.plantilla_id, s.vcode, s.store_name,
           s.id AS store_id_hint, m.account_id AS account_id_hint,
           m.coverage_group_id AS coverage_group_id_hint
    FROM masters m
    JOIN public.coverage_group_stores cgs
      ON cgs.coverage_group_id = m.coverage_group_id
     AND cgs.archived_at IS NULL
    JOIN public.stores s
      ON s.id = cgs.store_id
     AND s.is_active = true
     AND s.vcode IS NOT NULL
    WHERE m.deployment_type = 'Roving'
      AND m.coverage_group_id IS NOT NULL
      AND m.roving_assignment_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.plantilla_store_links psl2
        WHERE psl2.plantilla_id = m.plantilla_id
          AND psl2.coverage_group_id = m.coverage_group_id
          AND psl2.status = 'Active'
          AND psl2.deleted_at IS NULL
      )
    UNION ALL
    SELECT m.plantilla_id, m.vcode, m.store_name,
           m.store_id AS store_id_hint, m.account_id AS account_id_hint,
           NULL::uuid AS coverage_group_id_hint
    FROM masters m
    WHERE NOT (m.deployment_type = 'Roving' AND m.roving_assignment_id IS NOT NULL)
      AND NOT (m.deployment_type = 'Roving' AND m.coverage_group_id IS NOT NULL AND m.roving_assignment_id IS NULL)
      AND m.vcode IS NOT NULL
  ),
  resolved AS (
    SELECT DISTINCT ON (f.plantilla_id, upper(f.vcode))
           f.plantilla_id,
           f.vcode,
           COALESCE(f.store_id_hint, st.id, va.store_id)        AS store_id,
           COALESCE(st.store_name, f.store_name)                AS store_name,
           COALESCE(f.account_id_hint, st.account_id, va.account_id) AS account_id,
           COALESCE(st.group_id, acc.group_id)                  AS group_id,
           f.coverage_group_id_hint                              AS roving_group_id
    FROM footprints f
    LEFT JOIN LATERAL (
      SELECT s.id, s.store_name, s.account_id, s.group_id
      FROM public.stores s
      WHERE upper(s.vcode) = upper(f.vcode) AND s.is_active = true
      ORDER BY s.created_at
      LIMIT 1
    ) st ON true
    LEFT JOIN LATERAL (
      SELECT v.store_id, v.account_id
      FROM public.vacancies v
      WHERE v.vcode = f.vcode
      ORDER BY v.created_at
      LIMIT 1
    ) va ON true
    LEFT JOIN public.accounts acc
      ON acc.id = COALESCE(f.account_id_hint, st.account_id, va.account_id)
    WHERE f.vcode IS NOT NULL
  )
  INSERT INTO public.employee_store_allocations (
    plantilla_id, employee_no, roving_group_id,
    store_id, vcode, store_name,
    account_id, group_id,
    filled_hc, active_store_count,
    effective_start, is_active,
    source_import_batch_id, created_by
  )
  SELECT
    r.plantilla_id, p_employee_no, r.roving_group_id,
    r.store_id, r.vcode, r.store_name,
    r.account_id, r.group_id,
    1, 1,
    CURRENT_DATE, true,
    NULL, NULL
  FROM resolved r
  WHERE NOT EXISTS (
    SELECT 1 FROM public.employee_store_allocations e
    WHERE e.employee_no = p_employee_no
      AND e.is_active
      AND e.plantilla_id = r.plantilla_id
      AND upper(e.vcode) = upper(r.vcode)
  );

  WITH ranked AS (
    SELECT e.id,
           row_number() OVER (
             PARTITION BY e.employee_no, e.plantilla_id, upper(COALESCE(e.vcode, ''))
             ORDER BY e.effective_start, e.created_at, e.id
           ) AS rn
    FROM public.employee_store_allocations e
    WHERE e.employee_no = p_employee_no
      AND e.is_active
      AND e.source_import_batch_id IS NULL
  )
  UPDATE public.employee_store_allocations e
     SET is_active = false,
         effective_end = CURRENT_DATE
    FROM ranked r
   WHERE e.id = r.id
     AND r.rn > 1;

  SELECT count(*) INTO v_cnt
  FROM public.employee_store_allocations
  WHERE employee_no = p_employee_no
    AND is_active
    AND source_import_batch_id IS NULL;

  IF v_cnt = 0 THEN
    RETURN 0;
  END IF;

  WITH ranked AS (
    SELECT
      esa.id,
      ROW_NUMBER() OVER (
        ORDER BY
          COALESCE(cgs.is_anchor, false) DESC,
          (esa.store_id IS NOT NULL AND esa.store_id = p.store_id) DESC,
          esa.effective_start ASC NULLS LAST,
          esa.created_at ASC,
          esa.id ASC
      )::integer AS rn
    FROM public.employee_store_allocations esa
    LEFT JOIN public.plantilla p ON p.id = esa.plantilla_id
    LEFT JOIN public.coverage_group_stores cgs
      ON cgs.coverage_group_id = COALESCE(esa.roving_group_id, p.coverage_group_id)
     AND cgs.store_id = esa.store_id
     AND cgs.archived_at IS NULL
    WHERE esa.employee_no = p_employee_no
      AND esa.is_active
      AND esa.source_import_batch_id IS NULL
  )
  UPDATE public.employee_store_allocations esa
     SET active_store_count = v_cnt,
         filled_hc = public.fn_compute_anchor_hc_share(r.rn, v_cnt)
    FROM ranked r
   WHERE esa.id = r.id;

  SELECT COALESCE(sum(filled_hc), 0) INTO v_total
  FROM public.employee_store_allocations
  WHERE employee_no = p_employee_no
    AND is_active
    AND source_import_batch_id IS NULL;

  RETURN v_total;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_sync_employee_store_allocations(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_sync_employee_store_allocations(text) TO authenticated;


-- Idempotent data repair for active/on-leave coverage-group employees missing canonical store_name, store links, member slots, or ESAs
DO $$
DECLARE
  r_pl              RECORD;
  r_cg_store        RECORD;
  v_anchor_id       uuid;
  v_anchor_name     text;
  v_anchor_vcode    text;
  v_member_slot_id  uuid;
BEGIN
  FOR r_pl IN (
    SELECT p.id, p.employee_no, p.account, p.store_name, p.coverage_group_id
    FROM public.plantilla p
    WHERE p.coverage_group_id IS NOT NULL
      AND p.status IN ('Active', 'On Leave', 'On-Leave')
      AND COALESCE(p.is_deleted, false) = false
      AND COALESCE(p.is_archived, false) = false
      AND p.source_baseline_import_batch_id IS NULL
      AND p.source_employee_import_batch_id IS NULL
      AND (
        p.store_name IS NULL
        OR p.store_name LIKE '%,%'
        OR NOT EXISTS (
          SELECT 1 FROM public.employee_store_allocations esa
          WHERE esa.plantilla_id = p.id
            AND esa.is_active = true
            AND esa.effective_end IS NULL
        )
      )
  ) LOOP
    -- 1. Fix concatenated or null store_name on plantilla to anchor store
    IF r_pl.store_name IS NULL OR r_pl.store_name LIKE '%,%' THEN
      SELECT s.id, s.store_name, s.vcode
        INTO v_anchor_id, v_anchor_name, v_anchor_vcode
        FROM public.coverage_group_stores cgs
        JOIN public.stores s ON s.id = cgs.store_id
       WHERE cgs.coverage_group_id = r_pl.coverage_group_id
         AND cgs.archived_at IS NULL
       ORDER BY COALESCE(cgs.is_anchor, false) DESC, s.store_name ASC
       LIMIT 1;

      IF v_anchor_name IS NOT NULL THEN
        UPDATE public.plantilla
           SET store_id   = COALESCE(v_anchor_id, store_id),
               store_name = v_anchor_name,
               vcode      = COALESCE(v_anchor_vcode, vcode),
               updated_at = NOW()
         WHERE id = r_pl.id;
      END IF;
    END IF;

    -- 2. Seed missing plantilla_store_links from coverage_group_stores
    INSERT INTO public.plantilla_store_links (
      plantilla_id, coverage_group_id,
      vcode, store_name, account,
      status, linked_at
    )
    SELECT
      r_pl.id, r_pl.coverage_group_id,
      s.vcode, s.store_name, r_pl.account,
      'Active', NOW()
    FROM public.coverage_group_stores cgs
    JOIN public.stores s ON s.id = cgs.store_id
    WHERE cgs.coverage_group_id = r_pl.coverage_group_id
      AND cgs.archived_at IS NULL
      AND s.vcode IS NOT NULL
    ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL) DO NOTHING;

    -- 3. Occupy member stores' stuck hr_processing slots (unoccupied) and close filled Open vacancies
    FOR r_cg_store IN (
      SELECT s.id AS store_id, s.vcode
      FROM public.coverage_group_stores cgs
      JOIN public.stores s ON s.id = cgs.store_id
      WHERE cgs.coverage_group_id = r_pl.coverage_group_id
        AND cgs.archived_at IS NULL
      ORDER BY COALESCE(cgs.is_anchor, false) DESC, s.store_name ASC
    ) LOOP
      v_member_slot_id := NULL;

      SELECT ps.id
        INTO v_member_slot_id
        FROM public.plantilla_slots ps
       WHERE ps.store_id = r_cg_store.store_id
         AND ps.closed_at IS NULL
         AND ps.archived_at IS NULL
         AND ps.slot_status = 'hr_processing'
         AND ps.current_occupant_plantilla_id IS NULL
       ORDER BY ps.slot_ordinal ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED;

      IF v_member_slot_id IS NOT NULL THEN
        PERFORM public.fn_set_slot_status(
          p_slot_id               => v_member_slot_id,
          p_new_status            => 'occupied',
          p_reason_code           => NULL,
          p_performed_by          => NULL,
          p_remarks               => 'Backfill: occupied by coverage employee ' || COALESCE(r_pl.employee_no, r_pl.id::text),
          p_occupant_plantilla_id => r_pl.id
        );
      END IF;

      IF r_cg_store.vcode IS NOT NULL THEN
        UPDATE public.vacancies
           SET status     = 'Filled',
               updated_at = NOW()
         WHERE vcode = r_cg_store.vcode
           AND status IN ('Open', 'For Sourcing')
           AND COALESCE(is_archived, false) = false
           AND deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM public.plantilla_slots ps2
             WHERE ps2.store_id = r_cg_store.store_id
               AND ps2.closed_at IS NULL
               AND ps2.archived_at IS NULL
               AND ps2.slot_status IN ('open', 'pipeline', 'hr_processing')
           );
      END IF;
    END LOOP;

    -- 4. Sync employee_store_allocations (Anchor-First 0.34 / 0.33 / 0.33)
    IF r_pl.employee_no IS NOT NULL THEN
      PERFORM public.fn_sync_employee_store_allocations(r_pl.employee_no);
    END IF;
  END LOOP;
END $$;
