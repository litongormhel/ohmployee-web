-- ============================================================================
-- Migration: 20262701000057_security_audit_wave5_medium_rpc_scopes_and_atomic_flows.sql
-- Purpose:   Security Audit Wave 5 — Medium M1, M2, and M9 Hardening:
--            1. M1: Cross-account read guards + REVOKE PUBLIC/anon on
--               get_plantilla_unassigned_hrco_count,
--               get_plantilla_needs_hrco_employees, and
--               get_account_positions_detailed.
--            2. M2: Account-scope & role guards on manage_account_position,
--               approve_pool_vacancy_request, reject_pool_vacancy_request,
--               execute_hc_reduction, process_position_request,
--               submit_position_request, get_user_drilldown, and
--               sweep_orphan_emploc_storage_objects.
--            3. M9: Deduplicate open possible_ghost_employees + unique partial
--               index; add atomic SECURITY DEFINER RPCs approve_mika_import,
--               rollback_mika_import, reject_mika_import, and absorb_employees
--               with FOR UPDATE locks; allow 'Rolled Back' in
--               mika_import_logs_status_check.
-- Parity:    Mirrored byte-identically across ohmployee-web and OHMployee.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. M1 — Cross-Account Read Guards & Explicit ACLs
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_plantilla_unassigned_hrco_count(p_account_id uuid)
RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_has_hrco   boolean;
  v_count      integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Account ID is required' USING ERRCODE = '22023';
  END IF;

  IF NOT (public.i_have_full_access() OR p_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Access denied: account out of scope' USING ERRCODE = '42501';
  END IF;

  -- Check if account already has an assigned HRCO
  SELECT (a.hrco_user_id IS NOT NULL)
    INTO v_has_hrco
    FROM public.accounts a
   WHERE a.id = p_account_id;

  IF COALESCE(v_has_hrco, false) THEN
    RETURN 0;
  END IF;

  -- If account has no HRCO, all active employees under this account need an HRCO
  SELECT count(*)::int
    INTO v_count
    FROM public.plantilla p
   WHERE p.account_id = p_account_id
     AND p.is_deleted = false
     AND COALESCE(p.is_archived, false) = false
     AND (p.deactivated_visible_until IS NULL OR p.deactivated_visible_until > now())
     AND (p.inactive_visible_until IS NULL OR p.inactive_visible_until > now())
     AND p.status IN ('Active', 'For Deactivation', 'On Leave');

  RETURN COALESCE(v_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.get_plantilla_unassigned_hrco_count(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_plantilla_unassigned_hrco_count(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_plantilla_needs_hrco_employees(p_account_id uuid)
RETURNS TABLE(
  id uuid,
  employee_name text,
  employee_no text,
  emploc_no text,
  vcode text,
  account text,
  store_name text,
  position_name text,
  status text,
  deployment_type text,
  schedule text,
  day_off text,
  area_city text,
  area_province text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_has_hrco boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Account ID is required' USING ERRCODE = '22023';
  END IF;

  IF NOT (public.i_have_full_access() OR p_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Access denied: account out of scope' USING ERRCODE = '42501';
  END IF;

  -- If the account already has an assigned HRCO, no employees need an HRCO
  SELECT (a.hrco_user_id IS NOT NULL)
    INTO v_has_hrco
    FROM public.accounts a
   WHERE a.id = p_account_id;

  IF COALESCE(v_has_hrco, false) THEN
    RETURN;
  END IF;

  -- If account has no HRCO, all active employees under this account need HRCO
  RETURN QUERY
  SELECT
    p.id,
    p.employee_name,
    p.employee_no,
    p.emploc_no,
    p.vcode,
    p.account,
    p.store_name,
    p.position::text AS position_name,
    p.status,
    p.deployment_type,
    p.schedule,
    p.dayoff AS day_off,
    s.area_city::text,
    COALESCE(s.area_province, s.province)::text AS area_province
  FROM public.plantilla p
  LEFT JOIN public.stores s ON s.id = p.store_id
  WHERE p.account_id = p_account_id
    AND p.is_deleted = false
    AND COALESCE(p.is_archived, false) = false
    AND (p.deactivated_visible_until IS NULL OR p.deactivated_visible_until > now())
    AND (p.inactive_visible_until IS NULL OR p.inactive_visible_until > now())
    AND p.status IN ('Active', 'For Deactivation', 'On Leave')
  ORDER BY p.employee_name;
END;
$$;

REVOKE ALL ON FUNCTION public.get_plantilla_needs_hrco_employees(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_plantilla_needs_hrco_employees(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_account_positions_detailed(p_account_id uuid)
RETURNS TABLE(
  position_id uuid,
  position_name text,
  position_code text,
  is_active boolean,
  mapped_at timestamp with time zone,
  active_employee_count bigint,
  open_vacancy_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Account ID is required' USING ERRCODE = '22023';
  END IF;

  IF NOT (public.i_have_full_access() OR p_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Access denied: account out of scope' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    p.id AS position_id,
    p.position_name,
    p.position_code,
    COALESCE(ap.is_active, true) AS is_active,
    ap.created_at AS mapped_at,
    (
      SELECT count(*)
      FROM public.plantilla pl
      WHERE pl.account_id = p_account_id
        AND (pl.position_id = p.id OR LOWER(TRIM(pl.position)) = LOWER(TRIM(p.position_name)))
        AND pl.status NOT IN ('Inactive', 'Deactivated')
    ) AS active_employee_count,
    (
      SELECT count(*)
      FROM public.vacancies v
      WHERE v.account_id = p_account_id
        AND (v.position_id = p.id OR LOWER(TRIM(v.position)) = LOWER(TRIM(p.position_name)))
        AND v.status = 'Open'
        AND v.is_archived = false
    ) AS open_vacancy_count
  FROM public.account_positions ap
  JOIN public.positions p ON p.id = ap.position_id
  WHERE ap.account_id = p_account_id
  ORDER BY p.position_name ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_account_positions_detailed(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_account_positions_detailed(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. M2 — Unscoped Mutations & Reads Hardening
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.manage_account_position(
  p_action text,
  p_account_id uuid,
  p_position_id uuid DEFAULT NULL,
  p_position_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $function$
DECLARE
  v_role_level int;
  v_account_name text;
  v_pos_id uuid;
  v_pos_name text;
  v_formatted_name text;
  v_active_pl_count bigint;
  v_open_vac_count bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  -- RBAC Gate: Only Data Team and Super Admin (Encoder 30, Head Admin 90, Super Admin 100)
  v_role_level := COALESCE(public.get_my_role_level(), 0);
  IF v_role_level NOT IN (100, 90, 30) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Only Data Team (Encoder, Head Admin, Super Admin) can manage account positions. Current level: %', v_role_level USING ERRCODE = '42501';
  END IF;

  -- Validate Account
  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'INVALID_ARGUMENT: p_account_id is required.';
  END IF;

  IF NOT (public.i_have_full_access() OR p_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'PERMISSION_DENIED: Account % is outside your allowed scope.', p_account_id USING ERRCODE = '42501';
  END IF;

  SELECT account_name INTO v_account_name
  FROM public.accounts
  WHERE id = p_account_id;

  IF v_account_name IS NULL THEN
    RAISE EXCEPTION 'NOT_FOUND: Account with id % does not exist.', p_account_id;
  END IF;

  -- Action 1: LINK an existing master position to the account
  IF p_action = 'link' THEN
    IF p_position_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_ARGUMENT: p_position_id is required for action "link".';
    END IF;

    SELECT id, position_name INTO v_pos_id, v_pos_name
    FROM public.positions
    WHERE id = p_position_id;

    IF v_pos_id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Position with id % does not exist.', p_position_id;
    END IF;

    INSERT INTO public.account_positions (account_id, position_id, is_active, updated_at)
    VALUES (p_account_id, v_pos_id, true, now())
    ON CONFLICT (account_id, position_id)
    DO UPDATE SET is_active = true, updated_at = now();

    -- Audit log
    BEGIN
      PERFORM public.log_audit_event(
        'account_positions',
        'LINK',
        v_pos_id,
        NULL,
        jsonb_build_object(
          'account_id', p_account_id,
          'account_name', v_account_name,
          'position_id', v_pos_id,
          'position_name', v_pos_name
        )
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'action', 'link',
      'account_id', p_account_id,
      'account_name', v_account_name,
      'position_id', v_pos_id,
      'position_name', v_pos_name,
      'message', format('Position "%s" successfully linked to account "%s".', v_pos_name, v_account_name)
    );

  -- Action 2: CREATE a new master position (properly formatted) and LINK to account
  ELSIF p_action = 'create_and_link' THEN
    IF p_position_name IS NULL OR length(trim(p_position_name)) < 2 THEN
      RAISE EXCEPTION 'INVALID_ARGUMENT: p_position_name must be at least 2 characters.';
    END IF;

    -- Apply canonical Title Case and 2-3 letter acronym uppercase rule
    v_formatted_name := public.fn_format_position_title(trim(p_position_name));

    -- Check if position already exists in master catalog
    SELECT id, position_name INTO v_pos_id, v_pos_name
    FROM public.positions
    WHERE lower(trim(position_name)) = lower(trim(v_formatted_name))
    LIMIT 1;

    IF v_pos_id IS NULL THEN
      -- Create new master position
      INSERT INTO public.positions (position_name, is_active)
      VALUES (v_formatted_name, true)
      RETURNING id, position_name INTO v_pos_id, v_pos_name;

      BEGIN
        PERFORM public.log_audit_event(
          'positions',
          'INSERT',
          v_pos_id,
          NULL,
          jsonb_build_object('position_name', v_pos_name)
        );
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;

    -- Link to account
    INSERT INTO public.account_positions (account_id, position_id, is_active, updated_at)
    VALUES (p_account_id, v_pos_id, true, now())
    ON CONFLICT (account_id, position_id)
    DO UPDATE SET is_active = true, updated_at = now();

    -- Audit log
    BEGIN
      PERFORM public.log_audit_event(
        'account_positions',
        'LINK',
        v_pos_id,
        NULL,
        jsonb_build_object(
          'account_id', p_account_id,
          'account_name', v_account_name,
          'position_id', v_pos_id,
          'position_name', v_pos_name
        )
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'action', 'create_and_link',
      'account_id', p_account_id,
      'account_name', v_account_name,
      'position_id', v_pos_id,
      'position_name', v_pos_name,
      'message', format('Position "%s" created and linked to account "%s".', v_pos_name, v_account_name)
    );

  -- Action 3: UNLINK a position from the account (with in-use protection)
  ELSIF p_action = 'unlink' THEN
    IF p_position_id IS NULL THEN
      RAISE EXCEPTION 'INVALID_ARGUMENT: p_position_id is required for action "unlink".';
    END IF;

    SELECT id, position_name INTO v_pos_id, v_pos_name
    FROM public.positions
    WHERE id = p_position_id;

    IF v_pos_id IS NULL THEN
      RAISE EXCEPTION 'NOT_FOUND: Position with id % does not exist.', p_position_id;
    END IF;

    -- Check active employee count
    SELECT count(*) INTO v_active_pl_count
    FROM public.plantilla pl
    WHERE pl.account_id = p_account_id
      AND (pl.position_id = v_pos_id OR lower(trim(pl.position)) = lower(trim(v_pos_name)))
      AND pl.status NOT IN ('Inactive', 'Deactivated');

    -- Check open vacancy count
    SELECT count(*) INTO v_open_vac_count
    FROM public.vacancies v
    WHERE v.account_id = p_account_id
      AND (v.position_id = v_pos_id OR lower(trim(v.position)) = lower(trim(v_pos_name)))
      AND v.status = 'Open'
      AND v.is_archived = false;

    IF (v_active_pl_count + v_open_vac_count) > 0 THEN
      RAISE EXCEPTION 'CANNOT_UNLINK: Position "%" cannot be unlinked from account "%" because % active employee(s) and % open vacancy(ies) are currently assigned to it.',
        v_pos_name, v_account_name, v_active_pl_count, v_open_vac_count;
    END IF;

    -- Safe to delete the link
    DELETE FROM public.account_positions
    WHERE account_id = p_account_id AND position_id = v_pos_id;

    -- Audit log
    BEGIN
      PERFORM public.log_audit_event(
        'account_positions',
        'UNLINK',
        v_pos_id,
        jsonb_build_object(
          'account_id', p_account_id,
          'account_name', v_account_name,
          'position_id', v_pos_id,
          'position_name', v_pos_name
        ),
        NULL
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RETURN jsonb_build_object(
      'success', true,
      'action', 'unlink',
      'account_id', p_account_id,
      'account_name', v_account_name,
      'position_id', v_pos_id,
      'position_name', v_pos_name,
      'message', format('Position "%s" unlinked from account "%s".', v_pos_name, v_account_name)
    );

  ELSE
    RAISE EXCEPTION 'INVALID_ACTION: Unknown action "%". Valid actions: link, create_and_link, unlink.', p_action;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION public.manage_account_position(text, uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.manage_account_position(text, uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.approve_pool_vacancy_request(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_role_level     int;
  v_caller_id      uuid;
  v_caller_name    text;
  v_req            public.workforce_pool_requests%ROWTYPE;
  v_pool_type_code text;
  v_moses_hq_id    uuid;
  v_vcode          text;
  v_vacancy_id     uuid;
  v_req_group_id   uuid;
  v_req_group_name text;
  i                int;
BEGIN
  v_role_level := public.get_my_role_level();
  IF v_role_level IS NULL OR v_role_level NOT IN (100, 90, 30) THEN
    RAISE EXCEPTION 'Unauthorized: approve_pool_vacancy_request requires Data Team/Admin access' USING ERRCODE = '42501';
  END IF;

  v_caller_id   := auth.uid();
  v_caller_name := public.get_my_full_name();

  SELECT * INTO v_req
  FROM public.workforce_pool_requests
  WHERE id = p_request_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pool request not found: %', p_request_id;
  END IF;

  IF NOT (public.i_have_full_access() OR v_req.requesting_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Unauthorized: requesting account is outside your allowed scope' USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request is already processed: status is %', v_req.status;
  END IF;

  SELECT code INTO v_pool_type_code
  FROM public.workforce_pool_types
  WHERE id = v_req.pool_type_id;

  SELECT id INTO v_moses_hq_id
  FROM public.accounts
  WHERE is_pool_account = true AND is_active = true
  LIMIT 1;

  -- Resolve group from the requesting account.
  SELECT a.group_id, g.group_name
  INTO   v_req_group_id, v_req_group_name
  FROM   public.accounts a
  LEFT   JOIN public.groups g ON g.id = a.group_id
  WHERE  a.id = v_req.requesting_account_id AND a.is_active = true;

  v_vcode := public.generate_pool_vcode(v_pool_type_code);

  -- province/area_city come from the original request so the vacancy card
  -- displays the province/city the OM selected, not a fallback account name.
  INSERT INTO public.vacancies (
    vcode, account, account_id, group_id,
    position, position_id, store_id,
    status, vacant_date, required_headcount, source,
    is_pool_vacancy, pool_type_id, home_account_id,
    affects_required_hc, affects_mfr, pool_request_id,
    created_by, is_ops_request,
    province, area_city
  ) VALUES (
    v_vcode, v_req.requesting_account, v_req.requesting_account_id, v_req_group_id,
    v_req.position_name, v_req.position_id, v_req.requesting_store_id,
    'Open', now(), v_req.headcount_needed, 'pool',
    true, v_req.pool_type_id, v_moses_hq_id,
    false, false, v_req.id,
    v_req.created_by::uuid, true,
    v_req.requested_province, v_req.requested_city
  ) RETURNING id INTO v_vacancy_id;

  FOR i IN 1..v_req.headcount_needed LOOP
    INSERT INTO public.workforce_pool_slots (
      vcode, pool_type_id, vacancy_id,
      status, account, account_id, group_id, created_by
    ) VALUES (
      v_vcode, v_req.pool_type_id, v_vacancy_id,
      'open', v_req.requesting_account, v_req.requesting_account_id,
      v_req_group_id, v_req.created_by::uuid
    );
  END LOOP;

  INSERT INTO public.workforce_pool_request_items (
    request_id, vacancy_id, vcode, position_id, status
  ) VALUES (
    v_req.id, v_vacancy_id, v_vcode, v_req.position_id, 'open'
  );

  UPDATE public.workforce_pool_requests
  SET status                   = 'approved',
      approved_by              = v_caller_name,
      approved_at              = now(),
      updated_by               = v_caller_id::text,
      updated_at               = now(),
      operational_account_id   = COALESCE(operational_account_id,
                                   CASE WHEN is_ops_request
                                        THEN v_req.requesting_account_id
                                        ELSE NULL END),
      operational_account_name = COALESCE(operational_account_name,
                                   CASE WHEN is_ops_request
                                        THEN v_req.requesting_account
                                        ELSE NULL END),
      operational_group_id     = COALESCE(operational_group_id,
                                   CASE WHEN is_ops_request
                                        THEN v_req_group_id
                                        ELSE NULL END),
      operational_group_name   = COALESCE(operational_group_name,
                                   CASE WHEN is_ops_request
                                        THEN v_req_group_name
                                        ELSE NULL END)
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'success',           true,
    'pool_request_id',   p_request_id,
    'headcount_created', v_req.headcount_needed,
    'vcodes',            ARRAY[v_vcode],
    'vacancy_ids',       ARRAY[v_vacancy_id]
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_pool_vacancy_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_pool_vacancy_request(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.reject_pool_vacancy_request(p_request_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  v_role_level            int;
  v_caller_id             uuid;
  v_caller_name           text;
  v_status                text;
  v_req_account_id        uuid;
BEGIN
  v_role_level := public.get_my_role_level();
  IF v_role_level IS NULL OR v_role_level NOT IN (100, 90, 30) THEN
    RAISE EXCEPTION 'Unauthorized: reject_pool_vacancy_request requires Data Team/Admin access (SA/HA/Encoder)' USING ERRCODE = '42501';
  END IF;

  v_caller_id   := auth.uid();
  v_caller_name := public.get_my_full_name();

  SELECT status, requesting_account_id
  INTO v_status, v_req_account_id
  FROM public.workforce_pool_requests
  WHERE id = p_request_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found';
  END IF;

  IF NOT (public.i_have_full_access() OR v_req_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Unauthorized: requesting account is outside your allowed scope' USING ERRCODE = '42501';
  END IF;

  IF v_status <> 'pending' THEN
    RAISE EXCEPTION 'Request is already processed: status is %', v_status;
  END IF;

  UPDATE public.workforce_pool_requests
  SET status = 'rejected',
      rejected_by = v_caller_name,
      rejected_at = now(),
      rejection_reason = p_reason,
      updated_by = v_caller_id::text,
      updated_at = now()
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'success', true,
    'pool_request_id', p_request_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_pool_vacancy_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_pool_vacancy_request(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.execute_hc_reduction(p_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_role          text    := public.get_my_role();
  v_caller_id     uuid    := public.get_current_profile_id();
  v_req           public.headcount_requests%ROWTYPE;
  v_reduction     integer;
  v_active_count  integer;
  v_open_count    integer;
  v_slot_ids      uuid[];
  v_slot_id       uuid;
  v_legacy_vcode  text;
BEGIN
  -- RBAC: Data Team and full-access roles (mirrors create_plantilla_slot_from_request)
  IF v_role NOT IN ('Encoder', 'Head Admin', 'Super Admin') THEN
    RETURN jsonb_build_object(
      'ok',   false,
      'error','forbidden',
      'hint', 'requires Encoder, Head Admin, or Super Admin'
    );
  END IF;

  SELECT * INTO v_req
  FROM public.headcount_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF v_req.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'request_not_found');
  END IF;

  IF NOT (public.i_have_full_access() OR v_req.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RETURN jsonb_build_object(
      'ok',   false,
      'error','forbidden',
      'hint', 'account is outside caller allowed scope'
    );
  END IF;

  IF lower(coalesce(v_req.request_type, '')) <> 'hc reduction' THEN
    RETURN jsonb_build_object(
      'ok',    false,
      'error', 'not_an_hc_reduction',
      'hint',  'This RPC only processes HC Reduction request types'
    );
  END IF;

  IF v_req.status <> 'approved_pending_vcode' THEN
    RETURN jsonb_build_object(
      'ok',      false,
      'error',   'request_not_in_approved_state',
      'current', v_req.status,
      'expected','approved_pending_vcode'
    );
  END IF;

  -- Roving reduction not supported (coverage_slots are a separate subsystem)
  IF lower(coalesce(v_req.workforce_type, 'stationary')) = 'roving' THEN
    RETURN jsonb_build_object(
      'ok',    false,
      'error', 'roving_reduction_not_supported',
      'hint',  'HC Reduction is only supported for stationary requests'
    );
  END IF;

  v_reduction := COALESCE(v_req.headcount_needed, 1);

  IF v_reduction < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_reduction_quantity');
  END IF;

  -- Count all active slots for this account+store
  -- Active = all slots that are NOT 'hc_reduced' or 'closed'
  SELECT COUNT(*) INTO v_active_count
  FROM public.plantilla_slots
  WHERE account_id = v_req.account_id
    AND (
      (v_req.store_id IS NOT NULL AND store_id = v_req.store_id)
      OR
      (v_req.store_id IS NULL AND store_id IS NULL)
    )
    AND slot_status NOT IN ('hc_reduced', 'closed');

  -- Minimum HC protection: result must be >= 1
  IF (v_active_count - v_reduction) < 1 THEN
    RETURN jsonb_build_object(
      'ok',              false,
      'error',           'minimum_hc_violation',
      'message',         'HC Reduction is not allowed. Stores must maintain a minimum required headcount of 1.',
      'current_active',  v_active_count,
      'requested_reduction', v_reduction
    );
  END IF;

  -- Count only open (vacant) slots — these are the ONLY reducible slots
  SELECT COUNT(*) INTO v_open_count
  FROM public.plantilla_slots
  WHERE account_id = v_req.account_id
    AND (
      (v_req.store_id IS NOT NULL AND store_id = v_req.store_id)
      OR
      (v_req.store_id IS NULL AND store_id IS NULL)
    )
    AND slot_status = 'open';

  -- Guard: cannot reduce more than available open slots
  IF v_open_count < v_reduction THEN
    RETURN jsonb_build_object(
      'ok',              false,
      'error',           'insufficient_reducible_slots',
      'message',         'Requested reduction exceeds available vacant slots.',
      'open_slots',      v_open_count,
      'requested_reduction', v_reduction
    );
  END IF;

  -- Select newest eligible open slots (created_at DESC, LIMIT = reduction count)
  SELECT ARRAY(
    SELECT id
    FROM public.plantilla_slots
    WHERE account_id = v_req.account_id
      AND (
        (v_req.store_id IS NOT NULL AND store_id = v_req.store_id)
        OR
        (v_req.store_id IS NULL AND store_id IS NULL)
      )
      AND slot_status = 'open'
    ORDER BY created_at DESC
    LIMIT v_reduction
    FOR UPDATE
  ) INTO v_slot_ids;

  -- Mark each slot as hc_reduced and close its linked vacancy if any
  FOREACH v_slot_id IN ARRAY v_slot_ids LOOP
    -- Get legacy_vcode before updating slot
    SELECT legacy_vcode INTO v_legacy_vcode
    FROM public.plantilla_slots
    WHERE id = v_slot_id;

    -- Transition slot via authoritative helper
    PERFORM public.fn_set_slot_status(
      v_slot_id,
      'hc_reduced',
      'HC_REDUCTION',
      v_caller_id,
      format('HC Reduction of %s applied from request %s', v_reduction, p_request_id)
    );

    -- Soft-delete linked vacancy if it is still Open
    IF v_legacy_vcode IS NOT NULL THEN
      UPDATE public.vacancies
      SET deleted_at = NOW(),
          updated_by = v_caller_id
      WHERE vcode = v_legacy_vcode
        AND status = 'Open'
        AND deleted_at IS NULL;
    END IF;
  END LOOP;

  -- Mark request as completed (no vcode created for reductions)
  UPDATE public.headcount_requests
  SET status                  = 'completed',
      vacancy_created         = false,
      slot_created_by_user_id = v_caller_id,
      slot_created_at         = NOW(),
      created_vcode           = NULL,
      created_vcodes          = ARRAY[]::text[]
  WHERE id = p_request_id;

  RETURN jsonb_build_object(
    'ok',           true,
    'request_id',   p_request_id,
    'slots_reduced', v_reduction,
    'slot_ids',     v_slot_ids
  );
END;
$$;

REVOKE ALL ON FUNCTION public.execute_hc_reduction(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.execute_hc_reduction(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.process_position_request(
  p_request_id uuid,
  p_action text,
  p_linked_position_id uuid DEFAULT NULL,
  p_rejection_reason text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_req public.account_position_requests%ROWTYPE;
  v_role_level int;
  v_pos_id uuid := p_linked_position_id;
  v_formatted_title text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_role_level := COALESCE(public.get_my_role_level(), 0);
  IF v_role_level NOT IN (100, 90, 30) THEN
    RAISE EXCEPTION 'Only Data Team (Super Admin, Head Admin, Encoder) can process position requests' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM public.account_position_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Position request not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT (public.i_have_full_access() OR v_req.account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Access denied: account out of scope' USING ERRCODE = '42501';
  END IF;

  IF v_req.status <> 'Pending' THEN
    RAISE EXCEPTION 'Position request is already %', v_req.status USING ERRCODE = '22023';
  END IF;

  IF p_action = 'reject' THEN
    UPDATE public.account_position_requests
    SET status = 'Rejected',
        processed_by = auth.uid(),
        processed_at = now(),
        rejection_reason = NULLIF(trim(COALESCE(p_rejection_reason, '')), '')
    WHERE id = p_request_id;
    RETURN NULL;
  ELSIF p_action IN ('link_existing', 'create_and_link') THEN
    IF p_action = 'create_and_link' THEN
      v_formatted_title := public.fn_format_position_title(v_req.requested_position_name);
      INSERT INTO public.positions (title, is_active)
      VALUES (v_formatted_title, true)
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_pos_id;

      IF v_pos_id IS NULL THEN
        SELECT id INTO v_pos_id
        FROM public.positions
        WHERE lower(title) = lower(v_formatted_title)
        LIMIT 1;
      END IF;
    END IF;

    IF v_pos_id IS NULL THEN
      RAISE EXCEPTION 'Target position ID could not be resolved' USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.account_positions (account_id, position_id)
    VALUES (v_req.account_id, v_pos_id)
    ON CONFLICT DO NOTHING;

    UPDATE public.account_position_requests
    SET status = 'Approved',
        linked_position_id = v_pos_id,
        processed_by = auth.uid(),
        processed_at = now()
    WHERE id = p_request_id;

    RETURN v_pos_id;
  ELSE
    RAISE EXCEPTION 'Invalid action: %', p_action USING ERRCODE = '22023';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.process_position_request(uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.process_position_request(uuid, text, uuid, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_position_request(
  p_account_id uuid,
  p_requested_position_name text,
  p_justification text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
  v_pos_name text := trim(COALESCE(p_requested_position_name, ''));
  v_just text := trim(COALESCE(p_justification, ''));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF COALESCE(public.get_my_role_level(), 0) < 30 OR COALESCE(public.get_my_role(), '') = 'Viewer' THEN
    RAISE EXCEPTION 'Insufficient role permissions to submit position requests' USING ERRCODE = '42501';
  END IF;

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Account ID is required' USING ERRCODE = '22023';
  END IF;

  IF NOT (public.i_have_full_access() OR p_account_id = ANY(public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'Access denied: account out of scope' USING ERRCODE = '42501';
  END IF;

  IF length(v_pos_name) < 2 THEN
    RAISE EXCEPTION 'Position name must be at least 2 characters' USING ERRCODE = '22023';
  END IF;

  IF length(v_just) < 10 THEN
    RAISE EXCEPTION 'Justification must be at least 10 characters' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.account_position_requests (
    account_id,
    requested_position_name,
    justification,
    status,
    requested_by
  ) VALUES (
    p_account_id,
    v_pos_name,
    v_just,
    'Pending',
    auth.uid()
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_position_request(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_position_request(uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_user_drilldown(p_target_profile_id uuid)
 RETURNS TABLE(section text, record_id uuid, label text, status text, age_days integer, account_name text, store_name text, extra_info text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_caller_role text;
  v_target_auth uuid;
  v_allowed_ids uuid[];
  v_allowed_names text[];
  v_full_access boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_caller_role := public.get_current_user_role();

  IF v_caller_role NOT IN ('Super Admin', 'Head Admin', 'Operations Manager') THEN
    RAISE EXCEPTION 'Access denied' USING ERRCODE = '42501';
  END IF;

  v_full_access := public.i_have_full_access();

  SELECT auth_user_id INTO v_target_auth
  FROM public.users_profile
  WHERE id = p_target_profile_id;

  IF NOT v_full_access THEN
    v_allowed_ids := COALESCE(public.get_my_allowed_account_ids(), ARRAY[]::uuid[]);

    IF NOT EXISTS (
      SELECT 1
      FROM public.users_profile up
      LEFT JOIN public.user_scopes us ON us.user_id = up.id
      LEFT JOIN public.accounts ga
        ON ga.group_id = COALESCE(us.group_id, up.group_id)
       AND ga.is_active = true
      WHERE up.id = p_target_profile_id
        AND (
          us.account_id = ANY(v_allowed_ids)
          OR up.account_id = ANY(v_allowed_ids)
          OR ga.id = ANY(v_allowed_ids)
        )
    ) THEN
      RAISE EXCEPTION 'Access denied: target user out of scope' USING ERRCODE = '42501';
    END IF;

    SELECT COALESCE(array_agg(a.account_name), ARRAY[]::text[])
      INTO v_allowed_names
      FROM public.accounts a
     WHERE a.id = ANY(v_allowed_ids);
  END IF;

  RETURN QUERY
  SELECT
    'Vacancy'::text,
    v.id,
    v.position || ' (' || v.vcode || ')',
    v.status,
    EXTRACT(DAY FROM now() - v.created_at)::int,
    v.account,
    v.store_name,
    'Required: ' || v.required_headcount::text
  FROM public.vacancies v
  WHERE (v.is_archived IS NULL OR v.is_archived = false)
    AND (v.hrco_user_id = v_target_auth OR v.atl_user_id = v_target_auth OR v.om_user_id = v_target_auth)
    AND (v_full_access OR v.account_id = ANY(v_allowed_ids))

  UNION ALL

  SELECT
    'HR Emploc'::text,
    he.id,
    he.applicant_name,
    he.status,
    EXTRACT(DAY FROM now() - he.created_at)::int,
    he.account,
    he.store_name,
    'Hired: ' || COALESCE(he.hired_date::text, 'N/A')
  FROM public.hr_emploc he
  WHERE he.status != 'Moved to Plantilla'
    AND (he.hrco_user_id_snapshot = v_target_auth OR he.atl_user_id_snapshot = v_target_auth OR he.om_user_id_snapshot = v_target_auth)
    AND (v_full_access OR he.account = ANY(v_allowed_names))

  ORDER BY section, age_days DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_user_drilldown(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_drilldown(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.sweep_orphan_emploc_storage_objects()
 RETURNS TABLE(
   object_id uuid,
   object_name text,
   created_at timestamptz,
   owner uuid,
   size_bytes bigint,
   mime_type text,
   classification text
 )
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NOT (auth.role() = 'service_role' OR public.i_have_full_access()) THEN
    RAISE EXCEPTION 'Access denied: requires service_role or full-access admin' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    so.id AS object_id,
    so.name AS object_name,
    so.created_at,
    so.owner,
    (so.metadata->>'size')::bigint AS size_bytes,
    so.metadata->>'mimetype' AS mime_type,
    CASE
      WHEN split_part(so.name, '/', 1) = 'emploc-docs' THEN 'unreferenced_emploc_docs_prefix'
      ELSE 'unreferenced_legacy_root_object'
    END AS classification
  FROM storage.objects so
  WHERE so.bucket_id = 'hr-corrections'
    AND NOT EXISTS (
      SELECT 1
      FROM public.hr_emploc_correction_attachments ca
      WHERE ca.storage_path = so.name
         OR ca.storage_path = ('hr-corrections/' || so.name)
    )
  ORDER BY so.created_at ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.sweep_orphan_emploc_storage_objects() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sweep_orphan_emploc_storage_objects() TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. M9 — Ghost Case Uniqueness & Atomic MIKA / Absorption Flows
-- ----------------------------------------------------------------------------

-- 3A. Allow 'Rolled Back' status on mika_import_logs for atomic rollback RPC
ALTER TABLE public.mika_import_logs
  DROP CONSTRAINT IF EXISTS mika_import_logs_status_check;
ALTER TABLE public.mika_import_logs
  ADD CONSTRAINT mika_import_logs_status_check
  CHECK ((status = ANY (ARRAY['Pending'::text, 'Approved'::text, 'Rejected'::text, 'Rolled Back'::text])));

-- 3B. Idempotent deduplication pre-step on open possible_ghost_employees before unique partial index
WITH ranked_open_ghosts AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY employee_no
           ORDER BY COALESCE(last_revalidated_at, updated_at, created_at) DESC, created_at DESC, id DESC
         ) AS rn
  FROM public.possible_ghost_employees
  WHERE status NOT IN ('Cleared', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'For Termination')
)
UPDATE public.possible_ghost_employees pge
SET status = 'Cleared',
    auto_resolved = true,
    resolved_at = COALESCE(pge.resolved_at, now()),
    resolution_remarks = COALESCE(NULLIF(pge.resolution_remarks, ''), 'Deduplicated by Wave 5 migration'),
    updated_at = now()
FROM ranked_open_ghosts r
WHERE pge.id = r.id
  AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_possible_ghost_employees_open_employee_no
  ON public.possible_ghost_employees (employee_no)
  WHERE (status NOT IN ('Cleared', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'For Termination'));

-- 3C. Atomic MIKA Import Approval RPC
CREATE OR REPLACE FUNCTION public.approve_mika_import(
  p_import_log_id uuid,
  p_remarks text DEFAULT NULL,
  p_clean_rows_count integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_log             public.mika_import_logs%ROWTYPE;
  v_caller_name     text;
  v_caller_id       uuid;
  v_row             RECORD;
  v_parsed_dob      date;
  v_matched_updated integer := 0;
  v_ghost_count     integer := 0;
  v_full_name       text;
  v_ghost_type      text;
  v_acct_rec        RECORD;
  v_role            text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'Access denied: only Super Admin or Head Admin can approve MIKA imports' USING ERRCODE = '42501';
  END IF;

  v_caller_id := auth.uid();
  v_caller_name := COALESCE(NULLIF(trim(public.get_my_full_name()), ''), 'Admin');

  SELECT * INTO v_log
  FROM public.mika_import_logs
  WHERE id = p_import_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MIKA import log not found: %', p_import_log_id USING ERRCODE = 'P0002';
  END IF;

  IF v_log.status <> 'Pending' THEN
    RAISE EXCEPTION 'MIKA import log is already %', v_log.status USING ERRCODE = '22023';
  END IF;

  UPDATE public.mika_import_logs
  SET status = 'Approved',
      approved_by = v_caller_name,
      reviewed_at = now(),
      remarks = NULLIF(trim(COALESCE(p_remarks, '')), ''),
      updated_rows = COALESCE(p_clean_rows_count, v_log.matched_count, v_log.clean_rows, 0)
  WHERE id = p_import_log_id;

  -- Propagate approved matched rows into public.plantilla and public.employees
  FOR v_row IN
    SELECT employee_no, sss_no, philhealth_no, pagibig_no, tin_no, atm_no,
           civil_status, birthdate, address, contact_number
    FROM public.mika_import_rows
    WHERE import_log_id = p_import_log_id
      AND flag_type = 'matched'
      AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
  LOOP
    v_parsed_dob := NULL;
    IF NULLIF(trim(COALESCE(v_row.birthdate, '')), '') IS NOT NULL THEN
      BEGIN
        v_parsed_dob := trim(v_row.birthdate)::date;
      EXCEPTION WHEN OTHERS THEN
        v_parsed_dob := NULL;
      END;
    END IF;

    UPDATE public.plantilla
    SET last_mika_synced_at = now(),
        last_mika_synced_by = v_caller_id,
        sss_no = COALESCE(NULLIF(trim(v_row.sss_no), ''), sss_no),
        philhealth_no = COALESCE(NULLIF(trim(v_row.philhealth_no), ''), philhealth_no),
        pagibig_no = COALESCE(NULLIF(trim(v_row.pagibig_no), ''), pagibig_no),
        atm_no = COALESCE(NULLIF(trim(v_row.atm_no), ''), atm_no),
        civil_status = COALESCE(NULLIF(trim(v_row.civil_status), ''), civil_status),
        date_of_birth = COALESCE(v_parsed_dob, date_of_birth),
        address = COALESCE(NULLIF(trim(v_row.address), ''), address),
        contact_no = COALESCE(NULLIF(trim(v_row.contact_number), ''), contact_no),
        updated_at = now()
    WHERE employee_no = v_row.employee_no;

    IF FOUND THEN
      v_matched_updated := v_matched_updated + 1;
    END IF;

    IF NULLIF(trim(COALESCE(v_row.tin_no, '')), '') IS NOT NULL THEN
      UPDATE public.employees
      SET tin_no = trim(v_row.tin_no),
          sss_no = COALESCE(NULLIF(trim(v_row.sss_no), ''), sss_no),
          philhealth_no = COALESCE(NULLIF(trim(v_row.philhealth_no), ''), philhealth_no),
          pagibig_no = COALESCE(NULLIF(trim(v_row.pagibig_no), ''), pagibig_no),
          atm_no = COALESCE(NULLIF(trim(v_row.atm_no), ''), atm_no),
          updated_at = now()
      WHERE employee_no = v_row.employee_no;
    END IF;
  END LOOP;

  -- Upsert ghost employee cases atomically (serialized via uq_possible_ghost_employees_open_employee_no)
  FOR v_row IN
    SELECT employee_no, first_name, last_name, middle_name, account, store_name, position, flag_reason
    FROM public.mika_import_rows
    WHERE import_log_id = p_import_log_id
      AND flag_type = 'ghost'
      AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
  LOOP
    v_ghost_count := v_ghost_count + 1;
    v_full_name := COALESCE(
      NULLIF(array_to_string(ARRAY[
        NULLIF(trim(COALESCE(v_row.last_name, '')), ''),
        NULLIF(trim(COALESCE(v_row.first_name, '')), ''),
        NULLIF(trim(COALESCE(v_row.middle_name, '')), '')
      ], ', '), ''),
      v_row.employee_no
    );
    v_ghost_type := CASE
      WHEN lower(COALESCE(v_row.flag_reason, '')) LIKE '%inactive%' THEN 'Type B'
      ELSE 'Type A'
    END;

    INSERT INTO public.possible_ghost_employees (
      import_log_id, employee_no, full_name, ghost_type, status,
      account, store_name, position
    ) VALUES (
      p_import_log_id, v_row.employee_no, v_full_name, v_ghost_type, 'Under Investigation',
      v_row.account, v_row.store_name, v_row.position
    )
    ON CONFLICT (employee_no)
    WHERE (status NOT IN ('Cleared', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'For Termination'))
    DO UPDATE SET
      last_revalidated_at = now(),
      import_log_id = EXCLUDED.import_log_id,
      updated_at = now();
  END LOOP;

  -- Dispatch targeted ghost notifications when ghost rows exist
  IF v_ghost_count > 0 THEN
    FOREACH v_role IN ARRAY ARRAY['Super Admin', 'Head Admin', 'Operations Manager'] LOOP
      INSERT INTO public.notifications (
        recipient_role, title, message, reference_type, reference_id, deep_link_route
      ) VALUES (
        v_role,
        '⚠️ Possible Ghost Employees Flagged',
        format('%s possible ghost employees flagged across all accounts. View here', v_ghost_count),
        'ghost_detection',
        p_import_log_id::text,
        '/more?tab=data_control&subtab=operations&tool=ghost_detection'
      );
    END LOOP;

    FOR v_acct_rec IN
      SELECT COALESCE(NULLIF(trim(account), ''), 'Unassigned') AS acct_name,
             COUNT(*)::int AS cnt
      FROM public.mika_import_rows
      WHERE import_log_id = p_import_log_id
        AND flag_type = 'ghost'
        AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
      GROUP BY 1
    LOOP
      FOREACH v_role IN ARRAY ARRAY['HR Coordinator', 'Team Leader', 'Area Team Leader', 'Encoder'] LOOP
        INSERT INTO public.notifications (
          recipient_role, title, message, reference_type, reference_id, deep_link_route
        ) VALUES (
          v_role,
          format('⚠️ Ghost Alert: %s', v_acct_rec.acct_name),
          format('%s possible ghost employees flagged in %s. Verify here', v_acct_rec.cnt, v_acct_rec.acct_name),
          'ghost_detection',
          p_import_log_id::text,
          format('/more?tab=data_control&subtab=operations&tool=ghost_detection&account=%s', replace(v_acct_rec.acct_name, ' ', '%20'))
        );
      END LOOP;
    END LOOP;
  END IF;

  PERFORM public.log_audit_event(
    'mika_import_logs',
    'APPROVAL',
    p_import_log_id,
    jsonb_build_object('status', v_log.status),
    jsonb_build_object(
      'status', 'Approved',
      'matched_updated', v_matched_updated,
      'ghost_count', v_ghost_count
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'import_log_id', p_import_log_id,
    'matched_updated', v_matched_updated,
    'ghost_count', v_ghost_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_mika_import(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_mika_import(uuid, text, integer) TO authenticated;

-- 3D. Atomic MIKA Import Rollback RPC
CREATE OR REPLACE FUNCTION public.rollback_mika_import(
  p_import_log_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_log               public.mika_import_logs%ROWTYPE;
  v_caller_name       text;
  v_caller_profile_id uuid;
  v_cleared_count     integer := 0;
  v_clean_reason      text := trim(COALESCE(p_reason, ''));
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'Access denied: only Super Admin or Head Admin can rollback MIKA imports' USING ERRCODE = '42501';
  END IF;

  IF length(v_clean_reason) = 0 THEN
    RAISE EXCEPTION 'Rollback reason is required' USING ERRCODE = '22023';
  END IF;

  v_caller_name := COALESCE(NULLIF(trim(public.get_my_full_name()), ''), 'Admin');
  v_caller_profile_id := public.get_current_profile_id();

  SELECT * INTO v_log
  FROM public.mika_import_logs
  WHERE id = p_import_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MIKA import log not found: %', p_import_log_id USING ERRCODE = 'P0002';
  END IF;

  IF v_log.status <> 'Approved' THEN
    RAISE EXCEPTION 'Only Approved MIKA import logs can be rolled back (current status: %)', v_log.status USING ERRCODE = '22023';
  END IF;

  UPDATE public.mika_import_logs
  SET status = 'Rolled Back',
      remarks = format('Rolled back by %s: %s', v_caller_name, v_clean_reason),
      reviewed_at = now()
  WHERE id = p_import_log_id;

  UPDATE public.possible_ghost_employees
  SET status = 'Cleared',
      auto_resolved = true,
      resolved_at = now(),
      resolved_by = v_caller_name,
      resolved_by_user_id = v_caller_profile_id,
      resolution_remarks = format('Import Batch Rolled Back: %s', v_clean_reason),
      updated_at = now()
  WHERE import_log_id = p_import_log_id
    AND status NOT IN ('Cleared', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'For Termination');

  GET DIAGNOSTICS v_cleared_count = ROW_COUNT;

  PERFORM public.log_audit_event(
    'mika_import_logs',
    'UPDATE',
    p_import_log_id,
    jsonb_build_object('status', v_log.status),
    jsonb_build_object('status', 'Rolled Back', 'reason', v_clean_reason, 'cleared_ghosts', v_cleared_count)
  );

  RETURN jsonb_build_object(
    'success', true,
    'import_log_id', p_import_log_id,
    'cleared_ghosts', v_cleared_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rollback_mika_import(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rollback_mika_import(uuid, text) TO authenticated;

-- 3E. Atomic MIKA Import Rejection RPC
CREATE OR REPLACE FUNCTION public.reject_mika_import(
  p_import_log_id uuid,
  p_remarks text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_log         public.mika_import_logs%ROWTYPE;
  v_caller_name text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'Access denied: only Super Admin or Head Admin can reject MIKA imports' USING ERRCODE = '42501';
  END IF;

  v_caller_name := COALESCE(NULLIF(trim(public.get_my_full_name()), ''), 'Admin');

  SELECT * INTO v_log
  FROM public.mika_import_logs
  WHERE id = p_import_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MIKA import log not found: %', p_import_log_id USING ERRCODE = 'P0002';
  END IF;

  IF v_log.status <> 'Pending' THEN
    RAISE EXCEPTION 'MIKA import log is already %', v_log.status USING ERRCODE = '22023';
  END IF;

  UPDATE public.mika_import_logs
  SET status = 'Rejected',
      approved_by = v_caller_name,
      reviewed_at = now(),
      remarks = NULLIF(trim(COALESCE(p_remarks, '')), '')
  WHERE id = p_import_log_id;

  PERFORM public.log_audit_event(
    'mika_import_logs',
    'REJECT_REQUEST',
    p_import_log_id,
    jsonb_build_object('status', v_log.status),
    jsonb_build_object('status', 'Rejected', 'remarks', NULLIF(trim(COALESCE(p_remarks, '')), ''))
  );

  RETURN jsonb_build_object(
    'success', true,
    'import_log_id', p_import_log_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.reject_mika_import(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reject_mika_import(uuid, text) TO authenticated;

-- 3F. Atomic Employee Absorption RPC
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
    SELECT id, employee_no, employee_name, store_name, vcode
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
      UPDATE public.plantilla
      SET account = v_target_account_name,
          account_id = p_target_account_id,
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
