-- ============================================================================
-- Migration: 20262701000048_fix_headcount_proposed_position_and_master_data_resolution.sql
-- Purpose  : Fix headcount_requests.position_id NOT NULL constraint crash when
--            requesting "Others / Request New" position, persist
--            proposed_position_title in submit_headcount_request, auto-match
--            existing active official positions, guard approve_headcount_request
--            until standardized, and repair resolve_proposed_master_data actor,
--            role, snapshot, and accounts.group_id handling.
-- ============================================================================

BEGIN;

-- 1. Allow pending headcount_requests to store proposed_position_title while position_id is NULL
ALTER TABLE public.headcount_requests
  ALTER COLUMN position_id DROP NOT NULL;

ALTER TABLE public.headcount_requests
  DROP CONSTRAINT IF EXISTS chk_hc_req_approved_requires_position;

ALTER TABLE public.headcount_requests
  ADD CONSTRAINT chk_hc_req_approved_requires_position
  CHECK (
    status NOT IN ('approved_pending_vcode', 'completed') OR position_id IS NOT NULL
  ) NOT VALID;

ALTER TABLE public.headcount_requests
  VALIDATE CONSTRAINT chk_hc_req_approved_requires_position;

-- 2. Surgical diff on public.submit_headcount_request(p_input jsonb)
--    Base: 20262701000043_fix_hc_request_min_10_chars_justification.sql
CREATE OR REPLACE FUNCTION public.submit_headcount_request(p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_role                  text := public.get_my_role();
  v_account               accounts%ROWTYPE;
  v_store                 stores%ROWTYPE;
  v_position              positions%ROWTYPE;
  v_group                 groups%ROWTYPE;
  v_coverage_group        coverage_groups%ROWTYPE;
  v_request_id            uuid;
  v_account_id            uuid;
  v_store_id              uuid;
  v_position_id           uuid;
  v_proposed_position_title text;
  v_coverage_group_id     uuid;
  v_store_name            text;
  v_workforce_type        text;
  v_headcount_needed      integer;
  v_reason                text;
  -- store-array / roving path
  v_stores_raw            jsonb;
  v_elem                  jsonb;
  v_parsed_stores         jsonb := '[]'::jsonb;
  v_store_count           integer := 0;
  v_island_groups         text[];
  v_island_group          text;
  v_store_rec             stores%ROWTYPE;
  v_sort_order            integer := 0;
  v_source_nsr_id         uuid;
  -- new store metadata
  v_is_new_store          boolean;
  v_new_store_name        text;
  v_new_province          text;
  v_new_city              text;
  v_new_ig                text;
BEGIN
  IF NOT (public.i_have_full_access() OR public.i_am_ops()) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'Unauthorized: Only Operations roles and Admins may submit headcount requests.');
  END IF;

  v_workforce_type := lower(nullif(trim(coalesce(
    p_input->>'workforce_type',
    p_input->>'employment_type',
    'stationary'
  )), ''));

  IF v_workforce_type NOT IN ('stationary', 'roving', 'floating') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_workforce_type', 'message', 'Invalid workforce deployment type.');
  END IF;

  IF v_workforce_type = 'floating' THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'floating_workforce_not_enabled',
      'message', 'Floating workforce is reserved for a future phase.'
    );
  END IF;

  -- Mandatory Operational Justification Guard (minimum 10 characters)
  v_reason := trim(coalesce(p_input->>'reason', ''));
  IF length(v_reason) < 10 THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'justification_required',
      'message', 'Operational justification is mandatory (minimum 10 characters).'
    );
  END IF;

  BEGIN
    v_account_id  := (p_input->>'account_id')::uuid;
    v_store_id    := nullif(trim(coalesce(p_input->>'store_id', '')), '')::uuid;
    v_position_id := nullif(trim(coalesce(p_input->>'position_id', '')), '')::uuid;
    v_coverage_group_id := nullif(trim(coalesce(p_input->>'coverage_group_id', '')), '')::uuid;
    v_headcount_needed := coalesce((p_input->>'headcount_needed')::int, 1);
    v_source_nsr_id := nullif(trim(coalesce(p_input->>'source_new_store_request_id', '')), '')::uuid;
  EXCEPTION
    WHEN invalid_text_representation THEN
      RETURN jsonb_build_object(
        'ok',    false,
        'error', 'invalid_reference',
        'field', 'uuid_cast',
        'message', 'Invalid identifier format.',
        'detail', sqlerrm
      );
  END;

  -- HC Request idempotency guard (ohm#c3f9a8z1)
  IF v_source_nsr_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.headcount_requests
      WHERE source_new_store_request_id = v_source_nsr_id
        AND status IN ('pending', 'under_review')
    ) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'hc_request_already_pending',
        'message', 'A headcount request for this store is already pending.'
      );
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.headcount_requests
      WHERE source_new_store_request_id = v_source_nsr_id
        AND status IN ('approved_pending_vcode', 'completed')
    ) THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'hc_request_already_approved',
        'message', 'This store already has an approved headcount request.'
      );
    END IF;
  END IF;

  -- Parse polymorphic stores array (ADR-003: supports store UUIDs & new store objects)
  v_stores_raw := COALESCE(p_input->'stores', p_input->'store_ids');
  IF v_stores_raw IS NOT NULL AND jsonb_typeof(v_stores_raw) = 'array' THEN
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_stores_raw)
    LOOP
      IF jsonb_typeof(v_elem) = 'string' THEN
        -- Plain UUID string
        IF nullif(trim(v_elem #>> '{}'), '') IS NOT NULL THEN
          v_parsed_stores := v_parsed_stores || jsonb_build_object(
            'is_new_store', false,
            'store_id', (v_elem #>> '{}')::uuid
          );
        END IF;
      ELSIF jsonb_typeof(v_elem) = 'object' THEN
        v_is_new_store := COALESCE((v_elem->>'is_new_store')::boolean, false)
                          OR (v_elem->>'store_id' IS NULL AND v_elem->>'id' IS NULL);
        IF v_is_new_store THEN
          v_new_store_name := nullif(trim(coalesce(v_elem->>'store_name', v_elem->>'name', '')), '');
          v_new_province   := nullif(trim(coalesce(v_elem->>'area_province', v_elem->>'province', '')), '');
          v_new_city       := nullif(trim(coalesce(v_elem->>'area_city', v_elem->>'city', '')), '');
          v_new_ig         := nullif(trim(coalesce(v_elem->>'island_group', '')), '');

          IF v_new_store_name IS NULL OR v_new_province IS NULL OR v_new_city IS NULL THEN
            RETURN jsonb_build_object(
              'ok', false,
              'error', 'invalid_new_store',
              'message', 'Store name, province, and city are required for all proposed new stores.'
            );
          END IF;

          -- Canonical island group derivation via fn_derive_island_group()
          v_new_ig := COALESCE(public.fn_derive_island_group(v_new_province), v_new_ig);

          v_parsed_stores := v_parsed_stores || jsonb_build_object(
            'is_new_store', true,
            'store_name', v_new_store_name,
            'area_province', v_new_province,
            'area_city', v_new_city,
            'island_group', v_new_ig
          );
        ELSE
          v_parsed_stores := v_parsed_stores || jsonb_build_object(
            'is_new_store', false,
            'store_id', (COALESCE(v_elem->>'store_id', v_elem->>'id'))::uuid
          );
        END IF;
      END IF;
    END LOOP;
  END IF;

  IF v_headcount_needed < 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_headcount_needed', 'message', 'Headcount needed must be at least 1.');
  END IF;

  SELECT * INTO v_account FROM public.accounts WHERE id = v_account_id;
  IF v_account.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_reference', 'field', 'account_id', 'message', 'Specified account was not found.');
  END IF;

  v_proposed_position_title := nullif(regexp_replace(trim(coalesce(p_input->>'proposed_position_title', '')), '\s+', ' ', 'g'), '');
  IF v_position_id IS NOT NULL THEN
    SELECT * INTO v_position FROM public.positions WHERE id = v_position_id;
    IF v_position.id IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_reference', 'field', 'position_id', 'message', 'Specified position was not found.');
    END IF;
  ELSIF v_proposed_position_title IS NULL OR length(v_proposed_position_title) < 3 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_reference', 'field', 'position_id', 'message', 'Please select a position or enter a proposed position title (minimum 3 characters).');
  ELSE
    SELECT * INTO v_position
    FROM public.positions
    WHERE lower(regexp_replace(trim(position_name), '\s+', ' ', 'g')) = lower(v_proposed_position_title)
      AND COALESCE(is_active, true) = true
    ORDER BY created_at ASC NULLS LAST, id ASC
    LIMIT 1;

    IF v_position.id IS NOT NULL THEN
      v_position_id := v_position.id;
    END IF;
  END IF;

  IF NOT public.i_have_full_access()
     AND NOT (v_account.account_name = ANY(public.get_my_allowed_accounts())) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'out_of_scope', 'message', 'Account is outside your authorized operational scope.');
  END IF;

  IF v_workforce_type = 'stationary' THEN
    -- Stationary path
    -- 1. Try finding by store_id under this account first
    IF v_store_id IS NOT NULL THEN
      SELECT * INTO v_store
      FROM public.stores
      WHERE id = v_store_id
        AND account_id = v_account_id
        AND coalesce(is_active, true) = true;

      -- If not found under this account, check if store exists across active master stores
      IF v_store.id IS NULL THEN
        SELECT * INTO v_store
        FROM public.stores
        WHERE id = v_store_id
          AND coalesce(is_active, true) = true;

        IF v_store.id IS NOT NULL THEN
          -- Store exists in master catalog (e.g. registered under another account)
          -- Check if an active store with the SAME name already exists for v_account_id
          SELECT * INTO v_store_rec
          FROM public.stores
          WHERE account_id = v_account_id
            AND lower(trim(store_name)) = lower(trim(v_store.store_name))
            AND coalesce(is_active, true) = true
          LIMIT 1;

          IF v_store_rec.id IS NOT NULL THEN
            v_store := v_store_rec;
            v_store_id := v_store.id;
          ELSE
            -- Auto-link/provision this store for v_account_id
            INSERT INTO public.stores (
              account_id,
              store_name,
              store_branch,
              area_city,
              province,
              area_province,
              island_group,
              is_active,
              status,
              group_id
            ) VALUES (
              v_account_id,
              v_store.store_name,
              v_store.store_branch,
              COALESCE(nullif(trim(p_input->>'area_city'), ''), v_store.area_city),
              COALESCE(nullif(trim(p_input->>'area_province'), ''), v_store.province),
              COALESCE(nullif(trim(p_input->>'area_province'), ''), v_store.area_province),
              COALESCE(v_store.island_group, public.fn_derive_island_group(COALESCE(p_input->>'area_province', v_store.province))),
              true,
              'active',
              v_account.group_id
            ) RETURNING * INTO v_store;
            v_store_id := v_store.id;
          END IF;
        END IF;
      END IF;
    END IF;

    -- 2. If v_store is still NULL but store_name is provided in input
    IF v_store.id IS NULL AND nullif(trim(coalesce(p_input->>'store_name', '')), '') IS NOT NULL THEN
      -- Try matching by name under this account
      SELECT * INTO v_store
      FROM public.stores
      WHERE account_id = v_account_id
        AND lower(trim(store_name)) = lower(trim(p_input->>'store_name'))
        AND coalesce(is_active, true) = true
      LIMIT 1;

      -- If not under this account, try finding in any account to adopt metadata
      IF v_store.id IS NULL THEN
        SELECT * INTO v_store_rec
        FROM public.stores
        WHERE lower(trim(store_name)) = lower(trim(p_input->>'store_name'))
          AND coalesce(is_active, true) = true
        LIMIT 1;

        IF v_store_rec.id IS NOT NULL THEN
          INSERT INTO public.stores (
            account_id,
            store_name,
            store_branch,
            area_city,
            province,
            area_province,
            island_group,
            is_active,
            status,
            group_id
          ) VALUES (
            v_account_id,
            v_store_rec.store_name,
            v_store_rec.store_branch,
            COALESCE(nullif(trim(p_input->>'area_city'), ''), v_store_rec.area_city),
            COALESCE(nullif(trim(p_input->>'area_province'), ''), v_store_rec.province),
            COALESCE(nullif(trim(p_input->>'area_province'), ''), v_store_rec.area_province),
            COALESCE(v_store_rec.island_group, public.fn_derive_island_group(COALESCE(p_input->>'area_province', v_store_rec.province))),
            true,
            'active',
            v_account.group_id
          ) RETURNING * INTO v_store;
          v_store_id := v_store.id;
        END IF;
      ELSE
        v_store_id := v_store.id;
      END IF;
    END IF;

    IF v_store.id IS NULL THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'invalid_reference',
        'field', 'store_id',
        'message', 'Selected store was not found in master records. Use + Request New Store to register an unlisted store.'
      );
    END IF;

    v_store_name := nullif(trim(v_store.store_name), '');
    IF v_store_name IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'error', 'store_name_required', 'message', 'Store name is required.');
    END IF;

  ELSIF v_workforce_type = 'roving' THEN
    -- Roving: detect store-array path vs legacy coverage_group_id path
    v_store_count := jsonb_array_length(v_parsed_stores);

    IF v_store_count > 0 THEN
      -- Store-Array Path: requires >= 2 and <= 20 stores
      IF v_store_count < 2 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'roving_requires_minimum_2_stores',
          'message', 'Roving HC Requests require at least 2 stores.'
        );
      END IF;

      IF v_store_count > 20 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'roving_store_count_limit_exceeded',
          'message', 'Maximum 20 stores per roving HC Request.'
        );
      END IF;

      -- Validate stores and collect island groups
      v_island_groups := ARRAY[]::text[];

      FOR v_elem IN SELECT * FROM jsonb_array_elements(v_parsed_stores)
      LOOP
        IF (v_elem->>'is_new_store')::boolean = true THEN
          v_new_ig := v_elem->>'island_group';
          IF v_new_ig IS NOT NULL AND NOT (v_new_ig = ANY(v_island_groups)) THEN
            v_island_groups := array_append(v_island_groups, v_new_ig);
          END IF;
        ELSE
          v_store_id := (v_elem->>'store_id')::uuid;
          SELECT * INTO v_store_rec
          FROM public.stores
          WHERE id = v_store_id
            AND account_id = v_account_id
            AND coalesce(is_active, true) = true
            AND status = 'active';

          IF v_store_rec.id IS NULL THEN
            -- Check if store exists across active master stores
            SELECT * INTO v_store_rec
            FROM public.stores
            WHERE id = v_store_id
              AND coalesce(is_active, true) = true;

            IF v_store_rec.id IS NOT NULL THEN
              -- Check if account already has a store with this name
              SELECT * INTO v_store
              FROM public.stores
              WHERE account_id = v_account_id
                AND lower(trim(store_name)) = lower(trim(v_store_rec.store_name))
                AND coalesce(is_active, true) = true
              LIMIT 1;

              IF v_store.id IS NOT NULL THEN
                v_store_rec := v_store;
              ELSE
                -- Auto-provision for v_account_id
                INSERT INTO public.stores (
                  account_id,
                  store_name,
                  store_branch,
                  area_city,
                  province,
                  area_province,
                  island_group,
                  is_active,
                  status,
                  group_id
                ) VALUES (
                  v_account_id,
                  v_store_rec.store_name,
                  v_store_rec.store_branch,
                  v_store_rec.area_city,
                  v_store_rec.province,
                  v_store_rec.area_province,
                  v_store_rec.island_group,
                  true,
                  'active',
                  v_account.group_id
                ) RETURNING * INTO v_store_rec;
              END IF;
            END IF;
          END IF;

          IF v_store_rec.id IS NULL THEN
            RETURN jsonb_build_object(
              'ok', false,
              'error', 'invalid_store',
              'store_id', v_store_id,
              'message', 'One or more selected stores are invalid, inactive, or outside scope.'
            );
          END IF;

          IF v_store_rec.island_group IS NOT NULL
             AND NOT (v_store_rec.island_group = ANY(v_island_groups)) THEN
            v_island_groups := array_append(v_island_groups, v_store_rec.island_group);
          END IF;
        END IF;
      END LOOP;

      -- Island group validation (HARD BLOCK)
      IF array_length(v_island_groups, 1) > 1 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'island_group_span_violation',
          'island_groups', v_island_groups,
          'message',
            'Coverage Group cannot span multiple island groups. '
            'Create separate HC Requests per island group.'
        );
      END IF;

      v_island_group := CASE
        WHEN array_length(v_island_groups, 1) = 1 THEN v_island_groups[1]
        ELSE NULL
      END;

      v_store_id   := NULL;  -- store assignments reside in hc_request_stores
      v_store_name := NULL;

    ELSE
      -- Legacy path: coverage_group_id
      IF v_coverage_group_id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'coverage_group_required_for_roving', 'message', 'Coverage group ID is required for roving requests.');
      END IF;

      SELECT * INTO v_coverage_group
      FROM public.coverage_groups
      WHERE id = v_coverage_group_id
        AND account_id = v_account_id
        AND archived_at IS NULL;

      IF v_coverage_group.id IS NULL THEN
        RETURN jsonb_build_object('ok', false, 'error', 'invalid_reference', 'field', 'coverage_group_id', 'message', 'Coverage group not found.');
      END IF;

      IF v_coverage_group.position_id <> v_position_id THEN
        RETURN jsonb_build_object('ok', false, 'error', 'coverage_group_position_mismatch', 'message', 'Selected position does not match the coverage group position.');
      END IF;

      v_store_id   := NULL;
      v_store_name := v_coverage_group.coverage_code;
      v_island_group := NULL;
    END IF;
  END IF;

  SELECT * INTO v_group FROM public.groups WHERE id = v_account.group_id;

  INSERT INTO public.headcount_requests (
    account_id, store_id, position_id, proposed_position_title,
    employment_type, workforce_type, coverage_group_id, coverage_group_code_snapshot,
    area, city_municipality, request_type,
    headcount_needed, vacant_date, target_fill_date,
    urgency, reason,
    justification_document_path, justification_document_name,
    status,
    group_id, account_name_snapshot, store_name_snapshot,
    position_name_snapshot, group_name_snapshot,
    requested_by_user_id, requested_by_name, requested_by_role,
    island_group, source_new_store_request_id
  ) VALUES (
    v_account_id, v_store_id, v_position_id, v_proposed_position_title,
    coalesce(p_input->>'employment_type', initcap(v_workforce_type)),
    v_workforce_type,
    CASE WHEN v_workforce_type = 'roving' AND v_store_count = 0 THEN v_coverage_group_id ELSE NULL END,
    CASE WHEN v_workforce_type = 'roving' AND v_store_count = 0 THEN v_coverage_group.coverage_code ELSE NULL END,
    coalesce(p_input->>'area_province', p_input->>'area', v_coverage_group.area_name),
    nullif(trim(coalesce(p_input->>'area_city', '')), ''),
    coalesce(p_input->>'request_type', 'Replacement'),
    v_headcount_needed,
    nullif(p_input->>'vacant_date', '')::date,
    nullif(p_input->>'target_fill_date', '')::date,
    coalesce(p_input->>'urgency', 'Medium'),
    v_reason,
    nullif(trim(coalesce(p_input->>'justification_document_path', '')), ''),
    nullif(trim(coalesce(p_input->>'justification_document_name', '')), ''),
    'pending',
    v_account.group_id, v_account.account_name, v_store_name,
    coalesce(v_position.position_name, v_proposed_position_title), v_group.group_name,
    public.get_current_profile_id(), public.get_my_full_name(), v_role,
    v_island_group, v_source_nsr_id
  ) RETURNING id INTO v_request_id;

  -- Insert hc_request_stores rows (ADR-003 polymorphic store ingestion)
  IF v_store_count > 0 THEN
    v_sort_order := 0;
    FOR v_elem IN SELECT * FROM jsonb_array_elements(v_parsed_stores)
    LOOP
      IF (v_elem->>'is_new_store')::boolean = true THEN
        INSERT INTO public.hc_request_stores (
          request_id, store_id, is_new_store,
          store_name, area_province, area_city, island_group,
          store_name_snapshot, province_snapshot, city_snapshot, island_group_snapshot,
          sort_order
        ) VALUES (
          v_request_id, NULL, true,
          v_elem->>'store_name', v_elem->>'area_province', v_elem->>'area_city', v_elem->>'island_group',
          v_elem->>'store_name', v_elem->>'area_province', v_elem->>'area_city', v_elem->>'island_group',
          v_sort_order
        );
      ELSE
        v_store_id := (v_elem->>'store_id')::uuid;
        SELECT * INTO v_store_rec FROM public.stores WHERE id = v_store_id;

        -- If store belongs to another account, pick the provisioned/matched store for v_account_id if available
        IF v_store_rec.account_id <> v_account_id THEN
          SELECT * INTO v_store FROM public.stores
          WHERE account_id = v_account_id
            AND lower(trim(store_name)) = lower(trim(v_store_rec.store_name))
            AND coalesce(is_active, true) = true
          LIMIT 1;
          IF v_store.id IS NOT NULL THEN
            v_store_rec := v_store;
          END IF;
        END IF;

        INSERT INTO public.hc_request_stores (
          request_id, store_id, is_new_store,
          store_name, area_province, area_city, island_group,
          store_name_snapshot, province_snapshot, city_snapshot, island_group_snapshot,
          sort_order
        ) VALUES (
          v_request_id, v_store_rec.id, false,
          v_store_rec.store_name, COALESCE(v_store_rec.province, v_store_rec.area_province), v_store_rec.area_city, v_store_rec.island_group,
          v_store_rec.store_name, COALESCE(v_store_rec.province, v_store_rec.area_province), v_store_rec.area_city, v_store_rec.island_group,
          v_sort_order
        );
      END IF;
      v_sort_order := v_sort_order + 1;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'ok',              true,
    'request_id',      v_request_id,
    'status',          'pending',
    'workforce_type',  v_workforce_type,
    'store_count',     v_store_count,
    'island_group',    v_island_group
  );
