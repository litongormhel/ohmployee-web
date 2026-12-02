-- Update DOLE Wage Orders to Official 2025-2026 NWPC Rates (nwpc.dole.gov.ph)
-- Generated via npm run db:new

-- 1. Deactivate old 2024 seed orders
UPDATE public.dole_wage_orders
SET is_active = false, updated_at = now()
WHERE wage_order_number IN (
  'NCR-25', 'RB-CAR-23', 'RB-I-23', 'RB-II-23', 'RB-III-25', 'RB-IVA-21',
  'RB-IVB-11', 'RB-V-21', 'RB-VI-28', 'RB-VII-25', 'RB-VIII-24', 'RB-IX-23',
  'RB-X-23', 'RB-XI-22', 'RB-XII-24', 'RB-XIII-19', 'BARMM-03'
);

-- 2. Upsert all 17 current 2025-2026 NWPC Non-Agriculture Regional Wage Orders
INSERT INTO public.dole_wage_orders (region, wage_order_number, base_rate, standard_allowance, effective_date, is_active)
VALUES
  ('NCR',         'NCR-28',          755.00, 0.00, '2026-09-26', true),
  ('CAR',         'RB-CAR-24',       505.00, 0.00, '2025-12-30', true),
  ('Region I',    'RB-I-25',         545.00, 0.00, '2026-12-14', true),
  ('Region II',   'RTWPB II-24',     500.00, 0.00, '2026-01-03', true),
  ('Region III',  'RBIII-26',        600.00, 0.00, '2026-04-16', true),
  ('Region IV-A', 'IVA-23',          645.00, 0.00, '2026-10-26', true),
  ('Region IV-B', 'RB-MIMAROPA-13',  455.00, 0.00, '2026-01-01', true),
  ('Region V',    'RBV-23',          480.00, 0.00, '2026-12-01', true),
  ('Region VI',   'RB VI-30',        590.00, 0.00, '2026-11-20', true),
  ('Region VII',  'ROVII-27',        582.00, 0.00, '2026-10-14', true),
  ('Region VIII', 'RB VIII-25',      470.00, 0.00, '2026-06-01', true),
  ('Region IX',   'RIX-24',          464.00, 0.00, '2026-06-01', true),
  ('Region X',    'RX-24',           500.00, 0.00, '2026-05-01', true),
  ('Region XI',   'RB XI-24',        540.00, 0.00, '2026-09-01', true),
  ('Region XII',  'RB XII-26',       476.00, 0.00, '2026-11-22', true),
  ('Region XIII', 'RXIII-20',        475.00, 0.00, '2026-05-01', true),
  ('BARMM',       'BARMM-05',        461.00, 0.00, '2026-12-01', true)
ON CONFLICT (region, wage_order_number) DO UPDATE
SET
  base_rate = EXCLUDED.base_rate,
  effective_date = EXCLUDED.effective_date,
  is_active = true,
  updated_at = now();

-- 3. Re-sync ONLY plantilla rows previously auto-filled via dole_wage_order_id (preserves custom Import Plantilla rates)
UPDATE public.plantilla p
SET
  daily_rate = new_dole.base_rate,
  rate = new_dole.base_rate,
  dole_wage_order_id = new_dole.id,
  updated_at = now()
FROM public.dole_wage_orders old_dole
JOIN public.dole_wage_orders new_dole
  ON new_dole.region = old_dole.region
 AND new_dole.is_active = true
WHERE p.dole_wage_order_id = old_dole.id
  AND old_dole.is_active = false;

-- 4. Clean up superseded 2024 seed rows now that no plantilla row references them
DELETE FROM public.dole_wage_orders
WHERE is_active = false
  AND wage_order_number IN (
    'NCR-25', 'RB-CAR-23', 'RB-I-23', 'RB-II-23', 'RB-III-25', 'RB-IVA-21',
    'RB-IVB-11', 'RB-V-21', 'RB-VI-28', 'RB-VII-25', 'RB-VIII-24', 'RB-IX-23',
    'RB-X-23', 'RB-XI-22', 'RB-XII-24', 'RB-XIII-19', 'BARMM-03'
  );
