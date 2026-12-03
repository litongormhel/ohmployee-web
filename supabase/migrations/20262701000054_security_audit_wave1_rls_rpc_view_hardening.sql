-- ============================================================================
-- Migration: 20262701000054_security_audit_wave1_rls_rpc_view_hardening.sql
-- Created: 2026-12-03
-- Description: Security Audit Wave 1 — Remediate Critical #1-#3 & High #4-#9
--   1. Critical #1: Revoke PUBLIC/anon/authenticated EXECUTE on internal AMR
--      helpers (fn_amr_execute_transfer, fn_amr_execute_swap,
--      fn_amr_release_reservation); grant only to service_role.
--   2. Critical #2: Drop obsolete unauthenticated public.resign_plantilla_employee.
--   3. Critical #3: Revoke PUBLIC/anon/authenticated EXECUTE on Edge-Function
--      workforce push/notification RPCs (create_workforce_notification,
--      get_workforce_push_payload, record_push_dispatch_attempt); service_role only.
--   4. High #4: Harden users_profile self-update in trg_enforce_user_hierarchy()
--      and users_profile_update_guarded (block self-tampering of account_id,
--      group_id, scope_type, hrco_global_visibility, auth_user_id, email,
--      archived_at, archived_by).
--   5. High #5: Fix submit_headcount_amendment_request uuid=text[] crash
--      (use get_my_allowed_account_ids()) & block caller p_account_id override;
--      supersedes Web 20262701000015 & Mobile empty stub.
--   6. High #6: Harden rpc_submit_vacancy_closure_request with auth, RBAC,
--      account scope (Encoder respects user_scopes when scoped, global if
--      unscoped), and authoritative actor binding; revoke PUBLIC/anon.
--   7. High #7: Tighten hr_emploc_correction_attachments and storage.objects
--      ('hr-corrections', 'hc-request-documents') RLS to eliminate cross-account
--      Ops read/write/delete while preserving Web & Mobile upload paths.
--   8. High #8: Restore security_invoker = true and revoke anon SELECT on all 6
--      views (vw_vacancy_list, v_workforce_pool_employees,
--      v_workforce_store_temporary_coverage, v_vacancy_deployment_indicators,
--      vw_applicant_funnel, v_coverage_applicant_store_footprint) and fix
--      v_workforce_pool_employees UUID-vs-name predicate.
--   9. High #9: Harden log_import_commit_failure with fn_can_approve_plantilla_import(),
--      pre-commit status constraint, and revoke PUBLIC/anon.
-- ============================================================================

BEGIN;

