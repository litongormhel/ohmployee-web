-- ============================================================================
-- Migration: 20262701000021_feature_plan_master_rates_penalties.sql
-- Purpose  : Consolidated Feature Plan Migration
--            Priority 1: Master Data "Request-Only" Pattern (Positions & Accounts)
--            Priority 2: Decoupled Rates Engine (DOLE Wages vs. Allowances)
--            Priority 3: Vacancy Penalty Automation & Reliever Override
-- ============================================================================

BEGIN;

-- ============================================================================
-- PRIORITY 1: Master Data "Request-Only" Pattern (Positions & Accounts)
-- ============================================================================

-- 1.1 Add proposed_* columns to request tables
ALTER TABLE public.headcount_requests
  ADD COLUMN IF NOT EXISTS proposed_position_title text;

ALTER TABLE public.new_store_requests
  ADD COLUMN IF NOT EXISTS proposed_mother_account_name text;

-- 1.2 CHECK constraints (NOT VALID for legacy row safety)
ALTER TABLE public.headcount_requests
  DROP CONSTRAINT IF EXISTS chk_hc_req_position_or_proposed;

ALTER TABLE public.headcount_requests
  ADD CONSTRAINT chk_hc_req_position_or_proposed
  CHECK (
    position_id IS NOT NULL
    OR (proposed_position_title IS NOT NULL AND length(trim(proposed_position_title)) >= 3)
  ) NOT VALID;

ALTER TABLE public.headcount_requests
  DROP CONSTRAINT IF EXISTS chk_hc_req_approved_requires_position;

ALTER TABLE public.headcount_requests
  ADD CONSTRAINT chk_hc_req_approved_requires_position
  CHECK (
    status <> 'Approved' OR position_id IS NOT NULL
  ) NOT VALID;

ALTER TABLE public.new_store_requests
  DROP CONSTRAINT IF EXISTS chk_nsr_account_or_proposed;

ALTER TABLE public.new_store_requests
  ADD CONSTRAINT chk_nsr_account_or_proposed
  CHECK (
    account_id IS NOT NULL
    OR (proposed_mother_account_name IS NOT NULL AND length(trim(proposed_mother_account_name)) >= 3)
  ) NOT VALID;

-- 1.3 Pre-index data cleansing: disambiguate any existing case/whitespace duplicates
--     keeping the oldest record intact and suffixing newer duplicates.
DO $$
DECLARE
  v_rec record;
BEGIN
  -- Cleanse duplicate positions.position_name
  FOR v_rec IN
    SELECT id, position_name,
           ROW_NUMBER() OVER (
             PARTITION BY lower(regexp_replace(trim(position_name), '\s+', ' ', 'g'))
             ORDER BY created_at ASC NULLS LAST, id ASC
           ) AS rn
    FROM public.positions
    WHERE position_name IS NOT NULL
  LOOP
    IF v_rec.rn > 1 THEN
      UPDATE public.positions
      SET position_name = trim(v_rec.position_name) || ' (DUP-' || substr(v_rec.id::text, 1, 6) || ')'
      WHERE id = v_rec.id;
    END IF;
  END LOOP;

  -- Cleanse duplicate accounts.account_name
  FOR v_rec IN
    SELECT id, account_name,
           ROW_NUMBER() OVER (
             PARTITION BY lower(regexp_replace(trim(account_name), '\s+', ' ', 'g'))
             ORDER BY created_at ASC NULLS LAST, id ASC
           ) AS rn
    FROM public.accounts
    WHERE account_name IS NOT NULL
  LOOP
    IF v_rec.rn > 1 THEN
      UPDATE public.accounts
      SET account_name = trim(v_rec.account_name) || ' (DUP-' || substr(v_rec.id::text, 1, 6) || ')'
      WHERE id = v_rec.id;
    END IF;
  END LOOP;
END $$;

-- 1.4 Case-insensitive, whitespace-normalized UNIQUE indexes
CREATE UNIQUE INDEX IF NOT EXISTS uq_positions_title_normalized
  ON public.positions (lower(regexp_replace(trim(position_name), '\s+', ' ', 'g')));

CREATE UNIQUE INDEX IF NOT EXISTS uq_accounts_name_normalized
  ON public.accounts (lower(regexp_replace(trim(account_name), '\s+', ' ', 'g')));

