-- ============================================================================
-- Migration: 20262701000087_harden_onboarding_and_registry_suffix_dob_parity.sql
-- Slice 2 — Cross-Module Suffix & DOB Identity Safety Parity (ADR-002 / ADR-HREmploc):
--   1. public.fn_normalize_person_name & public.fn_match_person_name (base: 20262606000083):
--      - Preserve normalized suffix (JR, SR, II, III, IV, V) as optional 4th segment
--        (`LAST|FIRST|MIDDLE|SUFFIX`) instead of silently stripping it.
--      - `fn_match_person_name` returns `DIFFERENT_SUFFIX` (match=false) whenever
--        suffixes differ (e.g. Father vs Jr.), keeping existing 3-segment rows
--        without suffix 100% backward compatible.
--   2. public._assign_and_deploy_emploc_core (base: 20262701000085):
--      - Restores `employee_number_registry` Rules a–d (under FOR UPDATE) + registry
--        upsert, upgraded with Suffix + Date of Birth disambiguation:
--        distinct non-null DOBs separate true namesakes without false blocks.
--      - Persists `suffix` to `plantilla` across all 4 deployment branches and
--        formats `employee_name` cleanly with suffix when present.
--      - Preserves `hr_status = 'Transferred'` atomically with `status = 'Moved to Plantilla'`
--        (20262701000085 contract).
--   3. public.confirm_applicant_onboard (base: 20262701000055) &
--      public.confirm_coverage_group_onboarding (base: 20262606000201):
--      - Hardens Option A Plantilla fast-track so it never merges a brand-new
--        namesake applicant onto an existing employee by name alone; requires
--        explicit linkage (`linked_plantilla_id`, `linked_employee_no`,
--        `applicant_source = 'plantilla'`, or matching cleaned contact number +
--        matching name + suffix).
--      - Propagates `v_app.suffix` into `hr_emploc` and sibling `applicants`.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. public.fn_normalize_person_name (base: 20262606000083)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_normalize_person_name(
  p_first text DEFAULT NULL::text,
  p_middle text DEFAULT NULL::text,
  p_last text DEFAULT NULL::text,
  p_suffix text DEFAULT NULL::text,
  p_raw_full text DEFAULT NULL::text
)
 RETURNS text
 LANGUAGE plpgsql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_first      text;
  v_middle     text;
  v_last       text;
  v_suffix     text;
  v_raw        text;
  v_parts      text[];
  v_raw_words  text[];
  v_tokens     text[] := '{}'::text[];
  v_w          text;
  v_clean_w    text;
  v_n          int;
  v_last_idx   int;
  v_mid_idx    int;
  v_raw_tail   text;
  v_base_key   text;
