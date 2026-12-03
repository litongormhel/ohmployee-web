-- ============================================================================
-- Migration: 20262701000053_fix_resolve_proposed_position_account_mapping.sql
-- Purpose:   Ensure resolve_proposed_master_data('headcount_request', ...)
--            links the resolved position_id to the request's account_id in
--            public.account_positions so it appears in get_positions_by_account
--            (v_account_position_options) for future HC requests.
--            Also backfills any previously resolved headcount_requests missing
--            their account_positions mapping.
-- ============================================================================

BEGIN;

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
  v_target_account_id uuid;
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
    SELECT proposed_position_title, account_id
    INTO v_proposed_name, v_target_account_id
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

    -- Ensure the resolved position is mapped to the request's account so it appears
    -- in get_positions_by_account / v_account_position_options for future HC requests.
    IF v_target_account_id IS NOT NULL THEN
      INSERT INTO public.account_positions (account_id, position_id)
      VALUES (v_target_account_id, v_resolved_id)
      ON CONFLICT DO NOTHING;
    END IF;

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

-- One-time idempotent backfill for previously resolved headcount_requests
INSERT INTO public.account_positions (account_id, position_id)
SELECT DISTINCT hr.account_id, hr.position_id
FROM public.headcount_requests hr
JOIN public.accounts a ON a.id = hr.account_id
JOIN public.positions p ON p.id = hr.position_id
WHERE hr.account_id IS NOT NULL
  AND hr.position_id IS NOT NULL
ON CONFLICT DO NOTHING;

COMMIT;
