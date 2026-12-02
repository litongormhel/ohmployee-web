-- ============================================================================
-- Migration: 20262701000051_fix_new_store_proposed_mother_account.sql
-- Purpose  : Support Twin Proposed Mother Account flow in submit_new_store_request
--            and guard approve_new_store_request when account_id IS NULL.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.submit_new_store_request(p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_caller_id           uuid;
  v_caller_name         text;
  v_store_name          text;
  v_province            text;
  v_city                text;
  v_account_id          uuid;
  v_proposed_account    text;
  v_account_name        text;
  v_group_id            uuid;
  v_position            text;
  v_requested_hc        integer;
  v_reason              text;
  v_new_req_id          uuid;
  v_dup_id              uuid;
  v_dup_status          text;
  v_notif_rec           record;
  v_notifications_sent  integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  v_caller_id := public.get_current_profile_id();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'No active profile found for authenticated user'
      USING ERRCODE = '42501';
  END IF;

  SELECT
    COALESCE(
      NULLIF(TRIM(COALESCE(up.last_name,'') || ', ' || COALESCE(up.first_name,'')), ', '),
      up.full_name,
      'Unknown'
    )
  INTO v_caller_name
  FROM public.users_profile up
  WHERE up.id = v_caller_id;

  v_store_name   := TRIM(p_input->>'store_name');
  v_province     := TRIM(p_input->>'province');
  v_city         := TRIM(p_input->>'city');
  v_account_id       := NULLIF(TRIM(p_input->>'account_id'), '')::uuid;
  v_proposed_account := NULLIF(TRIM(p_input->>'proposed_mother_account_name'), '');
  v_position         := NULLIF(TRIM(p_input->>'position'), '');
  v_requested_hc := (p_input->>'requested_hc')::integer;
  v_reason       := TRIM(p_input->>'reason');

  IF v_store_name IS NULL OR v_store_name = '' THEN
    RAISE EXCEPTION 'store_name is required' USING ERRCODE = '22023';
  END IF;
  IF v_province IS NULL OR v_province = '' THEN
    RAISE EXCEPTION 'province is required' USING ERRCODE = '22023';
  END IF;
  IF v_city IS NULL OR v_city = '' THEN
    RAISE EXCEPTION 'city is required' USING ERRCODE = '22023';
  END IF;
  IF v_account_id IS NULL AND (v_proposed_account IS NULL OR length(v_proposed_account) < 3) THEN
    RAISE EXCEPTION 'account_id or proposed_mother_account_name (min 3 chars) is required' USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason is required' USING ERRCODE = '22023';
  END IF;

  IF v_account_id IS NULL AND v_proposed_account IS NOT NULL THEN
    SELECT a.id, a.account_name, a.group_id
    INTO v_account_id, v_account_name, v_group_id
    FROM public.accounts a
    WHERE a.is_active = true
      AND lower(trim(a.account_name)) = lower(trim(v_proposed_account))
    LIMIT 1;
  END IF;

  IF v_account_id IS NOT NULL THEN
    SELECT a.account_name, a.group_id
    INTO v_account_name, v_group_id
    FROM public.accounts a
    WHERE a.id = v_account_id AND a.is_active = true;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Account not found or inactive: %', v_account_id
        USING ERRCODE = 'P0002';
    END IF;
  ELSE
    v_account_name := v_proposed_account;
  END IF;

  IF p_input->>'group_id' IS NOT NULL AND TRIM(p_input->>'group_id') <> '' THEN
    v_group_id := (p_input->>'group_id')::uuid;
  END IF;

  SELECT id, status INTO v_dup_id, v_dup_status
  FROM public.new_store_requests
  WHERE LOWER(TRIM(store_name)) = LOWER(v_store_name)
    AND (
      (v_account_id IS NOT NULL AND account_id = v_account_id)
      OR (
        v_account_id IS NULL
        AND account_id IS NULL
        AND LOWER(TRIM(COALESCE(proposed_mother_account_name, ''))) = LOWER(TRIM(COALESCE(v_proposed_account, '')))
      )
    )
    AND is_archived = false
    AND status IN ('pending', 'pending_super_admin')
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'DUPLICATE_PENDING_REQUEST: A request for this store under this account is already pending review (request ID: %)', v_dup_id
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.new_store_requests (
    store_name,
    province,
    city,
    account_id,
    proposed_mother_account_name,
    account_name,
    group_id,
    position,
    requested_hc,
    reason,
    requested_by,
    requested_by_name
  ) VALUES (
    v_store_name,
    v_province,
    v_city,
    v_account_id,
    CASE WHEN v_account_id IS NULL THEN v_proposed_account ELSE NULL END,
    v_account_name,
    v_group_id,
    v_position,
    v_requested_hc,
    v_reason,
    v_caller_id,
    v_caller_name
  )
  RETURNING id INTO v_new_req_id;

  -- â”€â”€ Notify Data Team (Encoder), Head Admin, and Super Admin â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  FOR v_notif_rec IN
    SELECT DISTINCT ON (up.auth_user_id)
      up.auth_user_id,
      ro.role_name
    FROM public.users_profile up
    JOIN public.roles ro ON ro.id = up.role_id
    JOIN auth.users au   ON au.id = up.auth_user_id
    WHERE up.is_active = true
      AND up.auth_user_id IS NOT NULL
      AND ro.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
    ORDER BY up.auth_user_id
  LOOP
    BEGIN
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
        v_notif_rec.role_name,
        v_notif_rec.auth_user_id,
        'new_store_request',
        'NEW_STORE_REQUEST_SUBMITTED',
        'New Store Request',
        v_caller_name || ' requested to add ' || v_store_name ||
          ' (' || v_city || ', ' || v_province || ') under ' || v_account_name || '.',
        '/approvals?category=new_stores',
        'new_store_request',
        v_new_req_id::text
      );
      v_notifications_sent := v_notifications_sent + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'submit_new_store_request: skipped recipient %, role %, request_id %, error: %',
        v_notif_rec.auth_user_id, v_notif_rec.role_name, v_new_req_id, SQLERRM;
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'success',            true,
    'request_id',         v_new_req_id,
    'store_name',         v_store_name,
    'notifications_sent', v_notifications_sent
  );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.submit_new_store_request(jsonb) TO authenticated;


