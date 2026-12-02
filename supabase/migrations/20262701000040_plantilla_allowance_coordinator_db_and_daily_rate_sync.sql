-- Plantilla Allowance, Coordinator DB, Daily Rate Sync & Work Terms Update RPC
-- Generated via npm run db:new

-- 1. Add allowance column to public.plantilla
ALTER TABLE public.plantilla
  ADD COLUMN IF NOT EXISTS allowance numeric NOT NULL DEFAULT 0;

-- 2. Update auto-DOLE trigger to populate BOTH daily_rate and rate when blank/0
CREATE OR REPLACE FUNCTION public.fn_plantilla_auto_dole_rate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_province text;
  v_city text;
  v_dole record;
  v_existing numeric;
BEGIN
  v_existing := COALESCE(NULLIF(NEW.daily_rate, 0), NULLIF(NEW.rate, 0));

  IF v_existing IS NOT NULL AND v_existing > 0 THEN
    NEW.daily_rate := v_existing;
    NEW.rate := v_existing;
    RETURN NEW;
  END IF;

  IF NEW.store_id IS NOT NULL THEN
    SELECT s.area_province, s.area_city
    INTO v_province, v_city
    FROM public.stores s
    WHERE s.id = NEW.store_id
    LIMIT 1;

    IF FOUND THEN
      SELECT d.id, d.base_rate
      INTO v_dole
      FROM public.fn_resolve_dole_wage_order(v_province, v_city) d
      LIMIT 1;

      IF FOUND THEN
        NEW.daily_rate := v_dole.base_rate;
        NEW.rate := v_dole.base_rate;
        NEW.dole_wage_order_id := COALESCE(NEW.dole_wage_order_id, v_dole.id);
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

-- 3. Sync existing plantilla.daily_rate from rate (and DOLE fallback if both blank/0)
UPDATE public.plantilla
SET daily_rate = rate
WHERE (daily_rate IS NULL OR daily_rate = 0)
  AND rate IS NOT NULL
  AND rate > 0;

UPDATE public.plantilla p
SET
  daily_rate = d.base_rate,
  rate = d.base_rate,
  dole_wage_order_id = COALESCE(p.dole_wage_order_id, d.id)
FROM public.stores s
CROSS JOIN LATERAL public.fn_resolve_dole_wage_order(s.area_province, s.area_city) d
WHERE p.store_id = s.id
  AND (p.daily_rate IS NULL OR p.daily_rate = 0)
  AND p.status IN ('Active', 'On Leave', 'Floating');

-- 4. Create public.coordinator_db (seeded from Plantilla Import coordinators)
CREATE TABLE IF NOT EXISTS public.coordinator_db (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_coordinator_db_name_lower
  ON public.coordinator_db (lower(trim(name)));

ALTER TABLE public.coordinator_db ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT, UPDATE ON public.coordinator_db TO authenticated, service_role;

DROP POLICY IF EXISTS coordinator_db_select_authenticated ON public.coordinator_db;
CREATE POLICY coordinator_db_select_authenticated
  ON public.coordinator_db
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS coordinator_db_write_ops_and_data ON public.coordinator_db;
CREATE POLICY coordinator_db_write_ops_and_data
  ON public.coordinator_db
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Operations Manager', 'HRCO', 'ATL', 'TL', 'Encoder')
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Operations Manager', 'HRCO', 'ATL', 'TL', 'Encoder')
    )
  );

-- Seed coordinator_db from existing distinct non-empty plantilla.coordinator values
INSERT INTO public.coordinator_db (name, is_active)
SELECT DISTINCT trim(coordinator), true
FROM public.plantilla
WHERE coordinator IS NOT NULL
  AND trim(coordinator) <> ''
ON CONFLICT (lower(trim(name))) DO NOTHING;

-- 5. RPC: update_plantilla_work_terms (Daily Wage, Allowance, Assigned Coordinator)
CREATE OR REPLACE FUNCTION public.update_plantilla_work_terms(
  p_plantilla_id uuid,
  p_daily_rate numeric DEFAULT NULL,
  p_allowance numeric DEFAULT NULL,
  p_coordinator_name text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed boolean;
  v_clean_coord text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.auth_user_id = auth.uid()
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Operations Manager', 'HRCO', 'ATL', 'TL', 'Encoder')
  ) INTO v_allowed;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Unauthorized: Ops or Data Team role required' USING ERRCODE = '42501';
  END IF;

  IF p_daily_rate IS NOT NULL AND p_daily_rate < 0 THEN
    RAISE EXCEPTION 'Daily wage cannot be negative' USING ERRCODE = '22023';
  END IF;

  IF p_allowance IS NOT NULL AND p_allowance < 0 THEN
    RAISE EXCEPTION 'Allowance cannot be negative' USING ERRCODE = '22023';
  END IF;

  IF p_coordinator_name IS NOT NULL THEN
    v_clean_coord := NULLIF(trim(p_coordinator_name), '');
    IF v_clean_coord IS NOT NULL THEN
      INSERT INTO public.coordinator_db (name, is_active)
      VALUES (v_clean_coord, true)
      ON CONFLICT (lower(trim(name))) DO NOTHING;
    END IF;
  END IF;

  UPDATE public.plantilla
  SET
    daily_rate = COALESCE(p_daily_rate, daily_rate),
    rate = COALESCE(p_daily_rate, rate),
    allowance = COALESCE(p_allowance, allowance),
    coordinator = CASE
      WHEN p_coordinator_name IS NOT NULL THEN v_clean_coord
      ELSE coordinator
    END,
    updated_at = now()
  WHERE id = p_plantilla_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plantilla record not found' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'plantilla_id', p_plantilla_id,
    'daily_rate', p_daily_rate,
    'allowance', p_allowance,
    'coordinator', v_clean_coord
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.update_plantilla_work_terms(uuid, numeric, numeric, text) TO authenticated, service_role;