-- 1.5 Atomic RPC: resolve_proposed_master_data (Data Team only)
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
BEGIN
  v_actor_id := auth.uid();

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.id = v_actor_id
      AND r.role_name IN ('SA', 'HA', 'Encoder')
      AND COALESCE(up.is_active, true) = true
      AND up.archived_at IS NULL
  ) INTO v_is_data_team;

  IF NOT v_is_data_team THEN
    RAISE EXCEPTION 'Permission denied: Data Team role (SA, HA, Encoder) required.'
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

    SELECT id INTO v_resolved_id
    FROM public.positions
    WHERE lower(regexp_replace(trim(position_name), '\s+', ' ', 'g')) = lower(v_normalized_name)
    LIMIT 1;

    IF v_resolved_id IS NULL THEN
      INSERT INTO public.positions (position_name)
      VALUES (v_normalized_name)
      RETURNING id INTO v_resolved_id;
    END IF;

    -- Link official position_id while leaving proposed_position_title intact for audit
    UPDATE public.headcount_requests
    SET position_id = v_resolved_id,
        updated_at = now()
    WHERE id = p_request_id;

  ELSIF p_request_type = 'new_store_request' THEN
    SELECT proposed_mother_account_name INTO v_proposed_name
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

    SELECT id INTO v_resolved_id
    FROM public.accounts
    WHERE lower(regexp_replace(trim(account_name), '\s+', ' ', 'g')) = lower(v_normalized_name)
    LIMIT 1;

    IF v_resolved_id IS NULL THEN
      INSERT INTO public.accounts (account_name)
      VALUES (v_normalized_name)
      RETURNING id INTO v_resolved_id;
    END IF;

    -- Link official account_id while leaving proposed_mother_account_name intact for audit
    UPDATE public.new_store_requests
    SET account_id = v_resolved_id,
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
    'resolved_name', v_normalized_name
  );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_proposed_master_data(text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_proposed_master_data(text, uuid, text) TO authenticated;


-- ============================================================================
-- PRIORITY 2: Decoupled Rates Engine (DOLE Wages vs. Allowances)
-- ============================================================================

-- 2.1 Regional Base Rates (Data Team CRUD)
CREATE TABLE IF NOT EXISTS public.regional_base_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  region_name text NOT NULL,
  daily_base_rate numeric(12, 2) NOT NULL CHECK (daily_base_rate >= 0),
  effective_date date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_regional_base_rates_region_effective UNIQUE (region_name, effective_date)
);

ALTER TABLE public.regional_base_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS regional_base_rates_select_authenticated ON public.regional_base_rates;
CREATE POLICY regional_base_rates_select_authenticated
  ON public.regional_base_rates
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS regional_base_rates_data_team_all ON public.regional_base_rates;
CREATE POLICY regional_base_rates_data_team_all
  ON public.regional_base_rates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

-- 2.2 Account Allowances (Ops INSERT/UPDATE + Audit Trail; Data Team Full CRUD)
CREATE TABLE IF NOT EXISTS public.account_allowances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mother_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  allowance_amount numeric(12, 2) NOT NULL CHECK (allowance_amount >= 0),
  allowance_type text NOT NULL CHECK (length(trim(allowance_type)) > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_account_allowances_account_type UNIQUE (mother_account_id, allowance_type)
);