CREATE OR REPLACE FUNCTION public.approve_new_store_request(p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_reviewer_id        uuid;
  v_reviewer_name      text;
  v_reviewer_role      text;
  v_req                public.new_store_requests;
  v_new_store_id       uuid;
  v_requester_auth     uuid;
  v_requester_role     text;
  v_vcode              text;
  v_vacancy_id         uuid;
  v_existing_vacancy_id uuid;
  v_existing_slot_id   uuid;
  v_account_name       text;
  v_group_id           uuid;
  v_group_name         text;
  v_position_id        uuid;
  v_position_name      text;
  v_hrco_user_id       uuid;
  v_hrco_name          text;
  v_requester_name     text;
  v_om_user_id         uuid;
  v_om_auth_id         uuid;
  v_om_role            text;
  v_next_ordinal       integer;
  v_ordinal            integer;
BEGIN
  -- â”€â”€ Auth guard: Data Team (30+), Head Admin (90), Super Admin (100) â”€â”€â”€â”€â”€â”€â”€â”€
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF NOT (public.i_have_full_access() OR public.get_my_role_level() >= 30) THEN
    RAISE EXCEPTION 'Insufficient permissions â€” Data Team, Head Admin, or Super Admin required'
      USING ERRCODE = '42501';
  END IF;

  v_reviewer_id := public.get_current_profile_id();
  IF v_reviewer_id IS NULL THEN
    RAISE EXCEPTION 'No active profile found for authenticated user'
      USING ERRCODE = '42501';
  END IF;

  -- â”€â”€ Resolve reviewer display name â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  SELECT
    COALESCE(
      NULLIF(TRIM(COALESCE(up.last_name,'') || ', ' || COALESCE(up.first_name,'')), ', '),
      up.full_name,
      'Unknown'
    ),
    COALESCE(ro.role_name, 'admin')
  INTO v_reviewer_name, v_reviewer_role
  FROM public.users_profile up
  LEFT JOIN public.roles ro ON ro.id = up.role_id
  WHERE up.id = v_reviewer_id;

  -- â”€â”€ Lock and load request row â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  SELECT * INTO v_req
  FROM public.new_store_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'New store request not found: %', p_request_id
      USING ERRCODE = 'P0002';
  END IF;

  IF v_req.status NOT IN ('pending', 'pending_super_admin') THEN
    RAISE EXCEPTION 'Request is not in pending status (current: %)', v_req.status
      USING ERRCODE = 'P0001';
  END IF;

  IF v_req.account_id IS NULL THEN
    RAISE EXCEPTION 'MOTHER_ACCOUNT_UNRESOLVED: Mother account must be standardized by Data Team before approval.'
      USING ERRCODE = 'P0001';
  END IF;

  -- â”€â”€ RESOLVE ACCOUNT & ORG DATA â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  SELECT a.account_name, COALESCE(v_req.group_id, a.group_id), a.hrco_user_id, a.om_user_id
  INTO v_account_name, v_group_id, v_hrco_user_id, v_om_user_id
  FROM public.accounts a
  WHERE a.id = v_req.account_id;

  IF v_group_id IS NOT NULL THEN
    SELECT group_name INTO v_group_name
    FROM public.groups WHERE id = v_group_id;
  END IF;

  IF v_hrco_user_id IS NOT NULL THEN
    SELECT full_name INTO v_hrco_name
    FROM public.users_profile WHERE id = v_hrco_user_id;
  END IF;

  SELECT p.id, p.position_name
  INTO v_position_id, v_position_name
  FROM public.positions p
  WHERE lower(trim(p.position_name)) = lower(trim(COALESCE(v_req.position, 'Merchandiser')))
  ORDER BY p.created_at ASC
  LIMIT 1;

  SELECT COALESCE(NULLIF(TRIM(v_req.requested_by_name), ''), up.full_name, v_reviewer_name)
  INTO v_requester_name
  FROM public.users_profile up
  WHERE up.id = v_req.requested_by;

  -- â”€â”€ BRANCH A: STORE REACTIVATION â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  IF COALESCE(v_req.request_type, 'new_store') = 'reactivation' THEN
    v_new_store_id := v_req.store_id;

    -- Fetch existing store to preserve old VCode
    SELECT vcode INTO v_vcode
    FROM public.stores
    WHERE id = v_new_store_id;

    -- Strict Old VCode Preservation: if store has existing VCode, keep it. If NULL/empty, mint one
    IF v_vcode IS NULL OR TRIM(v_vcode) = '' THEN
      v_vcode := public.generate_vcode_for_account(v_req.account_id);
    END IF;

    -- Reactivate store
    UPDATE public.stores
    SET
      is_active   = true,
      is_archived = false,
      status      = 'active',
      archived_at = NULL,
      vcode       = v_vcode,
      approved_by = v_reviewer_id,
      approved_at = NOW(),
      updated_at  = NOW()
    WHERE id = v_new_store_id;

    -- Check if vacancy already exists for this vcode (unconditional vacancies_vcode_key guard)
    SELECT id INTO v_existing_vacancy_id
    FROM public.vacancies
    WHERE vcode = v_vcode
    LIMIT 1;

    IF v_existing_vacancy_id IS NOT NULL THEN
      UPDATE public.vacancies
      SET
        status               = 'Open',
        is_archived          = false,
        required_headcount   = 1,
        vacant_date          = CURRENT_DATE,
        position             = COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
        position_id          = v_position_id,
        store_id             = v_new_store_id,
        account_id           = v_req.account_id,
        group_id             = v_group_id,
        store_name           = v_req.store_name,
        area_name            = v_req.province,
        area_city            = v_req.city,
        province             = v_req.province,
        chain                = v_group_name,
        chain_id             = v_group_id,
        vacancy_type         = 'New',
        employment_type      = 'Stationary',
        urgency_level        = 'Medium',
        triggered_by_user_id = COALESCE(v_req.requested_by, v_reviewer_id),
        triggered_by_name    = COALESCE(v_requester_name, v_reviewer_name),
        hrco_user_id         = v_hrco_user_id,
        hrco_name            = v_hrco_name,
        source               = 'hc_request',
        updated_at           = NOW(),
        updated_by           = v_reviewer_id
      WHERE id = v_existing_vacancy_id
      RETURNING id INTO v_vacancy_id;
    ELSE
      -- Provision initial 1 HC Open Vacancy
      INSERT INTO public.vacancies (
        vcode, account, position, status,
        account_id, store_id, position_id, group_id,
        area_name, store_name, vacant_date,
        required_headcount, source_plantilla_id,
        vacancy_type, employment_type, urgency_level,
        triggered_by_user_id, triggered_by_name,
        hrco_user_id, hrco_name,
        source, area_city, province,
        chain, chain_id,
        created_by, updated_by
      ) VALUES (
        v_vcode,
        COALESCE(v_account_name, v_req.account_name),
        COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
        'Open',
        v_req.account_id,
        v_new_store_id,
        v_position_id,
        v_group_id,
        v_req.province,
        v_req.store_name,
        CURRENT_DATE,
        1,
        NULL,
        'New',
        'Stationary',
        'Medium',
        COALESCE(v_req.requested_by, v_reviewer_id),
        COALESCE(v_requester_name, v_reviewer_name),
        v_hrco_user_id,
        v_hrco_name,
        'hc_request',
        v_req.city,
        v_req.province,
        v_group_name,
        v_group_id,
        v_reviewer_id,
        v_reviewer_id
      )
      RETURNING id INTO v_vacancy_id;
    END IF;

    -- Provision 1 open slot in plantilla_slots (ADR-002 Invariant 1 & 5) if none open
    -- (fn_trg_auto_create_vacancy_slot may have already created it on vacancy insert/update)
    SELECT id INTO v_existing_slot_id
    FROM public.plantilla_slots
    WHERE (store_id = v_new_store_id OR legacy_vcode = v_vcode)
      AND slot_status = 'open'
      AND closed_at IS NULL
    LIMIT 1;

    IF v_existing_slot_id IS NULL THEN
      SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
      FROM public.plantilla_slots
      WHERE store_id = v_new_store_id OR legacy_vcode = v_vcode;

      IF NOT EXISTS (
        SELECT 1 FROM public.plantilla_slots
        WHERE legacy_vcode = v_vcode
          AND slot_ordinal = v_next_ordinal::smallint
      ) THEN
        INSERT INTO public.plantilla_slots (
          store_id, account_id, group_id,
          position, employment_type, is_roving,
          slot_status, slot_ordinal, legacy_vcode,
          current_occupant_plantilla_id,
          created_at, updated_at, created_by, updated_by
        ) VALUES (
          v_new_store_id, v_req.account_id, v_group_id,
          COALESCE(v_position_name, trim(v_req.position), 'Merchandiser'),
          'stationary', false,
          'open', v_next_ordinal::smallint, v_vcode,
          NULL,
          NOW(), NOW(), v_reviewer_id, v_reviewer_id
        );
      END IF;
    END IF;

  -- â”€â”€ BRANCH B: NEW STORE REGISTRATION â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  ELSE
    INSERT INTO public.stores (
      account_id,
      group_id,
      store_name,
      area_city,
      province,
      is_active,
      status,
      created_by,
      approved_by,
      approved_at
    ) VALUES (
      v_req.account_id,
      v_req.group_id,
      v_req.store_name,
      v_req.city,
      v_req.province,
      true,
      'active',
      v_req.requested_by,
      v_reviewer_id,
      NOW()
    )
    RETURNING id INTO v_new_store_id;

    IF COALESCE(v_req.requested_hc, 0) >= 1
       AND NULLIF(TRIM(COALESCE(v_req.position, '')), '') IS NOT NULL
    THEN
      v_vcode := public.generate_vcode_for_account(v_req.account_id);

      UPDATE public.stores
      SET vcode = v_vcode
      WHERE id = v_new_store_id
        AND (vcode IS NULL OR trim(vcode) = '');

      INSERT INTO public.vacancies (
        vcode, account, position, status,
        account_id, store_id, position_id, group_id,
        area_name, store_name, vacant_date,
        required_headcount, source_plantilla_id,
        vacancy_type, employment_type, urgency_level,
        triggered_by_user_id, triggered_by_name,
        hrco_user_id, hrco_name,
        source, area_city, province,
        chain, chain_id,
        created_by, updated_by
      ) VALUES (
        v_vcode,
        COALESCE(v_account_name, v_req.account_name),
        COALESCE(v_position_name, trim(v_req.position)),
        'Open',
        v_req.account_id,
        v_new_store_id,
        v_position_id,
        v_group_id,
        v_req.province,
        v_req.store_name,
        CURRENT_DATE,
        v_req.requested_hc,
        NULL,
        'New',
        'Stationary',
        'Medium',
        COALESCE(v_req.requested_by, v_reviewer_id),
        COALESCE(v_requester_name, v_reviewer_name),
        v_hrco_user_id,
        v_hrco_name,
        'hc_request',
        v_req.city,
        v_req.province,
        v_group_name,
        v_group_id,
        v_reviewer_id,
        v_reviewer_id
      )
      RETURNING id INTO v_vacancy_id;

      -- Ensure open slot(s) exist in plantilla_slots without colliding with
      -- fn_trg_auto_create_vacancy_slot() (which fires on INSERT INTO vacancies)
      FOR v_ordinal IN 1 .. GREATEST(COALESCE(v_req.requested_hc, 1), 1) LOOP
        IF NOT EXISTS (
          SELECT 1 FROM public.plantilla_slots
          WHERE legacy_vcode = v_vcode
            AND slot_ordinal = v_ordinal::smallint
        ) THEN
          INSERT INTO public.plantilla_slots (
            store_id, account_id, group_id,
            position, employment_type, is_roving,
            slot_status, slot_ordinal, legacy_vcode,
            current_occupant_plantilla_id,
            created_at, updated_at, created_by, updated_by
          ) VALUES (
            v_new_store_id, v_req.account_id, v_group_id,
            COALESCE(v_position_name, trim(v_req.position)),
            'stationary', false,
            'open', v_ordinal::smallint, v_vcode,
            NULL,
            NOW(), NOW(), v_reviewer_id, v_reviewer_id
          );
        END IF;
      END LOOP;
    END IF;
  END IF;

  -- â”€â”€ Mark request as approved â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  UPDATE public.new_store_requests
  SET
    status           = 'approved',
    reviewed_by      = v_reviewer_id,
    reviewed_by_name = v_reviewer_name,
    reviewed_at      = NOW(),
    created_store_id = v_new_store_id,
    updated_at       = NOW()
  WHERE id = p_request_id;

  -- â”€â”€ Notify requester â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  IF v_req.requested_by IS NOT NULL THEN
    SELECT auth_user_id, role_id::text
    INTO v_requester_auth, v_requester_role
    FROM public.users_profile
    WHERE id = v_req.requested_by;

    SELECT COALESCE(r.role_name, 'requester')
    INTO v_requester_role
    FROM public.users_profile up
    LEFT JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = v_req.requested_by;

    IF v_requester_auth IS NOT NULL THEN
      PERFORM public.notify_user(
        p_recipient_user_id => v_requester_auth,
        p_recipient_role => COALESCE(v_requester_role, 'requester'),
        p_title          => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'Store Reactivation Approved'
                              ELSE 'New Store Request Approved'
                            END,
        p_message        => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN format(
                                  'Your reactivation request for %s (%s) under %s has been approved. Original VCode %s preserved with 1 Open Vacancy.',
                                  v_req.store_name, v_req.city, COALESCE(v_account_name, v_req.account_name), v_vcode
                                )
                              ELSE format(
                                'Your new store request for %s (%s, %s) under %s has been approved by %s.',
                                v_req.store_name, v_req.city, v_req.province, COALESCE(v_account_name, v_req.account_name), v_reviewer_name
                              )
                            END,
        p_notification_type => 'approval',
        p_event_type     => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'store_reactivation_approved'
                              ELSE 'new_store_approved'
                            END,
        p_reference_type => 'new_store_request',
        p_reference_id   => p_request_id::text,
        p_deep_link_route => '/approvals?tab=new_stores'
      );
    END IF;
  END IF;

  -- â”€â”€ Notify Operations Manager (OM) if assigned & distinct â”€â”€â”€â”€â”€
  IF v_om_user_id IS NOT NULL AND v_om_user_id IS DISTINCT FROM v_req.requested_by THEN
    SELECT up.auth_user_id, COALESCE(r.role_name, 'OM')
    INTO v_om_auth_id, v_om_role
    FROM public.users_profile up
    LEFT JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = v_om_user_id;

    IF v_om_auth_id IS NOT NULL THEN
      PERFORM public.notify_user(
        p_recipient_user_id => v_om_auth_id,
        p_recipient_role => COALESCE(v_om_role, 'OM'),
        p_title          => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'Store Reactivated'
                              ELSE 'New Store Approved'
                            END,
        p_message        => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN format(
                                  'Store %s under %s has been reactivated (VCode: %s) with 1 Open Vacancy for %s.',
                                  v_req.store_name, COALESCE(v_account_name, v_req.account_name), v_vcode, COALESCE(v_position_name, trim(v_req.position), 'Merchandiser')
                                )
                              ELSE format(
                                'New store %s (%s, %s) under %s has been approved.',
                                v_req.store_name, v_req.city, v_req.province, COALESCE(v_account_name, v_req.account_name)
                              )
                            END,
        p_notification_type => 'approval',
        p_event_type     => CASE
                              WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation'
                                THEN 'store_reactivation_approved'
                              ELSE 'new_store_approved'
                            END,
        p_reference_type => 'new_store_request',
        p_reference_id   => p_request_id::text,
        p_deep_link_route => '/approvals?tab=new_stores'
      );
    END IF;
  END IF;

  -- â”€â”€ Audit Log â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  PERFORM public.log_audit_event(
    p_module    => 'new_store_requests',
    p_action    => 'UPDATE',
    p_record_id => p_request_id,
    p_old_data  => jsonb_build_object('status', v_req.status),
    p_new_data  => jsonb_build_object(
      'status',         'approved',
      'event',          CASE WHEN COALESCE(v_req.request_type, 'new_store') = 'reactivation' THEN 'STORE_REACTIVATION_APPROVED' ELSE 'NEW_STORE_APPROVED' END,
      'request_type',   COALESCE(v_req.request_type, 'new_store'),
      'store_id',       v_new_store_id,
      'store_name',     v_req.store_name,
      'account_id',     v_req.account_id,
      'vcode',          v_vcode,
      'vacancy_id',     v_vacancy_id,
      'requested_hc',   v_req.requested_hc,
      'reviewed_by',    v_reviewer_name
    )
  );

  RETURN jsonb_build_object(
    'ok',           true,
    'request_id',   p_request_id,
    'store_id',     v_new_store_id,
    'vcode',        v_vcode,
    'vacancy_id',   v_vacancy_id,
    'request_type', COALESCE(v_req.request_type, 'new_store')
  );
END;
$function$;

COMMIT;