END
$function$;

-- 3. Surgical diff on public.approve_headcount_request(uuid, text)
--    Guard against approving unresolved proposed positions (position_id IS NULL)
CREATE OR REPLACE FUNCTION public.approve_headcount_request(p_request_id uuid, p_remarks text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_req headcount_requests%ROWTYPE;
begin
  if not public.i_have_full_access() then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;

  select * into v_req from public.headcount_requests where id = p_request_id for update;
  if v_req.id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found');
  end if;
  if v_req.status not in ('pending', 'under_review') then
    return jsonb_build_object('ok', false, 'error', 'invalid_status_transition', 'current', v_req.status);
  end if;
  if v_req.position_id is null then
    return jsonb_build_object(
      'ok',      false,
      'error',   'position_unresolved',
      'message', 'Proposed position must be standardized and linked by Data Team before approval.'
    );
  end if;

  update public.headcount_requests
  set status                         = 'approved_pending_vcode',
      head_admin_approved_by_user_id = public.get_current_profile_id(),
      head_admin_approved_by_name    = public.get_my_full_name(),
      head_admin_approved_at         = now(),
      head_admin_remarks             = p_remarks
  where id = p_request_id;

  return jsonb_build_object(
    'ok',         true,
    'request_id', p_request_id,
    'status',     'approved_pending_vcode'
  );
end
$function$;

REVOKE ALL ON FUNCTION public.approve_headcount_request(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_headcount_request(uuid, text) TO authenticated;

-- 4. Surgical diff on public.resolve_proposed_master_data(text, uuid, text)
--    Fixes actor resolution (get_current_profile_id / auth_user_id),
--    canonical role names ('Super Admin', 'Head Admin', 'Encoder'),
--    snapshot updates, and accounts.group_id NOT NULL requirement.
CREATE OR REPLACE FUNCTION public.resolve_proposed_master_data(
  p_request_type text,
  p_request_id uuid,
  p_official_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id uuid;
  v_is_data_team boolean := false;
  v_proposed_name text;
  v_normalized_name text;
  v_resolved_id uuid;
  v_resolved_name text;
  v_target_group_id uuid;
BEGIN
  v_actor_id := public.get_current_profile_id();

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE (up.id = v_actor_id OR up.auth_user_id = auth.uid())
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder', 'SA', 'HA')
      AND COALESCE(up.is_active, true) = true
      AND up.archived_at IS NULL
  ) INTO v_is_data_team;

  IF NOT v_is_data_team THEN
    RAISE EXCEPTION 'Permission denied: Data Team role (Super Admin, Head Admin, Encoder) required.'
      USING ERRCODE = '42501';
  END IF;

  IF p_request_type = 'headcount_request' THEN
    SELECT proposed_position_title INTO v_proposed_name
    FROM public.headcount_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'headcount_requests row % not found.', p_request_id
        USING ERRCODE = 'P0002';
    END IF;

    v_normalized_name := regexp_replace(trim(COALESCE(NULLIF(trim(p_official_name), ''), v_proposed_name)), '\s+', ' ', 'g');
    IF v_normalized_name IS NULL OR length(v_normalized_name) < 3 THEN
      RAISE EXCEPTION 'Resolved position title must be at least 3 characters.'
        USING ERRCODE = '22023';
    END IF;

    SELECT id, position_name INTO v_resolved_id, v_resolved_name
    FROM public.positions
    WHERE lower(regexp_replace(trim(position_name), '\s+', ' ', 'g')) = lower(v_normalized_name)
    LIMIT 1;

    IF v_resolved_id IS NOT NULL THEN
      UPDATE public.positions
      SET is_active = true,
          status = 'Active'
      WHERE id = v_resolved_id
        AND COALESCE(is_active, true) = false;
    ELSE
      INSERT INTO public.positions (position_name)
      VALUES (v_normalized_name)
      RETURNING id INTO v_resolved_id;
      v_resolved_name := v_normalized_name;
    END IF;

    -- Link official position_id while leaving proposed_position_title intact for audit
    UPDATE public.headcount_requests
    SET position_id = v_resolved_id,
        position_name_snapshot = v_resolved_name,
        updated_at = now()
    WHERE id = p_request_id;

  ELSIF p_request_type = 'new_store_request' THEN
    SELECT proposed_mother_account_name, group_id
    INTO v_proposed_name, v_target_group_id
    FROM public.new_store_requests
    WHERE id = p_request_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'new_store_requests row % not found.', p_request_id
        USING ERRCODE = 'P0002';
    END IF;

    v_normalized_name := regexp_replace(trim(COALESCE(NULLIF(trim(p_official_name), ''), v_proposed_name)), '\s+', ' ', 'g');
    IF v_normalized_name IS NULL OR length(v_normalized_name) < 3 THEN
      RAISE EXCEPTION 'Resolved account name must be at least 3 characters.'
        USING ERRCODE = '22023';
    END IF;

    SELECT id, account_name INTO v_resolved_id, v_resolved_name
    FROM public.accounts
    WHERE lower(regexp_replace(trim(account_name), '\s+', ' ', 'g')) = lower(v_normalized_name)
    LIMIT 1;

    IF v_resolved_id IS NULL THEN
      IF v_target_group_id IS NULL THEN
        SELECT id INTO v_target_group_id
        FROM public.groups
        WHERE lower(trim(group_name)) = 'global hq'
          AND COALESCE(is_archived, false) = false
        LIMIT 1;
      END IF;
      IF v_target_group_id IS NULL THEN
        SELECT id INTO v_target_group_id
        FROM public.groups
        WHERE COALESCE(is_archived, false) = false
        ORDER BY created_at ASC NULLS LAST, id ASC
        LIMIT 1;
      END IF;
      IF v_target_group_id IS NULL THEN
        RAISE EXCEPTION 'Cannot create new account without an active group_id.'
          USING ERRCODE = '22023';
      END IF;

      INSERT INTO public.accounts (account_name, group_id)
      VALUES (v_normalized_name, v_target_group_id)
      RETURNING id INTO v_resolved_id;
      v_resolved_name := v_normalized_name;
    END IF;

    -- Link official account_id while leaving proposed_mother_account_name intact for audit
    UPDATE public.new_store_requests
    SET account_id = v_resolved_id,
        account_name = v_resolved_name,
        group_id = COALESCE(group_id, v_target_group_id),
        updated_at = now()
    WHERE id = p_request_id;

  ELSE
    RAISE EXCEPTION 'Unsupported request_type: %. Expected headcount_request or new_store_request.', p_request_type
      USING ERRCODE = '22023';
  END IF;

  RETURN jsonb_build_object(
    'request_type', p_request_type,
    'request_id', p_request_id,
    'resolved_id', v_resolved_id,
    'resolved_name', v_resolved_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_proposed_master_data(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_proposed_master_data(text, uuid, text) TO authenticated;

COMMIT;