ALTER TABLE public.account_allowances ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS account_allowances_select_authenticated ON public.account_allowances;
CREATE POLICY account_allowances_select_authenticated
  ON public.account_allowances
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS account_allowances_ops_insert ON public.account_allowances;
CREATE POLICY account_allowances_ops_insert
  ON public.account_allowances
  FOR INSERT
  TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('OM', 'TL', 'ATL', 'HRCO', 'SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

DROP POLICY IF EXISTS account_allowances_ops_update ON public.account_allowances;
CREATE POLICY account_allowances_ops_update
  ON public.account_allowances
  FOR UPDATE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('OM', 'TL', 'ATL', 'HRCO', 'SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('OM', 'TL', 'ATL', 'HRCO', 'SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

DROP POLICY IF EXISTS account_allowances_data_team_delete ON public.account_allowances;
CREATE POLICY account_allowances_data_team_delete
  ON public.account_allowances
  FOR DELETE
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

-- 2.3 Audit trail trigger on account_allowances (Rule #2 safe actor resolution)
CREATE OR REPLACE FUNCTION public.fn_audit_account_allowances()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_actor_id uuid;
BEGIN
  v_actor_id := public.resolve_audit_actor_id();

  INSERT INTO public.audit_logs (
    table_name,
    record_id,
    action,
    old_data,
    new_data,
    actor_id,
    created_at
  )
  VALUES (
    'account_allowances',
    NEW.id,
    TG_OP,
    CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END,
    to_jsonb(NEW),
    v_actor_id,
    now()
  );

  RETURN NEW;
EXCEPTION
  WHEN foreign_key_violation THEN
    INSERT INTO public.audit_logs (
      table_name,
      record_id,
      action,
      old_data,
      new_data,
      actor_id,
      created_at
    )
    VALUES (
      'account_allowances',
      NEW.id,
      TG_OP,
      CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END,
      to_jsonb(NEW),
      NULL,
      now()
    );
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_account_allowances ON public.account_allowances;
CREATE TRIGGER trg_audit_account_allowances
  AFTER INSERT OR UPDATE ON public.account_allowances
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_audit_account_allowances();


-- ============================================================================
-- PRIORITY 3: Vacancy Penalty Automation & Reliever Override
-- ============================================================================

-- 3.1 Mother Account Penalties with Effective Dating
CREATE TABLE IF NOT EXISTS public.mother_account_penalties (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mother_account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  penalty_amount numeric(12, 2) NOT NULL CHECK (penalty_amount >= 0),
  start_date date NOT NULL,
  end_date date NULL,
  grace_period_days integer NOT NULL DEFAULT 0 CHECK (grace_period_days >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_mother_account_penalties_date_range
    CHECK (end_date IS NULL OR end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_mother_account_penalties_lookup
  ON public.mother_account_penalties (mother_account_id, start_date DESC, end_date);

ALTER TABLE public.mother_account_penalties ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mother_account_penalties_select_authenticated ON public.mother_account_penalties;
CREATE POLICY mother_account_penalties_select_authenticated
  ON public.mother_account_penalties
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS mother_account_penalties_data_team_all ON public.mother_account_penalties;
CREATE POLICY mother_account_penalties_data_team_all
  ON public.mother_account_penalties
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.id = auth.uid()
        AND r.role_name IN ('SA', 'HA', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

-- 3.2 Daily Penalty Calculation Function with Reliever Override
CREATE OR REPLACE FUNCTION public.calculate_vacancy_daily_penalty(
  p_vacancy_id uuid,
  p_target_date date DEFAULT CURRENT_DATE,
  p_reliever_deployed boolean DEFAULT false
)
RETURNS TABLE (
  vacancy_id uuid,
  target_date date,
  penalty_charge numeric(12, 2),
  penalty_tag text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id uuid;
  v_vacant_date date;
  v_vacancy_status text;
  v_penalty_amount numeric(12, 2) := 0.00;
  v_grace_days integer := 0;
BEGIN
  SELECT v.account_id, v.vacant_date::date, v.status
  INTO v_account_id, v_vacant_date, v_vacancy_status
  FROM public.vacancies v
  WHERE v.id = p_vacancy_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vacancy % not found.', p_vacancy_id
      USING ERRCODE = 'P0002';
  END IF;

  -- Reliever Rule: IF Vacant AND Reliever_Deployed == TRUE -> P0.00 + "Covered by Reliever"
  IF COALESCE(p_reliever_deployed, false) = true THEN
    RETURN QUERY SELECT p_vacancy_id, p_target_date, 0.00::numeric(12, 2), 'Covered by Reliever'::text;
    RETURN;
  END IF;

  -- Lookup effective-dated penalty for the mother account on p_target_date
  SELECT map.penalty_amount, map.grace_period_days
  INTO v_penalty_amount, v_grace_days
  FROM public.mother_account_penalties map
  WHERE map.mother_account_id = v_account_id
    AND map.start_date <= p_target_date
    AND (map.end_date IS NULL OR map.end_date >= p_target_date)
  ORDER BY map.start_date DESC
  LIMIT 1;

  IF v_penalty_amount IS NULL THEN
    RETURN QUERY SELECT p_vacancy_id, p_target_date, 0.00::numeric(12, 2), 'No Active Penalty Rate'::text;
    RETURN;
  END IF;

  -- Grace period check
  IF v_vacant_date IS NOT NULL AND (p_target_date - v_vacant_date) < v_grace_days THEN
    RETURN QUERY SELECT p_vacancy_id, p_target_date, 0.00::numeric(12, 2), 'Within Grace Period'::text;
    RETURN;
  END IF;

  RETURN QUERY SELECT p_vacancy_id, p_target_date, v_penalty_amount, 'Penalty Applied'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.calculate_vacancy_daily_penalty(uuid, date, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.calculate_vacancy_daily_penalty(uuid, date, boolean) TO authenticated;

COMMIT;
