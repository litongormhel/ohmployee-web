-- Fix ADR-004 Table Grants, users_profile.auth_user_id Join, and Canonical Data Team Role Names
-- Generated via npm run db:new

-- 1. Grant table privileges to authenticated & service_role (PostgREST requires explicit table grants)
GRANT SELECT, INSERT, UPDATE, DELETE ON public.dole_wage_orders TO authenticated, service_role;
GRANT SELECT ON public.dole_region_area_map TO authenticated, service_role;
GRANT SELECT ON public.account_position_requests TO authenticated, service_role;

-- 2. Fix Data Team write RLS policy on public.dole_wage_orders
--    Uses up.auth_user_id = auth.uid() and canonical role names ('Super Admin', 'Head Admin', 'Encoder')
DROP POLICY IF EXISTS dole_wage_orders_write_data_team ON public.dole_wage_orders;
CREATE POLICY dole_wage_orders_write_data_team
  ON public.dole_wage_orders
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
    )
  );

-- 3. Surgical diff on public.process_position_request:
--    Fix up.auth_user_id = auth.uid() and canonical Data Team role names ('Super Admin', 'Head Admin', 'Encoder')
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
  v_is_data_team boolean;
  v_pos_id uuid := p_linked_position_id;
  v_formatted_title text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.auth_user_id = auth.uid()
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
  ) INTO v_is_data_team;

  IF NOT v_is_data_team THEN
    RAISE EXCEPTION 'Only Data Team (Super Admin, Head Admin, Encoder) can process position requests' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM public.account_position_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Position request not found' USING ERRCODE = 'P0002';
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

GRANT EXECUTE ON FUNCTION public.process_position_request(uuid, text, uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.submit_position_request(uuid, text, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_vacancy_penalties(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fn_resolve_dole_wage_order(text, text) TO authenticated, service_role;
