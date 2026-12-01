-- ADR-004: Vacancy Penalties by Mother Account, DOLE Wage Orders & Rates, and Self-Service Position Requests
-- Generated via npm run db:new

-- ============================================================================
-- ITEM 1: Vacancy Penalties by Mother Account
-- ============================================================================
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS default_vacancy_penalty_rate numeric NOT NULL DEFAULT 0;

CREATE OR REPLACE FUNCTION public.get_vacancy_penalties(
  p_account_id uuid DEFAULT NULL,
  p_month text DEFAULT NULL
)
RETURNS TABLE (
  account_id uuid,
  account_name text,
  store_id uuid,
  store_name text,
  vcode text,
  "position" text,
  daily_rate numeric,
  total_vacant_days bigint,
  covered_days bigint,
  uncovered_days bigint,
  total_penalty numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_month text := COALESCE(NULLIF(trim(p_month), ''), to_char(CURRENT_DATE, 'YYYY-MM'));
  v_m_start date;
  v_m_end date;
BEGIN
  v_m_start := to_date(v_month || '-01', 'YYYY-MM-DD');
  v_m_end := LEAST((v_m_start + INTERVAL '1 month - 1 day')::date, CURRENT_DATE);

  IF v_m_end < v_m_start THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH vacant_days AS (
    SELECT
      v.id AS vacancy_id,
      v.account_id,
      a.name AS account_name,
      v.store_id,
      COALESCE(s.name, v.store_name, 'Unknown Store') AS store_name,
      v.vcode,
      COALESCE(v.position, 'Unassigned Position') AS "position",
      COALESCE(a.default_vacancy_penalty_rate, 0) AS daily_rate,
      gs::date AS day_date
    FROM public.vacancies v
    JOIN public.accounts a ON a.id = v.account_id
    LEFT JOIN public.stores s ON s.id = v.store_id
    CROSS JOIN LATERAL generate_series(
      GREATEST(COALESCE(v.vacant_date::date, v.created_at::date), v_m_start),
      v_m_end,
      INTERVAL '1 day'
    ) AS gs
    WHERE (p_account_id IS NULL OR v.account_id = p_account_id)
      AND COALESCE(v.is_archived, false) = false
      AND v.status = 'Open'
  ),
  day_coverage AS (
    SELECT
      vd.*,
      EXISTS (
        SELECT 1
        FROM public.workforce_assignments wa
        WHERE wa.status IN ('Active', 'Approved')
          AND vd.day_date BETWEEN wa.start_date AND wa.end_date
          AND (
            wa.covered_vacancy_id = vd.vacancy_id
            OR (
              wa.covered_vacancy_id IS NULL
              AND wa.assigned_store_id = vd.store_id
              AND wa.deployment_type = 'Reliever'
            )
          )
      ) AS is_covered
    FROM vacant_days vd
  )
  SELECT
    dc.account_id,
    dc.account_name,
    dc.store_id,
    dc.store_name,
    dc.vcode,
    dc."position",
    dc.daily_rate,
    COUNT(*)::bigint AS total_vacant_days,
    COUNT(*) FILTER (WHERE dc.is_covered)::bigint AS covered_days,
    COUNT(*) FILTER (WHERE NOT dc.is_covered)::bigint AS uncovered_days,
    (COUNT(*) FILTER (WHERE NOT dc.is_covered) * dc.daily_rate)::numeric AS total_penalty
  FROM day_coverage dc
  GROUP BY dc.account_id, dc.account_name, dc.store_id, dc.store_name, dc.vcode, dc."position", dc.daily_rate
  ORDER BY dc.account_name, dc.store_name, dc."position";
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_vacancy_penalties(uuid, text) TO authenticated;

-- ============================================================================
-- ITEM 2: DOLE Wage Orders & Rates
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.dole_wage_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region text NOT NULL,
  wage_order_number text NOT NULL,
  base_rate numeric NOT NULL DEFAULT 0,
  standard_allowance numeric NOT NULL DEFAULT 0,
  effective_date date NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_dole_wage_orders_region_number UNIQUE (region, wage_order_number)
);

ALTER TABLE public.dole_wage_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dole_wage_orders_select_authenticated ON public.dole_wage_orders;
CREATE POLICY dole_wage_orders_select_authenticated
  ON public.dole_wage_orders
  FOR SELECT
  TO authenticated
  USING (true);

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
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
    )
  );

ALTER TABLE public.plantilla
  ADD COLUMN IF NOT EXISTS dole_wage_order_id uuid REFERENCES public.dole_wage_orders(id) ON DELETE SET NULL;

-- ============================================================================
-- ITEM 3: Self-Service Position Requests
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.account_position_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  requested_position_name text NOT NULL,
  justification text NOT NULL,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending', 'Approved', 'Rejected')),
  linked_position_id uuid REFERENCES public.positions(id) ON DELETE SET NULL,
  requested_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  processed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  processed_at timestamptz,
  rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.account_position_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_position_requests_select_authenticated ON public.account_position_requests;
CREATE POLICY account_position_requests_select_authenticated
  ON public.account_position_requests
  FOR SELECT
  TO authenticated
  USING (true);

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

  IF p_account_id IS NULL THEN
    RAISE EXCEPTION 'Account ID is required' USING ERRCODE = '22023';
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

GRANT EXECUTE ON FUNCTION public.submit_position_request(uuid, text, text) TO authenticated;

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
    WHERE up.id = auth.uid()
      AND r.role_name IN ('SA', 'HA', 'Encoder')
  ) INTO v_is_data_team;

  IF NOT v_is_data_team THEN
    RAISE EXCEPTION 'Only Data Team (SA, HA, Encoder) can process position requests' USING ERRCODE = '42501';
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

GRANT EXECUTE ON FUNCTION public.process_position_request(uuid, text, uuid, text) TO authenticated;