BEGIN
  v_suffix := public.fn_normalize_name_suffix(p_suffix);

  -- Extract trailing suffix from raw full name when explicit p_suffix is not passed
  IF v_suffix IS NULL AND NULLIF(btrim(coalesce(p_raw_full, '')), '') IS NOT NULL THEN
    v_raw_tail := regexp_replace(upper(btrim(p_raw_full)), '.*[\s,]+([A-Z]+)\.?$', '\1');
    IF v_raw_tail IN ('JR', 'SR', 'II', 'III', 'IV', 'V', 'JUNIOR', 'SENIOR') THEN
      v_suffix := public.fn_normalize_name_suffix(v_raw_tail);
    END IF;
  END IF;

  -- 1. If structured first and last are provided, use them directly
  IF NULLIF(btrim(coalesce(p_first, '')), '') IS NOT NULL
     AND NULLIF(btrim(coalesce(p_last, '')), '') IS NOT NULL THEN
    v_first  := public.fn_clean_name_token(p_first);
    v_middle := public.fn_clean_name_token(p_middle);
    v_last   := public.fn_clean_name_token(p_last);
    v_base_key := coalesce(v_last, '') || '|' || coalesce(v_first, '') || '|' || coalesce(v_middle, '');
    RETURN CASE WHEN v_suffix IS NOT NULL THEN v_base_key || '|' || v_suffix ELSE v_base_key END;
  END IF;

  v_raw := btrim(coalesce(p_raw_full, ''));
  IF v_raw = '' THEN
    RETURN '';
  END IF;

  -- 2. Comma format: "LAST, FIRST [MIDDLE]"
  IF position(',' IN v_raw) > 0 THEN
    v_parts := string_to_array(v_raw, ',');
    v_last  := public.fn_clean_name_token(v_parts[1]);

    v_raw_words := regexp_split_to_array(btrim(coalesce(v_parts[2], '')), '\s+');
    FOREACH v_w IN ARRAY v_raw_words LOOP
      v_clean_w := public.fn_clean_name_token(v_w);
      IF v_clean_w IS NOT NULL THEN
        v_tokens := array_append(v_tokens, v_clean_w);
      END IF;
    END LOOP;

    v_n := coalesce(array_length(v_tokens, 1), 0);
    IF v_n = 0 THEN
      v_base_key := coalesce(v_last, '') || '||';
    ELSIF v_n = 1 THEN
      v_base_key := coalesce(v_last, '') || '|' || v_tokens[1] || '|';
    ELSE
      v_mid_idx := v_n;
      IF v_n >= 4 AND v_tokens[v_n - 2] = 'DE' AND v_tokens[v_n - 1] IN ('LA', 'LOS', 'LAS') THEN
        v_mid_idx := v_n - 2;
      ELSIF v_n >= 3 AND v_tokens[v_n - 1] IN ('DELA', 'DE', 'DEL', 'DELOS', 'SAN', 'STA', 'SANTA', 'VAN', 'VON', 'DA', 'DI', 'LA', 'LE') THEN
        v_mid_idx := v_n - 1;
      END IF;

      v_first  := array_to_string(v_tokens[1:(v_mid_idx - 1)], ' ');
      v_middle := array_to_string(v_tokens[v_mid_idx:v_n], ' ');
      v_base_key := coalesce(v_last, '') || '|' || coalesce(v_first, '') || '|' || coalesce(v_middle, '');
    END IF;
    RETURN CASE WHEN v_suffix IS NOT NULL THEN v_base_key || '|' || v_suffix ELSE v_base_key END;

  -- 3. Space format: "FIRST [MIDDLE] LAST"
  ELSE
    v_raw_words := regexp_split_to_array(v_raw, '\s+');
    FOREACH v_w IN ARRAY v_raw_words LOOP
      v_clean_w := public.fn_clean_name_token(v_w);
      IF v_clean_w IS NOT NULL THEN
        v_tokens := array_append(v_tokens, v_clean_w);
      END IF;
    END LOOP;

    v_n := coalesce(array_length(v_tokens, 1), 0);
    IF v_n = 0 THEN
      RETURN '';
    ELSIF v_n = 1 THEN
      v_base_key := v_tokens[1] || '|' || v_tokens[1] || '|';
      RETURN CASE WHEN v_suffix IS NOT NULL THEN v_base_key || '|' || v_suffix ELSE v_base_key END;
    END IF;

    v_last_idx := v_n;
    IF v_n >= 4 AND v_tokens[v_n - 2] = 'DE' AND v_tokens[v_n - 1] IN ('LA', 'LOS', 'LAS') THEN
      v_last_idx := v_n - 2;
    ELSIF v_n >= 3 AND v_tokens[v_n - 1] IN ('DELA', 'DE', 'DEL', 'DELOS', 'SAN', 'STA', 'SANTA', 'VAN', 'VON', 'DA', 'DI', 'LA', 'LE') THEN
      v_last_idx := v_n - 1;
    END IF;

    v_last := array_to_string(v_tokens[v_last_idx:v_n], ' ');

    IF v_last_idx - 1 = 1 THEN
      v_first  := v_tokens[1];
      v_middle := '';
    ELSE
      v_mid_idx := v_last_idx - 1;
      IF v_mid_idx >= 3 AND v_tokens[v_mid_idx - 2] = 'DE' AND v_tokens[v_mid_idx - 1] IN ('LA', 'LOS', 'LAS') AND v_mid_idx > 3 THEN
        v_mid_idx := v_mid_idx - 2;
      ELSIF v_mid_idx >= 3 AND v_tokens[v_mid_idx - 1] IN ('DELA', 'DE', 'DEL', 'DELOS', 'SAN', 'STA', 'SANTA', 'VAN', 'VON', 'DA', 'DI', 'LA', 'LE') THEN
        v_mid_idx := v_mid_idx - 1;
      END IF;
      v_first  := array_to_string(v_tokens[1:(v_mid_idx - 1)], ' ');
      v_middle := array_to_string(v_tokens[v_mid_idx:(v_last_idx - 1)], ' ');
    END IF;

    v_base_key := coalesce(v_last, '') || '|' || coalesce(v_first, '') || '|' || coalesce(v_middle, '');
    RETURN CASE WHEN v_suffix IS NOT NULL THEN v_base_key || '|' || v_suffix ELSE v_base_key END;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_normalize_person_name(text, text, text, text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_normalize_person_name(text, text, text, text, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2. public.fn_match_person_name (base: 20262606000083)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_match_person_name(p_norm1 text, p_norm2 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE PARALLEL SAFE
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_p1_parts  text[];
  v_p2_parts  text[];
  v_last1     text;
  v_first1    text;
  v_middle1   text;
  v_suffix1   text;
  v_last2     text;
  v_first2    text;
  v_middle2   text;
  v_suffix2   text;
  v_alias_hit boolean := false;
BEGIN
  IF p_norm1 = p_norm2 AND split_part(p_norm1, '|', 3) <> '' THEN
    RETURN jsonb_build_object('match', true, 'type', 'EXACT', 'requires_confirm', false, 'reason', 'Identical normalized key');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.registry_name_aliases rna
    WHERE (rna.normalized_name = p_norm1 AND rna.alias_normalized_name = p_norm2)
       OR (rna.normalized_name = p_norm2 AND rna.alias_normalized_name = p_norm1)
  ) THEN
    RETURN jsonb_build_object('match', true, 'type', 'ALIAS_MATCH', 'requires_confirm', false, 'reason', 'Registered name alias in registry_name_aliases');
  END IF;

  v_p1_parts := string_to_array(p_norm1, '|');
  v_p2_parts := string_to_array(p_norm2, '|');

  v_last1   := coalesce(v_p1_parts[1], '');
  v_first1  := coalesce(v_p1_parts[2], '');
  v_middle1 := coalesce(v_p1_parts[3], '');
  v_suffix1 := coalesce(v_p1_parts[4], '');

  v_last2   := coalesce(v_p2_parts[1], '');
  v_first2  := coalesce(v_p2_parts[2], '');
  v_middle2 := coalesce(v_p2_parts[3], '');
  v_suffix2 := coalesce(v_p2_parts[4], '');

  -- Distinct suffixes (e.g. Father vs Jr.) are always distinct people
  IF v_suffix1 <> v_suffix2 THEN
    RETURN jsonb_build_object('match', false, 'type', 'DIFFERENT_SUFFIX', 'requires_confirm', false, 'reason', 'Name suffixes do not match');
  END IF;

  IF (v_last1 IN ('HAUTEA', 'HUATEA') AND v_last2 IN ('HAUTEA', 'HUATEA')) THEN
    v_alias_hit := true;
  ELSIF v_last1 <> v_last2 THEN
    RETURN jsonb_build_object('match', false, 'type', 'DIFFERENT_LAST_NAME', 'requires_confirm', false, 'reason', 'Last names do not match');
  END IF;

  IF v_first1 <> v_first2 THEN
    RETURN jsonb_build_object('match', false, 'type', 'DIFFERENT_FIRST_NAME', 'requires_confirm', false, 'reason', 'First names do not match');
  END IF;

  IF v_middle1 <> '' AND v_middle2 <> '' THEN
    IF v_middle1 = v_middle2 THEN
      IF v_alias_hit THEN
        RETURN jsonb_build_object('match', true, 'type', 'ALIAS_MATCH', 'requires_confirm', false, 'reason', 'Registered name alias (Hautea/Huatea)');
      END IF;
      RETURN jsonb_build_object('match', true, 'type', 'EXACT', 'requires_confirm', false, 'reason', 'Full name match');
    END IF;
    IF (length(v_middle1) = 1 AND starts_with(v_middle2, v_middle1)) OR
       (length(v_middle2) = 1 AND starts_with(v_middle1, v_middle2)) THEN
      RETURN jsonb_build_object('match', true, 'type', 'INITIAL_MATCH', 'requires_confirm', false, 'reason', 'Middle initial matches full middle name');
    END IF;
    RETURN jsonb_build_object('match', false, 'type', 'DIFFERENT_MIDDLE_NAME', 'requires_confirm', false, 'reason', 'Different middle names');
  END IF;

  IF v_middle1 = '' AND v_middle2 = '' THEN
    IF v_alias_hit THEN
      RETURN jsonb_build_object('match', true, 'type', 'ALIAS_MATCH', 'requires_confirm', false, 'reason', 'Registered name alias (Hautea/Huatea)');
    END IF;
    RETURN jsonb_build_object('match', true, 'type', 'EXACT_NO_MIDDLE', 'requires_confirm', false, 'reason', 'Both missing middle name');
  END IF;

  RETURN jsonb_build_object('match', true, 'type', 'WARNING_MISSING_MIDDLE', 'requires_confirm', true, 'reason', 'One record is missing a middle name');
END;
$function$;

REVOKE ALL ON FUNCTION public.fn_match_person_name(text, text) FROM anon, PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_match_person_name(text, text) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. public._assign_and_deploy_emploc_core (surgical diff from 20262701000085)
--    Restores employee_number_registry Rules a–d with Suffix + DOB disambiguation,
--    persists suffix to plantilla, preserves hr_status = 'Transferred' sync.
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
  v_suffix           text;
  v_formatted_name   text;
  v_norm_name        text;
  v_reg              public.employee_number_registry;
  v_match            jsonb;
  v_is_rehire        boolean := false;
  v_dup_reg          public.employee_number_registry;
  v_dup_match        jsonb;
  v_cand_dob         date;
  r_cand             RECORD;
  r_link             RECORD;
  v_contact_number   text;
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
      v_emp.store_id, v_emp.store_name,
      v_emp.position, v_emp.position_id_snapshot,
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

-- ----------------------------------------------------------------------------
-- 4. public.confirm_applicant_onboard (surgical diff from 20262701000055)
--    Guards Option A Plantilla fast-track against name-only namesake hijacking.
-- ----------------------------------------------------------------------------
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

  IF NOT public.i_have_full_access()
     AND NOT (v_vac.account = ANY(public.get_my_allowed_accounts()))
     AND NOT (v_vac.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: vacancy % is outside caller account scope', v_vac.vcode
      USING ERRCODE = '42501';
  END IF;

  v_is_roving := COALESCE(p_roving_assignment_id, v_app.roving_assignment_id) IS NOT NULL;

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
  -- HARDENED: never auto-merge on name alone; require explicit Plantilla link,
  -- employee_no match, or matching name + suffix + contact number.
  SELECT plt.* INTO v_existing_plt
    FROM public.plantilla plt
   WHERE plt.account = v_vac.account
     AND (
       (v_app.linked_plantilla_id IS NOT NULL AND plt.id = v_app.linked_plantilla_id)
       OR (v_app.linked_employee_no IS NOT NULL AND upper(trim(plt.employee_no)) = upper(trim(v_app.linked_employee_no)))
       OR plt.employee_no ILIKE v_app.full_name
       OR (
         LOWER(TRIM(plt.employee_name)) = LOWER(TRIM(v_app.full_name))
         AND COALESCE(public.fn_normalize_name_suffix(plt.suffix), '') = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), '')
         AND (
           COALESCE(v_app.applicant_source, '') = 'plantilla'
           OR (
             NULLIF(public.fn_clean_mobile_number(v_app.contact_number), '') IS NOT NULL
             AND NULLIF(public.fn_clean_mobile_number(plt.contact_no), '') IS NOT NULL
             AND public.fn_clean_mobile_number(v_app.contact_number) = public.fn_clean_mobile_number(plt.contact_no)
           )
         )
       )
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
           suffix                 = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), suffix),
           updated_at             = NOW()
      WHERE id = v_hr.id
     RETURNING * INTO v_hr;
  ELSE
    IF NOT v_is_roving THEN
      INSERT INTO public.hr_emploc (
        applicant_name, applicant_name_snapshot, applicant_id, suffix,
        vcode, vacancy_id, vacancy_code_snapshot,
        account, account_id, chain_id, store_id, province_id,
        area_name_snapshot, hrco_user_id_snapshot, om_user_id_snapshot,
        atl_user_id_snapshot, position_id_snapshot, position,
        store_name, hrco_name, status, hr_status, hired_date,
        deployed_by_user_id, created_by, updated_by, date_requested,
        assignment_type, roving_assignment_id, covered_stores,
        vacancy_requirement_id
      ) VALUES (
        v_app.full_name, v_app.full_name, v_app.id, public.fn_normalize_name_suffix(v_app.suffix),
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

-- ----------------------------------------------------------------------------
-- 5. public.confirm_coverage_group_onboarding (surgical diff from 20262606000201)
--    Guards Option A Plantilla fast-track and HR Emploc reuse against name-only
--    namesake hijacking; propagates `suffix`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_coverage_group_onboarding(
  p_applicant_id uuid,
  p_selected_store_ids uuid[],
  p_hired_by_user_id uuid DEFAULT NULL::uuid,
  p_hired_date date DEFAULT NULL::date,
  p_remarks text DEFAULT NULL::text
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_role                 text    := public.get_my_role();
  v_role_level           int     := COALESCE(public.get_my_role_level(), 0);
  v_profile_id           uuid    := public.get_my_profile_id();
  v_actor_name           text    := public.get_my_full_name();
  v_app                  public.applicants%ROWTYPE;
  v_vac                  public.vacancies%ROWTYPE;
  v_group                public.coverage_groups%ROWTYPE;
  v_coverage_slot_id     uuid;
  v_hr                   public.hr_emploc%ROWTYPE;
  v_existing_plt         public.plantilla%ROWTYPE;
  v_hired_by_id          uuid;
  v_store_record         record;
  v_member_record        record;
  v_covered_json         jsonb   := '[]'::jsonb;
  v_store_id             uuid;
  v_store_names          text;
  v_first_selected_vcode text;
  v_first_selected_sid   uuid;
  v_first_selected_sname text;
  v_account_name         text;
  v_position_name        text;
  v_store_vac            public.vacancies%ROWTYPE;
  v_sibling_app_id       uuid;
  v_all_confirmed        boolean := true;
  v_target_slot          record;
BEGIN
  IF NOT (
    public.i_have_full_access()
    OR v_role_level = 30
    OR v_role IN ('OM', 'HRCO', 'ATL', 'TL', 'Operations Manager')
  ) THEN
    RAISE EXCEPTION 'forbidden: Ops Team, Data Team, or Super Admin required'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_app FROM public.applicants WHERE id = p_applicant_id FOR UPDATE;
  IF NOT FOUND OR COALESCE(v_app.is_archived, false) THEN
    RAISE EXCEPTION 'applicant not found or archived' USING ERRCODE = 'P0002';
  END IF;

  IF COALESCE(v_app.status, 'New') IN ('Failed', 'Backout', 'Did Not Report', 'Rejected by Ops') THEN
    RAISE EXCEPTION 'cannot onboard: applicant is in terminal status %', v_app.status USING ERRCODE = '22023';
  END IF;

  IF v_app.vacancy_vcode IS NOT NULL THEN
    SELECT * INTO v_vac
      FROM public.vacancies
     WHERE vcode = v_app.vacancy_vcode
       AND deleted_at IS NULL
     LIMIT 1;
  END IF;

  IF v_app.coverage_group_id IS NULL THEN
    SELECT cgs.coverage_group_id INTO v_app.coverage_group_id
      FROM public.coverage_group_stores cgs
      JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
      LEFT JOIN public.stores s ON s.id = cgs.store_id
     WHERE cgs.archived_at IS NULL
       AND cg.archived_at IS NULL
       AND (
         (v_vac.store_id IS NOT NULL AND cgs.store_id = v_vac.store_id)
         OR (v_app.vacancy_vcode IS NOT NULL AND upper(s.vcode) = upper(v_app.vacancy_vcode))
         OR (v_app.vacancy_vcode IS NOT NULL AND upper(cg.coverage_code) = upper(v_app.vacancy_vcode))
       )
     ORDER BY cgs.is_anchor DESC, cgs.added_at ASC
     LIMIT 1;
  END IF;

  IF v_app.coverage_group_id IS NULL THEN
    RAISE EXCEPTION 'applicant is not assigned to a coverage group slot' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_group FROM public.coverage_groups WHERE id = v_app.coverage_group_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'coverage group not found' USING ERRCODE = 'P0002';
  END IF;

  v_coverage_slot_id := v_app.coverage_slot_id;
  IF v_coverage_slot_id IS NULL THEN
    SELECT cs.id INTO v_coverage_slot_id
      FROM public.coverage_slots cs
     WHERE cs.coverage_group_id = v_group.id
       AND COALESCE(cs.is_archived, false) = false
     ORDER BY
       CASE WHEN cs.slot_status IN ('pipeline', 'hr_processing') THEN 0 ELSE 1 END,
       cs.slot_ordinal ASC
     LIMIT 1;
  END IF;

  IF v_coverage_slot_id IS NULL THEN
    RAISE EXCEPTION 'coverage slot not found for coverage group %', v_group.coverage_code USING ERRCODE = '22023';
  END IF;

  IF NOT public.i_have_full_access() AND NOT (v_group.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: coverage group is outside caller scope' USING ERRCODE = '42501';
  END IF;

  IF array_length(p_selected_store_ids, 1) IS NULL OR array_length(p_selected_store_ids, 1) < 1 THEN
    RAISE EXCEPTION 'at least one store must be selected' USING ERRCODE = '22023';
  END IF;

  FOR v_store_id IN SELECT DISTINCT unnest(p_selected_store_ids) LOOP
    SELECT s.id AS store_id, s.store_name, s.vcode, cgs.is_anchor INTO v_store_record
      FROM public.coverage_group_stores cgs
      JOIN public.stores s ON s.id = cgs.store_id
     WHERE cgs.coverage_group_id = v_group.id
       AND cgs.store_id = v_store_id
       AND cgs.archived_at IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'store % is not part of active coverage group footprint', v_store_id USING ERRCODE = '22023';
    END IF;

    IF v_first_selected_sid IS NULL OR v_store_record.is_anchor THEN
      v_first_selected_sid   := v_store_record.store_id;
      v_first_selected_sname := v_store_record.store_name;
      v_first_selected_vcode := v_store_record.vcode;
    END IF;
  END LOOP;

  SELECT account_name INTO v_account_name FROM public.accounts WHERE id = v_group.account_id;
  SELECT position_name INTO v_position_name FROM public.positions WHERE id = v_group.position_id;
  v_position_name := COALESCE(v_position_name, v_vac.position, 'MERCHANDISER');
  v_hired_by_id   := COALESCE(p_hired_by_user_id, v_profile_id);

  UPDATE public.applicants
     SET status             = 'Confirmed Onboard',
         slot_id            = NULL,
         coverage_group_id  = v_group.id,
         coverage_slot_id   = v_coverage_slot_id,
         vacancy_vcode      = CASE
                                WHEN vacancy_vcode IS NOT NULL THEN vacancy_vcode
                                WHEN v_group.coverage_code IS NOT NULL AND NOT EXISTS (
                                  SELECT 1 FROM public.applicants d
                                   WHERE d.vacancy_vcode = v_group.coverage_code
                                     AND LOWER(TRIM(d.full_name)) = LOWER(TRIM(v_app.full_name))
                                     AND COALESCE(d.is_archived, false) = false
                                     AND d.id <> p_applicant_id
                                ) THEN v_group.coverage_code
                                WHEN v_first_selected_vcode IS NOT NULL AND NOT EXISTS (
                                  SELECT 1 FROM public.applicants d
                                   WHERE d.vacancy_vcode = v_first_selected_vcode
                                     AND LOWER(TRIM(d.full_name)) = LOWER(TRIM(v_app.full_name))
                                     AND COALESCE(d.is_archived, false) = false
                                     AND d.id <> p_applicant_id
                                ) THEN v_first_selected_vcode
                                ELSE vacancy_vcode
                              END,
         hired_date         = COALESCE(p_hired_date, hired_date, CURRENT_DATE),
         hired_at           = COALESCE(hired_at, NOW()),
         hired_by           = v_actor_name,
         hired_by_team      = v_role,
         hired_by_user_id   = v_hired_by_id,
         deployed_by_user_id = v_profile_id,
         remarks            = COALESCE(p_remarks, remarks),
         updated_at         = NOW(),
         updated_by         = v_profile_id
   WHERE id = p_applicant_id
   RETURNING * INTO v_app;

  -- Mark sibling pipeline applicant rows on selected stores as Confirmed Onboard
  -- HARDENED: match by coverage_group_id OR (name + suffix + contact_number)
  UPDATE public.applicants a
     SET status              = 'Confirmed Onboard',
         slot_id             = NULL,
         coverage_group_id   = v_group.id,
         coverage_slot_id    = v_coverage_slot_id,
         hired_date          = COALESCE(p_hired_date, a.hired_date, CURRENT_DATE),
         hired_at            = COALESCE(a.hired_at, NOW()),
         hired_by            = v_actor_name,
         hired_by_team       = v_role,
         hired_by_user_id    = v_hired_by_id,
         deployed_by_user_id = v_profile_id,
         updated_at          = NOW(),
         updated_by          = v_profile_id
   WHERE a.id <> p_applicant_id
     AND COALESCE(a.is_archived, false) = false
     AND (
       a.coverage_group_id = v_group.id
       OR (
         LOWER(TRIM(a.full_name)) = LOWER(TRIM(v_app.full_name))
         AND COALESCE(public.fn_normalize_name_suffix(a.suffix), '') = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), '')
         AND (
           NULLIF(public.fn_clean_mobile_number(v_app.contact_number), '') IS NULL
           OR NULLIF(public.fn_clean_mobile_number(a.contact_number), '') IS NULL
           OR public.fn_clean_mobile_number(a.contact_number) = public.fn_clean_mobile_number(v_app.contact_number)
         )
       )
     )
     AND EXISTS (
       SELECT 1 FROM public.stores s
       WHERE s.id = ANY(p_selected_store_ids)
         AND upper(s.vcode) = upper(a.vacancy_vcode)
     );

  -- 7. OPTION A: Check if candidate is ALREADY Active in Plantilla for this Account / Coverage Group
  --    HARDENED: never match on name alone; require coverage binding, explicit plantilla link,
  --    or matching name + suffix + contact_number.
  SELECT plt.* INTO v_existing_plt
    FROM public.plantilla plt
   WHERE (plt.account_id = v_group.account_id OR plt.account = v_account_name)
     AND plt.status IN ('Active', 'On Leave')
     AND COALESCE(plt.is_deleted, false) = false
     AND COALESCE(plt.is_archived, false) = false
     AND plt.employee_no IS NOT NULL
     AND (
       plt.coverage_group_id = v_group.id
       OR plt.coverage_slot_id = v_coverage_slot_id
       OR (v_app.linked_plantilla_id IS NOT NULL AND plt.id = v_app.linked_plantilla_id)
       OR (v_app.linked_employee_no IS NOT NULL AND upper(trim(plt.employee_no)) = upper(trim(v_app.linked_employee_no)))
       OR (
         LOWER(TRIM(plt.employee_name)) = LOWER(TRIM(v_app.full_name))
         AND COALESCE(public.fn_normalize_name_suffix(plt.suffix), '') = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), '')
         AND (
           COALESCE(v_app.applicant_source, '') = 'plantilla'
           OR (
             NULLIF(public.fn_clean_mobile_number(v_app.contact_number), '') IS NOT NULL
             AND NULLIF(public.fn_clean_mobile_number(plt.contact_no), '') IS NOT NULL
             AND public.fn_clean_mobile_number(v_app.contact_number) = public.fn_clean_mobile_number(plt.contact_no)
           )
         )
       )
     )
   ORDER BY
     CASE WHEN plt.coverage_group_id = v_group.id THEN 0 ELSE 1 END,
     plt.created_at DESC
   LIMIT 1
  FOR UPDATE;

  IF v_existing_plt.id IS NOT NULL THEN
    UPDATE public.plantilla
       SET deployment_type   = 'Roving',
           coverage_group_id = COALESCE(coverage_group_id, v_group.id),
           coverage_slot_id  = CASE WHEN roving_assignment_id IS NULL THEN COALESCE(coverage_slot_id, v_coverage_slot_id) ELSE coverage_slot_id END,
           updated_at        = NOW(),
           updated_by        = v_profile_id
     WHERE id = v_existing_plt.id
     RETURNING * INTO v_existing_plt;

    IF v_existing_plt.vcode IS NOT NULL AND NOT (v_existing_plt.vcode LIKE 'CG-%') THEN
      INSERT INTO public.plantilla_store_links (
        plantilla_id, roving_assignment_id, coverage_group_id,
        vacancy_id, vcode, store_name, account,
        status, linked_at, linked_by, created_by, updated_by
      ) VALUES (
        v_existing_plt.id, v_existing_plt.roving_assignment_id, v_group.id,
        v_existing_plt.vacancy_id, v_existing_plt.vcode,
        v_existing_plt.store_name, COALESCE(v_existing_plt.account, v_account_name),
        'Active', NOW(), v_profile_id, v_profile_id, v_profile_id
      )
      ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL)
      DO UPDATE SET
        coverage_group_id = COALESCE(public.plantilla_store_links.coverage_group_id, EXCLUDED.coverage_group_id),
        status            = 'Active',
        unlinked_at       = NULL,
        unlinked_by       = NULL,
        updated_at        = NOW(),
        updated_by        = v_profile_id;
    END IF;

    FOR v_store_id IN SELECT DISTINCT unnest(p_selected_store_ids) LOOP
      SELECT s.id AS store_id, s.store_name, s.vcode, cgs.is_anchor INTO v_store_record
        FROM public.coverage_group_stores cgs
        JOIN public.stores s ON s.id = cgs.store_id
       WHERE cgs.coverage_group_id = v_group.id
         AND cgs.store_id = v_store_id
         AND cgs.archived_at IS NULL;

      SELECT * INTO v_store_vac
        FROM public.vacancies
       WHERE (vcode = v_store_record.vcode OR store_id = v_store_id)
         AND deleted_at IS NULL
       ORDER BY CASE WHEN vcode = v_store_record.vcode THEN 0 ELSE 1 END, created_at DESC
       LIMIT 1;

      IF v_store_record.vcode IS NOT NULL THEN
        INSERT INTO public.plantilla_store_links (
          plantilla_id, roving_assignment_id, coverage_group_id,
          vacancy_id, vcode, store_name, account,
          status, linked_at, linked_by, created_by, updated_by
        ) VALUES (
          v_existing_plt.id, v_existing_plt.roving_assignment_id, v_group.id,
          v_store_vac.id, v_store_record.vcode,
          v_store_record.store_name, COALESCE(v_existing_plt.account, v_account_name),
          'Active', NOW(), v_profile_id, v_profile_id, v_profile_id
        )
        ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL)
        DO UPDATE SET
          coverage_group_id = COALESCE(public.plantilla_store_links.coverage_group_id, EXCLUDED.coverage_group_id),
          status            = 'Active',
          unlinked_at       = NULL,
          unlinked_by       = NULL,
          updated_at        = NOW(),
          updated_by        = v_profile_id;

        FOR v_target_slot IN
          SELECT id, slot_status
            FROM public.plantilla_slots
           WHERE legacy_vcode = v_store_record.vcode
             AND closed_at IS NULL
             AND slot_status IN ('open', 'pipeline', 'hr_processing')
        LOOP
          IF v_target_slot.slot_status = 'pipeline' THEN
            PERFORM public.fn_set_slot_status(
              p_slot_id               => v_target_slot.id,
              p_new_status            => 'hr_processing',
              p_reason_code           => 'REPLACEMENT',
              p_performed_by          => v_profile_id,
              p_remarks               => 'confirm_coverage_group_onboarding: Option A fast-track pipeline->hr_processing for ' || v_store_record.vcode,
              p_occupant_plantilla_id => NULL
            );
          END IF;

          PERFORM public.fn_set_slot_status(
            p_slot_id               => v_target_slot.id,
            p_new_status            => 'occupied',
            p_reason_code           => NULL,
            p_performed_by          => v_profile_id,
            p_remarks               => 'confirm_coverage_group_onboarding: Option A fast-track occupied by plantilla ' || v_existing_plt.id::text,
            p_occupant_plantilla_id => v_existing_plt.id
          );
        END LOOP;

        UPDATE public.vacancies
           SET status     = 'Filled',
               updated_at = NOW(),
               updated_by = v_profile_id
         WHERE vcode = v_store_record.vcode
           AND deleted_at IS NULL
           AND status NOT IN ('Filled', 'Closed', 'Archived');
      END IF;

      IF v_existing_plt.hr_emploc_id IS NOT NULL THEN
        UPDATE public.hr_emploc_store_links
           SET status       = 'Confirmed',
               confirmed_at = COALESCE(confirmed_at, NOW()),
               confirmed_by = COALESCE(confirmed_by, v_profile_id),
               updated_at   = NOW(),
               updated_by   = v_profile_id
         WHERE hr_emploc_id = v_existing_plt.hr_emploc_id
           AND (store_id = v_store_id OR vcode = v_store_record.vcode)
           AND deleted_at IS NULL;
      END IF;
    END LOOP;

    PERFORM public.fn_sync_employee_store_allocations(v_existing_plt.employee_no);

    UPDATE public.coverage_slots
       SET slot_status                   = 'active',
           current_occupant_plantilla_id = v_existing_plt.id,
           updated_at                    = NOW()
     WHERE id = v_coverage_slot_id;

    RETURN jsonb_build_object(
      'ok',                true,
      'fast_tracked',      true,
      'skipped_hr_emploc', true,
      'plantilla_id',      v_existing_plt.id,
      'employee_no',       v_existing_plt.employee_no,
      'coverage_group_id', v_group.id,
      'coverage_slot_id',  v_coverage_slot_id
    );
  END IF;

  -- 8. Check if an active (non-deployed) HR Emploc record ALREADY exists for this candidate / coverage slot
  --    HARDENED: name fallback also checks suffix + contact_number
  SELECT * INTO v_hr
    FROM public.hr_emploc h
   WHERE h.deleted_at IS NULL
     AND h.status NOT IN ('Moved to Plantilla', 'Backout')
     AND (
       h.coverage_slot_id = v_coverage_slot_id
       OR h.coverage_group_id = v_group.id
       OR h.applicant_id = v_app.id
       OR (
         (h.account_id = v_group.account_id OR h.account = v_account_name)
         AND LOWER(TRIM(h.applicant_name)) = LOWER(TRIM(v_app.full_name))
         AND COALESCE(public.fn_normalize_name_suffix(h.suffix), '') = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), '')
         AND (
           NULLIF(public.fn_clean_mobile_number(v_app.contact_number), '') IS NULL
           OR NULLIF(public.fn_clean_mobile_number(h.contact_number_snapshot), '') IS NULL
           OR public.fn_clean_mobile_number(h.contact_number_snapshot) = public.fn_clean_mobile_number(v_app.contact_number)
         )
       )
     )
   ORDER BY
     CASE WHEN h.coverage_slot_id = v_coverage_slot_id THEN 0 ELSE 1 END,
     h.created_at DESC
   LIMIT 1
  FOR UPDATE;

  UPDATE public.hr_emploc
     SET deleted_at = NOW(),
         updated_by = v_profile_id
   WHERE coverage_slot_id = v_coverage_slot_id
     AND deleted_at IS NULL
     AND status = 'Moved to Plantilla'
     AND (v_hr.id IS NULL OR id <> v_hr.id);

  IF v_hr.id IS NULL THEN
    INSERT INTO public.hr_emploc (
      applicant_name, applicant_name_snapshot, applicant_id, suffix,
      vcode, vacancy_id, vacancy_code_snapshot,
      account, account_id, store_id, store_name,
      position_id_snapshot, position,
      status, hr_status, hired_date,
      deployed_by_user_id, created_by, updated_by, date_requested,
      assignment_type, roving_assignment_id, slot_id,
      coverage_group_id, coverage_slot_id, covered_stores,
      ops_remarks, contact_number_snapshot
    ) VALUES (
      v_app.full_name, v_app.full_name, v_app.id, public.fn_normalize_name_suffix(v_app.suffix),
      v_first_selected_vcode, NULL, v_group.coverage_code,
      v_account_name, v_group.account_id, v_first_selected_sid, v_first_selected_sname,
      v_group.position_id, v_position_name,
      'Pending Emploc', 'Pending', COALESCE(p_hired_date, v_app.hired_date, CURRENT_DATE),
      v_profile_id, v_profile_id, v_profile_id, NOW(),
      'Coverage'::public.hr_emploc_assignment_type, NULL, NULL,
      v_group.id, v_coverage_slot_id, '[]'::jsonb,
      p_remarks, v_app.contact_number
    )
    RETURNING * INTO v_hr;
  ELSE
    UPDATE public.hr_emploc
       SET assignment_type       = 'Coverage'::public.hr_emploc_assignment_type,
           vacancy_id            = NULL,
           roving_assignment_id  = NULL,
           slot_id               = NULL,
           coverage_group_id     = v_group.id,
           coverage_slot_id      = v_coverage_slot_id,
           vcode                 = COALESCE(vcode, v_first_selected_vcode),
           vacancy_code_snapshot = v_group.coverage_code,
           suffix                = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), suffix),
           ops_remarks           = COALESCE(p_remarks, ops_remarks),
           updated_at            = NOW(),
           updated_by            = v_profile_id
     WHERE id = v_hr.id
     RETURNING * INTO v_hr;
  END IF;

  FOR v_member_record IN
    SELECT cgs.store_id, cgs.is_anchor, cgs.hc_share, s.store_name, s.vcode
      FROM public.coverage_group_stores cgs
      JOIN public.stores s ON s.id = cgs.store_id
     WHERE cgs.coverage_group_id = v_group.id
       AND cgs.archived_at IS NULL
     ORDER BY cgs.is_anchor DESC, s.store_name ASC
  LOOP
    SELECT * INTO v_store_vac
      FROM public.vacancies
     WHERE (vcode = v_member_record.vcode OR store_id = v_member_record.store_id)
       AND deleted_at IS NULL
     ORDER BY CASE WHEN vcode = v_member_record.vcode THEN 0 ELSE 1 END, created_at DESC
     LIMIT 1;

    IF v_member_record.store_id = ANY(p_selected_store_ids)
       OR EXISTS (
         SELECT 1 FROM public.hr_emploc_store_links hsl
         WHERE hsl.hr_emploc_id = v_hr.id
           AND hsl.store_id = v_member_record.store_id
           AND hsl.status = 'Confirmed'
           AND hsl.deleted_at IS NULL
       )
    THEN
      IF EXISTS (
        SELECT 1 FROM public.hr_emploc_store_links hsl
        WHERE hsl.hr_emploc_id = v_hr.id
          AND (hsl.store_id = v_member_record.store_id OR (v_member_record.vcode IS NOT NULL AND hsl.vcode = v_member_record.vcode))
          AND hsl.deleted_at IS NULL
      ) THEN
        UPDATE public.hr_emploc_store_links
           SET status            = 'Confirmed',
               coverage_group_id = v_group.id,
               coverage_slot_id  = v_coverage_slot_id,
               store_id          = v_member_record.store_id,
               vcode             = COALESCE(vcode, v_member_record.vcode),
               vacancy_id        = COALESCE(vacancy_id, v_store_vac.id),
               store_name        = v_member_record.store_name,
               confirmed_at      = COALESCE(confirmed_at, NOW()),
               confirmed_by      = COALESCE(confirmed_by, v_profile_id),
               updated_at        = NOW(),
               updated_by        = v_profile_id
         WHERE hr_emploc_id = v_hr.id
           AND (store_id = v_member_record.store_id OR (v_member_record.vcode IS NOT NULL AND vcode = v_member_record.vcode))
           AND deleted_at IS NULL;
      ELSE
        INSERT INTO public.hr_emploc_store_links (
          hr_emploc_id, coverage_group_id, coverage_slot_id, store_id,
          vacancy_id, vcode, store_name, account,
          status, confirmed_at, confirmed_by, created_by, updated_by
        ) VALUES (
          v_hr.id, v_group.id, v_coverage_slot_id, v_member_record.store_id,
          v_store_vac.id, v_member_record.vcode, v_member_record.store_name, v_hr.account,
          'Confirmed', NOW(), v_profile_id, v_profile_id, v_profile_id
        );
      END IF;

      IF v_member_record.vcode IS NOT NULL THEN
        FOR v_target_slot IN
          SELECT id
            FROM public.plantilla_slots
           WHERE legacy_vcode = v_member_record.vcode
             AND closed_at IS NULL
             AND slot_status IN ('open', 'pipeline')
        LOOP
          PERFORM public.fn_set_slot_status(
            p_slot_id               => v_target_slot.id,
            p_new_status            => 'hr_processing',
            p_reason_code           => 'REPLACEMENT',
            p_performed_by          => v_profile_id,
            p_remarks               => 'confirm_coverage_group_onboarding: store confirmed onboard for ' || v_member_record.vcode,
            p_occupant_plantilla_id => NULL
          );
        END LOOP;
      END IF;

      v_covered_json := v_covered_json || jsonb_build_object(
        'store_id',   v_member_record.store_id,
        'store_name', v_member_record.store_name,
        'vcode',      v_member_record.vcode,
        'is_anchor',  v_member_record.is_anchor,
        'status',     'Confirmed'
      );
    ELSE
      v_all_confirmed := false;

      IF NOT EXISTS (
        SELECT 1 FROM public.hr_emploc_store_links hsl
        WHERE hsl.hr_emploc_id = v_hr.id
          AND (hsl.store_id = v_member_record.store_id OR (v_member_record.vcode IS NOT NULL AND hsl.vcode = v_member_record.vcode))
          AND hsl.deleted_at IS NULL
      ) THEN
        INSERT INTO public.hr_emploc_store_links (
          hr_emploc_id, coverage_group_id, coverage_slot_id, store_id,
          vacancy_id, vcode, store_name, account,
          status, confirmed_at, confirmed_by, created_by, updated_by
        ) VALUES (
          v_hr.id, v_group.id, v_coverage_slot_id, v_member_record.store_id,
          v_store_vac.id, v_member_record.vcode, v_member_record.store_name, v_hr.account,
          'Pending', NULL, NULL, v_profile_id, v_profile_id
        );
      END IF;

      IF v_member_record.vcode IS NOT NULL THEN
        SELECT a.id INTO v_sibling_app_id
          FROM public.applicants a
         WHERE a.vacancy_vcode = v_member_record.vcode
           AND COALESCE(a.is_archived, false) = false
           AND (
             a.coverage_group_id = v_group.id
             OR (
               LOWER(TRIM(a.full_name)) = LOWER(TRIM(v_app.full_name))
               AND COALESCE(public.fn_normalize_name_suffix(a.suffix), '') = COALESCE(public.fn_normalize_name_suffix(v_app.suffix), '')
               AND (
                 NULLIF(public.fn_clean_mobile_number(v_app.contact_number), '') IS NULL
                 OR NULLIF(public.fn_clean_mobile_number(a.contact_number), '') IS NULL
                 OR public.fn_clean_mobile_number(a.contact_number) = public.fn_clean_mobile_number(v_app.contact_number)
               )
             )
           )
         ORDER BY a.created_at DESC
         LIMIT 1;

        IF v_sibling_app_id IS NULL THEN
          INSERT INTO public.applicants (
            vacancy_vcode,
            first_name, last_name, middle_name, suffix, full_name, full_name_snapshot,
            contact_number, status,
            coverage_group_id, coverage_slot_id,
            recruited_by_name, recruited_by_user_id,
            ops_remarks, is_archived, created_by, updated_by
          ) VALUES (
            v_member_record.vcode,
            v_app.first_name, v_app.last_name, v_app.middle_name, public.fn_normalize_name_suffix(v_app.suffix), v_app.full_name, v_app.full_name,
            v_app.contact_number, 'For Requirements',
            v_group.id, v_coverage_slot_id,
            v_app.recruited_by_name, v_app.recruited_by_user_id,
            format('Remaining store for %s (Onboarded at %s)', v_group.coverage_code, COALESCE(v_first_selected_sname, 'Anchor Store')),
            false, v_profile_id, v_profile_id
          );
        ELSE
          UPDATE public.applicants
             SET status            = CASE WHEN status = 'Confirmed Onboard' THEN 'For Requirements' ELSE status END,
                 slot_id           = NULL,
                 coverage_group_id = v_group.id,
                 coverage_slot_id  = v_coverage_slot_id,
                 updated_at        = NOW(),
                 updated_by        = v_profile_id
           WHERE id = v_sibling_app_id;
        END IF;

        FOR v_target_slot IN
          SELECT id
            FROM public.plantilla_slots
           WHERE legacy_vcode = v_member_record.vcode
             AND closed_at IS NULL
             AND slot_status = 'open'
        LOOP
          PERFORM public.fn_set_slot_status(
            p_slot_id               => v_target_slot.id,
            p_new_status            => 'pipeline',
            p_reason_code           => NULL,
            p_performed_by          => v_profile_id,
            p_remarks               => 'confirm_coverage_group_onboarding: remaining store kept in pipeline for ' || v_member_record.vcode,
            p_occupant_plantilla_id => NULL
          );
        END LOOP;
      END IF;

      v_covered_json := v_covered_json || jsonb_build_object(
        'store_id',   v_member_record.store_id,
        'store_name', v_member_record.store_name,
        'vcode',      v_member_record.vcode,
        'is_anchor',  v_member_record.is_anchor,
        'status',     'Pending Requirements'
      );
    END IF;
  END LOOP;

  SELECT string_agg(el->>'store_name', ', ')
    INTO v_store_names
    FROM jsonb_array_elements(v_covered_json) el
   WHERE COALESCE(el->>'status', 'Confirmed') = 'Confirmed';

  UPDATE public.hr_emploc
     SET covered_stores = v_covered_json,
         store_name     = COALESCE(v_store_names, store_name),
         updated_at     = NOW(),
         updated_by     = v_profile_id
   WHERE id = v_hr.id
   RETURNING * INTO v_hr;

  PERFORM public.fn_sync_coverage_slot_to_hr_processing(
    p_coverage_slot_id => v_coverage_slot_id,
    p_applicant_id     => v_app.id,
    p_performed_by     => v_profile_id,
    p_source_fn        => 'confirm_coverage_group_onboarding'
  );

  INSERT INTO public.employee_activity_log (
    emploc_no, vcode, activity_type, description, performed_by, metadata
  ) VALUES (
    v_app.full_name,
    v_group.coverage_code,
    'confirmed_onboard',
    'Coverage applicant confirmed onboard to ' || COALESCE(v_store_names, ''),
    v_actor_name,
    jsonb_build_object(
      'applicant_id',       v_app.id,
      'hr_emploc_id',       v_hr.id,
      'coverage_group_id',  v_group.id,
      'coverage_slot_id',   v_coverage_slot_id,
      'selected_stores',    v_covered_json,
      'all_confirmed',      v_all_confirmed
    )
  );

  RETURN jsonb_build_object(
    'ok',                true,
    'hr_emploc_id',      v_hr.id,
    'coverage_group_id', v_group.id,
    'coverage_slot_id',  v_coverage_slot_id,
    'all_confirmed',     v_all_confirmed
  );
END;
$function$;

COMMENT ON FUNCTION public.confirm_coverage_group_onboarding(uuid, uuid[], uuid, date, text) IS
  'Confirms a candidate for an entire Coverage Group footprint or subset of member stores. Hardened against name-only namesake hijacking.';
REVOKE ALL ON FUNCTION public.confirm_coverage_group_onboarding(uuid, uuid[], uuid, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_coverage_group_onboarding(uuid, uuid[], uuid, date, text) TO authenticated;

COMMIT;
