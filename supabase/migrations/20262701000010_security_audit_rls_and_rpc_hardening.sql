-- ============================================================================
-- Security Audit Remediation: RLS, Storage & SECURITY DEFINER Hardening
-- Findings: #3 (account_request_*_scopes), #4 (correction_attach_update),
--           #5 (storage.objects scope/owner), #6 (submit_headcount_amendment_request)
-- ============================================================================

-- ── 1. Finding #4: Fix WITH CHECK (true) on correction_attach_update ─────────
DROP POLICY IF EXISTS "correction_attach_update" ON public.hr_emploc_correction_attachments;
CREATE POLICY "correction_attach_update"
  ON public.hr_emploc_correction_attachments
  AS PERMISSIVE
  FOR UPDATE
  TO authenticated
  USING (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.hr_emploc he
      WHERE he.id = hr_emploc_correction_attachments.hr_emploc_id
        AND he.hrco_user_id_snapshot = public.get_my_profile_id()
        AND he.deleted_at IS NULL
    )
  )
  WITH CHECK (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.hr_emploc he
      WHERE he.id = hr_emploc_correction_attachments.hr_emploc_id
        AND he.hrco_user_id_snapshot = public.get_my_profile_id()
        AND he.deleted_at IS NULL
    )
  );

-- ── 2. Finding #3: RLS Policies for account_request_account_scopes & group_scopes
DROP POLICY IF EXISTS "account_request_account_scopes_select" ON public.account_request_account_scopes;
CREATE POLICY "account_request_account_scopes_select"
  ON public.account_request_account_scopes
  FOR SELECT
  TO authenticated
  USING (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.account_requests ar
      WHERE ar.id = account_request_account_scopes.account_request_id
        AND ar.auth_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "account_request_account_scopes_insert" ON public.account_request_account_scopes;
CREATE POLICY "account_request_account_scopes_insert"
  ON public.account_request_account_scopes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.account_requests ar
      WHERE ar.id = account_request_account_scopes.account_request_id
        AND ar.auth_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "account_request_account_scopes_delete" ON public.account_request_account_scopes;
CREATE POLICY "account_request_account_scopes_delete"
  ON public.account_request_account_scopes
  FOR DELETE
  TO authenticated
  USING (public.i_have_full_access());

DROP POLICY IF EXISTS "account_request_group_scopes_select" ON public.account_request_group_scopes;
CREATE POLICY "account_request_group_scopes_select"
  ON public.account_request_group_scopes
  FOR SELECT
  TO authenticated
  USING (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.account_requests ar
      WHERE ar.id = account_request_group_scopes.account_request_id
        AND ar.auth_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "account_request_group_scopes_insert" ON public.account_request_group_scopes;
CREATE POLICY "account_request_group_scopes_insert"
  ON public.account_request_group_scopes
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.i_have_full_access()
    OR EXISTS (
      SELECT 1
      FROM public.account_requests ar
      WHERE ar.id = account_request_group_scopes.account_request_id
        AND ar.auth_user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS "account_request_group_scopes_delete" ON public.account_request_group_scopes;
CREATE POLICY "account_request_group_scopes_delete"
  ON public.account_request_group_scopes
  FOR DELETE
  TO authenticated
  USING (public.i_have_full_access());

-- ── 3. Finding #5: Tighten storage.objects DELETE to owner or full access ────
DROP POLICY IF EXISTS "hc_request_docs_delete_policy" ON storage.objects;
CREATE POLICY "hc_request_docs_delete_policy"
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'hc-request-documents'
    AND (
      public.i_have_full_access()
      OR owner = (SELECT auth.uid())
    )
  );

-- ── 4. Finding #6: Harden submit_headcount_amendment_request & find_reusable_store_vcode
REVOKE ALL ON FUNCTION public.find_reusable_store_vcode(uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.find_reusable_store_vcode(uuid, uuid, text) FROM anon;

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
  v_account_id        uuid := p_account_id;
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
  -- RBAC guard: Ops or Full access
  IF NOT (public.i_have_full_access() OR public.i_am_ops()) THEN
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

  -- Fallbacks from Vacancy if not provided
  IF v_account_id IS NULL THEN
    v_account_id := v_vacancy.account_id;
  END IF;
  IF v_store_id IS NULL THEN
    v_store_id := v_vacancy.store_id;
  END IF;
  IF v_position_id IS NULL THEN
    v_position_id := v_vacancy.position_id;
  END IF;

  -- Account-scope guard for Ops callers (Security Audit Finding #6)
  IF NOT public.i_have_full_access() AND NOT (v_account_id = ANY(public.get_my_allowed_accounts())) THEN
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
    COALESCE(v_vacancy.workforce_type, 'stationary'),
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
