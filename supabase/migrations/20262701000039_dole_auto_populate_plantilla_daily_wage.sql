-- Auto-populate public.plantilla.rate and dole_wage_order_id from DOLE Wage Orders
-- when rate is NULL or 0 (preserves explicit non-zero Import Plantilla / custom rates).
-- Generated via npm run db:new

-- 1. Trigger function: auto-fill rate & dole_wage_order_id on INSERT if rate is NULL/0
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
BEGIN
  IF NEW.rate IS NOT NULL AND NEW.rate > 0 THEN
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
        NEW.rate := v_dole.base_rate;
        NEW.dole_wage_order_id := COALESCE(NEW.dole_wage_order_id, v_dole.id);
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_plantilla_auto_dole_rate ON public.plantilla;
CREATE TRIGGER trg_plantilla_auto_dole_rate
  BEFORE INSERT ON public.plantilla
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_plantilla_auto_dole_rate();

-- 2. One-time safe backfill for existing Active / On Leave / Floating rows with blank/0 rate
UPDATE public.plantilla p
SET
  rate = d.base_rate,
  dole_wage_order_id = COALESCE(p.dole_wage_order_id, d.id)
FROM public.stores s
CROSS JOIN LATERAL public.fn_resolve_dole_wage_order(s.area_province, s.area_city) d
WHERE p.store_id = s.id
  AND (p.rate IS NULL OR p.rate = 0)
  AND p.status IN ('Active', 'On Leave', 'Floating');