-- ────────────────────────────────────────────────────────────────────────────
-- 1. CRITICAL #1: Lock down internal AMR execution helpers to service_role
--    (Parent SECURITY DEFINER RPCs owned by postgres remain able to call them)
-- ────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.fn_amr_execute_transfer(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_amr_execute_transfer(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_amr_execute_swap(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_amr_execute_swap(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.fn_amr_release_reservation(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_amr_release_reservation(uuid, text) TO service_role;

-- ────────────────────────────────────────────────────────────────────────────
-- 2. CRITICAL #2: Drop obsolete unauthenticated resign_plantilla_employee RPC
-- ────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.resign_plantilla_employee(text, date, text, text);

-- ────────────────────────────────────────────────────────────────────────────
-- 3. CRITICAL #3: Lock down Edge-Function workforce push & notification RPCs
-- ────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.create_workforce_notification(uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_workforce_notification(uuid, text, text, text, text, text, text)
  TO service_role;

REVOKE ALL ON FUNCTION public.get_workforce_push_payload(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_workforce_push_payload(uuid)
  TO service_role;

REVOKE ALL ON FUNCTION public.record_push_dispatch_attempt(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_push_dispatch_attempt(uuid, uuid, text, text)
  TO service_role;

-- ────────────────────────────────────────────────────────────────────────────
-- 4. HIGH #4: Harden users_profile self-update trigger & UPDATE RLS policy
--    Surgical base: 20262701000006_allow_super_admin_promote_super_admin.sql
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.trg_enforce_user_hierarchy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_actor_level    INT;
  v_target_level   INT;
  v_new_role_level INT;
BEGIN
  -- Allow service-role operations (background jobs, migrations)
  -- auth.uid() is NULL when called via service role key
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_actor_level  := get_my_role_level();
  v_target_level := get_target_role_level(OLD.id);

  -- ── Self-update: strictly block privilege, scope, identity, & archive tampering ──
  IF OLD.auth_user_id = auth.uid() THEN
    IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own role.' USING ERRCODE = '42501';
    END IF;
    IF NEW.role IS DISTINCT FROM OLD.role THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own role.' USING ERRCODE = '42501';
    END IF;
    IF NEW.is_active IS DISTINCT FROM OLD.is_active THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot change your own active status.' USING ERRCODE = '42501';
    END IF;
    IF NEW.account_id IS DISTINCT FROM OLD.account_id
       OR NEW.group_id IS DISTINCT FROM OLD.group_id
       OR NEW.scope_type IS DISTINCT FROM OLD.scope_type
       OR (to_jsonb(NEW)->>'hrco_global_visibility') IS DISTINCT FROM (to_jsonb(OLD)->>'hrco_global_visibility') THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot modify your own scope or visibility.' USING ERRCODE = '42501';
    END IF;
    IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot reassign your own auth_user_id.' USING ERRCODE = '42501';
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email AND COALESCE(v_actor_level, 0) < 100 THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin can change a user email.' USING ERRCODE = '42501';
    END IF;
    IF NEW.archived_at IS DISTINCT FROM OLD.archived_at
       OR NEW.archived_by IS DISTINCT FROM OLD.archived_by THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot modify your own archive status.' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- ── Editing another user: must strictly outrank target (unless Super Admin >= 100) ──
  IF v_actor_level IS NULL OR (v_actor_level < 100 AND v_actor_level <= COALESCE(v_target_level, 0)) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Insufficient role level to modify this user. '
      'Your level: %, Target level: %', v_actor_level, v_target_level;
  END IF;

  -- ── Role change: new role must be strictly below actor level (unless Super Admin >= 100) ─
  IF NEW.role_id IS DISTINCT FROM OLD.role_id THEN
    SELECT r.role_level INTO v_new_role_level
    FROM roles r WHERE r.id = NEW.role_id;

    IF v_new_role_level > v_actor_level OR (v_actor_level < 100 AND v_new_role_level >= v_actor_level) THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot assign a role at or above your own level. '
        'Your level: %, Attempted: %', v_actor_level, v_new_role_level;
    END IF;
  END IF;

  -- ── Email change: Super Admin only ───────────────────────────
  IF NEW.email IS DISTINCT FROM OLD.email THEN
    IF v_actor_level < 100 THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Only Super Admin can change a user email.';
    END IF;
  END IF;

  -- ── Reactivation guard ────────────────────────────────────────
  IF NEW.is_active = true AND OLD.is_active = false THEN
    IF v_actor_level < 100 AND v_actor_level <= COALESCE(v_target_level, 0) THEN
      RAISE EXCEPTION 'PERMISSION_DENIED: Cannot reactivate a user at or above your role level.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP POLICY IF EXISTS "users_profile_update_guarded" ON public.users_profile;
CREATE POLICY "users_profile_update_guarded"
  ON public.users_profile
  AS PERMISSIVE
  FOR UPDATE
  TO authenticated
  USING (((auth_user_id = (SELECT auth.uid())) OR public.can_manage_target_user(id)))
  WITH CHECK (((auth_user_id = (SELECT auth.uid())) OR public.can_manage_target_user(id)));

-- ────────────────────────────────────────────────────────────────────────────
-- 5. HIGH #5: Fix submit_headcount_amendment_request uuid[] scope & p_account_id IDOR
--    Surgical base: 20262701000015_harden_rpc_rls_boundaries.sql
-- ────────────────────────────────────────────────────────────────────────────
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

REVOKE ALL ON FUNCTION public.submit_headcount_amendment_request(text, integer, integer, text, uuid, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_headcount_amendment_request(text, integer, integer, text, uuid, uuid, uuid)
  TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 6. HIGH #6: Harden rpc_submit_vacancy_closure_request (Auth + RBAC + Scope)
--    Surgical base: 20261014193500_fix_vacancy_closure_lifecycle_and_tab_filtering.sql
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.rpc_submit_vacancy_closure_request(
  p_vacancy_vcode text,
  p_reason text,
  p_details text DEFAULT NULL::text,
  p_requested_by text DEFAULT NULL::text,
  p_requested_by_role text DEFAULT 'Ops'::text,
  p_requested_by_user_id uuid DEFAULT NULL::uuid
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_vcode              text := btrim(COALESCE(p_vacancy_vcode, ''));
  v_request_id         uuid;
  v_actor_profile_id   uuid;
  v_actor_name         text;
  v_role_level         integer;
  v_encoder_has_scopes boolean := false;
  v_vacancy            record;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'AUTH_REQUIRED: Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  v_role_level := COALESCE(public.get_my_role_level(), 0);
  v_actor_profile_id := public.get_my_profile_id();

  -- RBAC guard: Super Admin, Head Admin, Ops (OM/HRCO/ATL/TL), Encoder (30), or dynamic override
  IF NOT (
    public.is_super_admin()
    OR public.i_have_full_access()
    OR public.fn_current_user_can('vacancy', 'vacancy', 'close')
    OR public.i_am_ops()
    OR v_role_level = 30
  ) THEN
    RAISE EXCEPTION 'FORBIDDEN: Insufficient permission to request vacancy closure.'
      USING ERRCODE = '42501';
  END IF;

  IF v_vcode = '' THEN
    RAISE EXCEPTION 'Vacancy vcode is required' USING ERRCODE = '22023';
  END IF;

  IF nullif(trim(p_reason), '') IS NULL THEN
    RAISE EXCEPTION 'Closure reason is required' USING ERRCODE = '22023';
  END IF;

  -- Resolve authoritative target vacancy
  SELECT id, vcode, account_id, account
  INTO v_vacancy
  FROM public.vacancies
  WHERE vcode = v_vcode
    AND deleted_at IS NULL
  LIMIT 1;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'VACANCY_NOT_FOUND: Vacancy % does not exist.', v_vcode
      USING ERRCODE = 'P0002';
  END IF;

  -- Account-scope guard:
  --   * Full access (SA/HA): global
  --   * Encoder (level 30): follows user_scopes when scoped; global when unscoped (canBypassAccountScope)
  --   * Ops / other roles: strictly bound to allowed accounts
  IF NOT public.i_have_full_access() THEN
    IF v_role_level = 30 THEN
      SELECT EXISTS (
        SELECT 1
        FROM public.user_scopes us
        WHERE us.user_id = v_actor_profile_id
          AND (us.group_id IS NOT NULL OR us.account_id IS NOT NULL)
      ) INTO v_encoder_has_scopes;
    END IF;

    IF (v_role_level <> 30 OR v_encoder_has_scopes)
       AND NOT (
         (v_vacancy.account_id IS NOT NULL AND v_vacancy.account_id = ANY(public.get_my_allowed_account_ids()))
         OR (v_vacancy.account IS NOT NULL AND v_vacancy.account = ANY(public.get_my_allowed_accounts()))
       ) THEN
      RAISE EXCEPTION 'OUT_OF_SCOPE: You are not authorized to request closure for this account.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  -- T0004: fulfillment guard (Layer 1)
  PERFORM public.fn_assert_vacancy_closeable(v_vcode);

  IF EXISTS (
    SELECT 1 FROM public.vacancy_closure_requests
    WHERE vacancy_vcode = v_vcode
      AND status = 'Pending'
  ) THEN
    RAISE EXCEPTION 'Pending closure request already exists';
  END IF;

  v_actor_name := COALESCE(
    nullif(trim(public.get_my_full_name()), ''),
    nullif(trim(p_requested_by), ''),
    nullif(trim(p_requested_by_role), ''),
    'Ops'
  );

  INSERT INTO public.vacancy_closure_requests (
    vacancy_vcode,
    reason,
    details,
    requested_by,
    requested_by_user_id,
    status,
    encoder_decision
  )
  VALUES (
    v_vcode,
    trim(p_reason),
    nullif(trim(p_details), ''),
    v_actor_name,
    v_actor_profile_id,
    'Pending',
    'Pending'
  )
  RETURNING id INTO v_request_id;

  -- Explicitly update vacancy state & set pending clearance flag
  UPDATE public.vacancies
  SET has_pending_closure = true,
      closure_request_status = 'Pending',
      updated_at = NOW()
  WHERE vcode = v_vcode;

  RETURN v_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.rpc_submit_vacancy_closure_request(text, text, text, text, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_submit_vacancy_closure_request(text, text, text, text, text, uuid)
  TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 7. HIGH #7: Tighten hr_emploc_correction_attachments & Storage Bucket RLS
--    Preserves Web (emploc-docs/{id}/...) & Mobile ({uuid}.{ext}, hc-requests/...)
-- ────────────────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS "correction_attach_insert" ON public.hr_emploc_correction_attachments;
CREATE POLICY "correction_attach_insert"
  ON public.hr_emploc_correction_attachments
  AS PERMISSIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (SELECT public.i_have_full_access() OR public.i_am_hr_dept() OR public.i_am_data_team())
    OR public.can_upload_hr_emploc_docs(hr_emploc_id)
    OR (
      (SELECT public.i_am_ops())
      AND EXISTS (
        SELECT 1
        FROM public.hr_emploc he
        WHERE he.id = hr_emploc_correction_attachments.hr_emploc_id
          AND he.deleted_at IS NULL
          AND (
            he.account = ANY (public.get_my_allowed_accounts())
            OR he.account_id = ANY (public.get_my_allowed_account_ids())
            OR he.hrco_user_id_snapshot = (SELECT public.get_my_profile_id())
          )
      )
    )
  );

DROP POLICY IF EXISTS "correction_attach_read" ON public.hr_emploc_correction_attachments;
CREATE POLICY "correction_attach_read"
  ON public.hr_emploc_correction_attachments
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (
    is_deleted = false
    AND deleted_at IS NULL
    AND (
      (SELECT public.i_have_full_access() OR public.i_am_hr_dept() OR public.i_am_data_team())
      OR public.can_view_hr_emploc_docs(hr_emploc_id)
      OR EXISTS (
        SELECT 1
        FROM public.hr_emploc he
        WHERE he.id = hr_emploc_correction_attachments.hr_emploc_id
          AND he.deleted_at IS NULL
          AND (
            he.account = ANY (public.get_my_allowed_accounts())
            OR he.account_id = ANY (public.get_my_allowed_account_ids())
            OR he.hrco_user_id_snapshot = (SELECT public.get_my_profile_id())
          )
      )
    )
  );

-- Storage bucket: hr-corrections
DROP POLICY IF EXISTS "hr_corrections_select_policy" ON storage.objects;
DROP POLICY IF EXISTS "emploc_docs_storage_select" ON storage.objects;
CREATE POLICY "emploc_docs_storage_select"
  ON storage.objects
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'hr-corrections'
    AND (
      (SELECT public.i_have_full_access() OR public.i_am_hr_dept() OR public.i_am_data_team())
      OR owner = (SELECT auth.uid())
      OR (
        name LIKE 'emploc-docs/%/%'
        AND split_part(name, '/', 2) ~ '^[0-9a-fA-F-]{36}$'
        AND public.can_view_hr_emploc_docs((split_part(name, '/', 2))::uuid)
      )
      OR EXISTS (
        SELECT 1
        FROM public.hr_emploc_correction_attachments ca
        JOIN public.hr_emploc he ON he.id = ca.hr_emploc_id
        WHERE ca.is_deleted = false
          AND ca.deleted_at IS NULL
          AND he.deleted_at IS NULL
          AND (ca.storage_path = name OR ca.storage_path = ('hr-corrections/' || name))
          AND (
            public.can_view_hr_emploc_docs(ca.hr_emploc_id)
            OR he.account = ANY (public.get_my_allowed_accounts())
            OR he.account_id = ANY (public.get_my_allowed_account_ids())
            OR he.hrco_user_id_snapshot = (SELECT public.get_my_profile_id())
          )
      )
    )
  );

DROP POLICY IF EXISTS "emploc_docs_storage_insert" ON storage.objects;
CREATE POLICY "emploc_docs_storage_insert"
  ON storage.objects
  AS PERMISSIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'hr-corrections'
    AND (
      (SELECT public.is_super_admin())
      OR (
        name LIKE 'emploc-docs/%/%'
        AND split_part(name, '/', 2) ~ '^[0-9a-fA-F-]{36}$'
        AND public.can_upload_hr_emploc_docs((split_part(name, '/', 2))::uuid)
      )
    )
  );

DROP POLICY IF EXISTS "hr_corrections_upload_policy" ON storage.objects;
CREATE POLICY "hr_corrections_upload_policy"
  ON storage.objects
  AS PERMISSIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'hr-corrections'
    AND name ~ '^[0-9a-fA-F-]{36}\.[a-zA-Z0-9]{2,5}$'
    AND (SELECT public.i_have_full_access() OR public.i_am_ops() OR public.i_am_hr_dept() OR public.i_am_data_team())
  );

DROP POLICY IF EXISTS "hr_corrections_delete_policy" ON storage.objects;
CREATE POLICY "hr_corrections_delete_policy"
  ON storage.objects
  AS PERMISSIVE
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'hr-corrections'
    AND (
      (SELECT public.i_have_full_access())
      OR owner = (SELECT auth.uid())
    )
  );

-- Storage bucket: hc-request-documents
DROP POLICY IF EXISTS "hc_request_docs_select_policy" ON storage.objects;
CREATE POLICY "hc_request_docs_select_policy"
  ON storage.objects
  AS PERMISSIVE
  FOR SELECT
  TO authenticated
  USING (
    bucket_id = 'hc-request-documents'
    AND (
      (SELECT public.i_have_full_access() OR public.i_am_data_team())
      OR owner = (SELECT auth.uid())
      OR EXISTS (
        SELECT 1
        FROM public.headcount_requests hr
        WHERE (hr.justification_document_path = name OR hr.justification_document_path = ('hc-request-documents/' || name))
          AND (
            hr.account_id = ANY (public.get_my_allowed_account_ids())
            OR hr.account_name_snapshot = ANY (public.get_my_allowed_accounts())
            OR hr.requested_by_user_id = (SELECT public.get_my_profile_id())
          )
      )
    )
  );

DROP POLICY IF EXISTS "hc_request_docs_insert_policy" ON storage.objects;
CREATE POLICY "hc_request_docs_insert_policy"
  ON storage.objects
  AS PERMISSIVE
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'hc-request-documents'
    AND name ~ '^hc-requests/[0-9]+_[0-9a-fA-F]+\.(pdf|doc|docx|png|jpe?g|webp)$'
    AND (SELECT public.i_have_full_access() OR public.i_am_ops() OR public.i_am_data_team())
  );

-- ────────────────────────────────────────────────────────────────────────────
-- 8. HIGH #8: Restore security_invoker = true & Revoke anon SELECT on 6 Views
--    Plus fix v_workforce_pool_employees UUID-vs-name predicate (exact 29 cols)
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW public.v_workforce_pool_employees
WITH (security_invoker = true) AS
SELECT p.id AS employee_id,
    p.employee_no AS employee_number,
    p.employee_name AS full_name,
    p.last_name,
    p.first_name,
    p.middle_name,
    p.account AS home_account,
    p.account_id AS home_account_id,
    p.store_id AS home_store_id,
    wps.id AS pool_slot_id,
    COALESCE(wps.pool_type_id, p.pool_type_id) AS pool_type_id,
    wpt.code AS pool_type_code,
    wpt.name AS pool_type_name,
    wps.group_id AS tagged_group_id,
    g.group_name AS tagged_group_name,
    COALESCE(agg.active_deployment_count, 0::bigint) AS active_deployment_count,
    COALESCE(agg.active_store_count, 0::bigint) AS active_store_count,
    CASE
        WHEN COALESCE(agg.active_deployment_count, 0::bigint) = 0 THEN 'None'::text
        WHEN agg.active_deployment_count >= 1 AND agg.active_deployment_count <= 5 THEN 'Low'::text
        WHEN agg.active_deployment_count >= 6 AND agg.active_deployment_count <= 10 THEN 'Medium'::text
        WHEN agg.active_deployment_count >= 11 AND agg.active_deployment_count <= 20 THEN 'High'::text
        ELSE 'Critical'::text
    END AS deployment_load_indicator,
    CASE
        WHEN p.is_deleted = true OR p.deactivated_at IS NOT NULL OR p.status <> 'Active'::text THEN 'Inactive'::text
        WHEN pend.pending_request_id IS NOT NULL THEN 'Reserved'::text
        WHEN COALESCE(agg.active_deployment_count, 0::bigint) > 0 THEN 'Deployed'::text
        ELSE 'Available'::text
    END AS availability_status,
    wps.group_id IS NULL AS is_global_visible,
    pend.pending_request_id IS NOT NULL AS has_pending_request,
    pend.pending_request_id,
    pend.pending_requested_account,
    pend.pending_requested_store,
    p.status AS employee_status,
    p.date_hired,
    p."position",
    p.deployment_type AS home_deployment_type,
    COALESCE(lt.has_longterm, false) AS needs_review
   FROM public.plantilla p
     LEFT JOIN public.workforce_pool_slots wps ON wps.deleted_at IS NULL AND (wps.occupant_employee_id = p.id OR wps.occupant_employee_id IS NULL AND wps.vcode = p.vcode AND NOT (EXISTS ( SELECT 1
           FROM public.workforce_pool_slots wps2
          WHERE wps2.vcode = p.vcode AND wps2.occupant_employee_id = p.id AND wps2.deleted_at IS NULL)))
     JOIN public.workforce_pool_types wpt ON wpt.id = COALESCE(wps.pool_type_id, p.pool_type_id) AND wpt.is_active = true
     LEFT JOIN public.groups g ON g.id = wps.group_id
     LEFT JOIN ( SELECT workforce_assignments.employee_id,
            count(*) FILTER (WHERE (workforce_assignments.status = ANY (ARRAY['Active'::text, 'Approved'::text])) AND workforce_assignments.deleted_at IS NULL) AS active_deployment_count,
            count(DISTINCT workforce_assignments.assigned_store_id) FILTER (WHERE (workforce_assignments.status = ANY (ARRAY['Active'::text, 'Approved'::text])) AND workforce_assignments.deleted_at IS NULL) AS active_store_count
           FROM public.workforce_assignments
          GROUP BY workforce_assignments.employee_id) agg ON agg.employee_id = p.id
     LEFT JOIN ( SELECT DISTINCT workforce_assignments.employee_id,
            true AS has_longterm
           FROM public.workforce_assignments
          WHERE (workforce_assignments.status = ANY (ARRAY['Active'::text, 'Approved'::text])) AND workforce_assignments.start_date <= (CURRENT_DATE - '30 days'::interval) AND workforce_assignments.deleted_at IS NULL) lt ON lt.employee_id = p.id
     LEFT JOIN ( SELECT war.employee_id,
            war.id AS pending_request_id,
            a.account_name AS pending_requested_account,
            s.store_name AS pending_requested_store
           FROM public.workforce_assignment_requests war
             LEFT JOIN public.accounts a ON a.id = war.requested_account_id
             LEFT JOIN public.stores s ON s.id = war.requested_store_id
          WHERE war.status = 'Pending'::text) pend ON pend.employee_id = p.id
  WHERE p.is_deleted = false
    AND p.is_pool_employee = true
    AND p.deactivated_at IS NULL
    AND (p.is_archived = false OR p.is_archived IS NULL)
    AND (
      public.get_my_role_level() = ANY (ARRAY[100, 90, 30])
      OR public.i_have_full_access()
      OR (auth.uid() IS NOT NULL AND wps.group_id IS NULL)
      OR EXISTS (
        SELECT 1
        FROM public.accounts a
        WHERE a.group_id = wps.group_id
          AND (
            a.id = ANY (public.get_my_allowed_account_ids())
            OR a.account_name = ANY (public.get_my_allowed_accounts())
          )
      )
    );

ALTER VIEW public.vw_vacancy_list                      SET (security_invoker = true);
ALTER VIEW public.v_workforce_pool_employees           SET (security_invoker = true);
ALTER VIEW public.v_workforce_store_temporary_coverage SET (security_invoker = true);
ALTER VIEW public.v_vacancy_deployment_indicators      SET (security_invoker = true);
ALTER VIEW public.vw_applicant_funnel                  SET (security_invoker = true);
ALTER VIEW public.v_coverage_applicant_store_footprint SET (security_invoker = true);

REVOKE SELECT ON public.v_workforce_pool_employees           FROM PUBLIC, anon;
REVOKE SELECT ON public.vw_vacancy_list                      FROM PUBLIC, anon;
REVOKE SELECT ON public.v_workforce_store_temporary_coverage FROM PUBLIC, anon;
REVOKE SELECT ON public.v_vacancy_deployment_indicators      FROM PUBLIC, anon;
REVOKE SELECT ON public.vw_applicant_funnel                  FROM PUBLIC, anon;
REVOKE SELECT ON public.v_coverage_applicant_store_footprint FROM PUBLIC, anon;

GRANT SELECT ON public.v_workforce_pool_employees           TO authenticated, service_role;
GRANT SELECT ON public.vw_vacancy_list                      TO authenticated, service_role;
GRANT SELECT ON public.v_workforce_store_temporary_coverage TO authenticated, service_role;
GRANT SELECT ON public.v_vacancy_deployment_indicators      TO authenticated, service_role;
GRANT SELECT ON public.vw_applicant_funnel                  TO authenticated, service_role;
GRANT SELECT ON public.v_coverage_applicant_store_footprint TO authenticated, service_role;

-- ────────────────────────────────────────────────────────────────────────────
-- 9. HIGH #9: Harden log_import_commit_failure (RBAC + Status Guard + Revoke)
--    Surgical base: 20260709073000_add_log_import_commit_failure_rpc.sql
-- ────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.log_import_commit_failure(
  p_batch_id uuid,
  p_error_detail text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL OR NOT public.fn_can_approve_plantilla_import() THEN
    RAISE EXCEPTION 'FORBIDDEN: Only Head Admin or Super Admin may log import commit failures.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE public.plantilla_import_batches
     SET status = 'commit_failed',
         commit_error_detail = left(COALESCE(p_error_detail, ''), 4000),
         updated_at = now()
   WHERE id = p_batch_id
     AND status IN ('pending_approval', 'commit_failed');
END;
$function$;

REVOKE ALL ON FUNCTION public.log_import_commit_failure(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.log_import_commit_failure(uuid, text) TO authenticated;

COMMIT;
