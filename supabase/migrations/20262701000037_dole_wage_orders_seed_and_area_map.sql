-- DOLE Wage Orders Pre-Seed & City/Area-to-Region Auto-Mapping
-- Generated via npm run db:new

-- 1. Pre-seed current PH DOLE Regional Minimum Wage Orders (Non-Agriculture / Retail-Service)
INSERT INTO public.dole_wage_orders (region, wage_order_number, base_rate, standard_allowance, effective_date, is_active)
VALUES
  ('NCR', 'NCR-25', 645.00, 0.00, '2024-07-17', true),
  ('CAR', 'RB-CAR-23', 470.00, 0.00, '2024-11-18', true),
  ('Region I', 'RB-I-23', 468.00, 0.00, '2024-11-07', true),
  ('Region II', 'RB-II-23', 480.00, 0.00, '2024-10-17', true),
  ('Region III', 'RB-III-25', 550.00, 0.00, '2024-10-17', true),
  ('Region IV-A', 'RB-IVA-21', 560.00, 0.00, '2024-09-30', true),
  ('Region IV-B', 'RB-IVB-11', 430.00, 0.00, '2024-12-23', true),
  ('Region V', 'RB-V-21', 415.00, 0.00, '2025-04-05', true),
  ('Region VI', 'RB-VI-28', 513.00, 0.00, '2024-11-17', true),
  ('Region VII', 'RB-VII-25', 501.00, 0.00, '2024-10-02', true),
  ('Region VIII', 'RB-VIII-24', 435.00, 0.00, '2024-12-02', true),
  ('Region IX', 'RB-IX-23', 415.00, 0.00, '2024-12-12', true),
  ('Region X', 'RB-X-23', 461.00, 0.00, '2025-01-12', true),
  ('Region XI', 'RB-XI-22', 481.00, 0.00, '2024-09-01', true),
  ('Region XII', 'RB-XII-24', 430.00, 0.00, '2024-11-17', true),
  ('Region XIII', 'RB-XIII-19', 435.00, 0.00, '2025-01-02', true),
  ('BARMM', 'BARMM-03', 361.00, 0.00, '2024-04-16', true)
ON CONFLICT (region, wage_order_number) DO NOTHING;

-- 2. Area/Province/City -> Region Mapping Table
CREATE TABLE IF NOT EXISTS public.dole_region_area_map (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  area_keyword text NOT NULL UNIQUE,
  region text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.dole_region_area_map ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS dole_region_area_map_select_authenticated ON public.dole_region_area_map;
CREATE POLICY dole_region_area_map_select_authenticated
  ON public.dole_region_area_map
  FOR SELECT
  TO authenticated
  USING (true);

INSERT INTO public.dole_region_area_map (area_keyword, region)
VALUES
  ('METRO MANILA', 'NCR'), ('NCR', 'NCR'), ('MANILA', 'NCR'), ('QUEZON CITY', 'NCR'),
  ('MAKATI', 'NCR'), ('TAGUIG', 'NCR'), ('PASIG', 'NCR'), ('MANDALUYONG', 'NCR'),
  ('PARANAQUE', 'NCR'), ('LAS PINAS', 'NCR'), ('MUNTINLUPA', 'NCR'), ('PASAY', 'NCR'),
  ('CALOOCAN', 'NCR'), ('MALABON', 'NCR'), ('NAVOTAS', 'NCR'), ('VALENZUELA', 'NCR'),
  ('MARIKINA', 'NCR'), ('SAN JUAN', 'NCR'), ('PATEROS', 'NCR'),
  ('BENGUET', 'CAR'), ('BAGUIO', 'CAR'), ('ABRA', 'CAR'), ('APAYAO', 'CAR'), ('IFUGAO', 'CAR'), ('KALINGA', 'CAR'), ('MOUNTAIN PROVINCE', 'CAR'),
  ('ILOCOS NORTE', 'Region I'), ('ILOCOS SUR', 'Region I'), ('LA UNION', 'Region I'), ('PANGASINAN', 'Region I'),
  ('CAGAYAN', 'Region II'), ('ISABELA', 'Region II'), ('NUEVA VIZCAYA', 'Region II'), ('QUIRINO', 'Region II'), ('BATANES', 'Region II'),
  ('BATAAN', 'Region III'), ('BULACAN', 'Region III'), ('NUEVA ECIJA', 'Region III'), ('PAMPANGA', 'Region III'), ('TARLAC', 'Region III'), ('ZAMBALES', 'Region III'), ('AURORA', 'Region III'), ('ANGELES', 'Region III'), ('OLONGAPO', 'Region III'),
  ('CAVITE', 'Region IV-A'), ('LAGUNA', 'Region IV-A'), ('BATANGAS', 'Region IV-A'), ('RIZAL', 'Region IV-A'), ('QUEZON', 'Region IV-A'), ('LUCENA', 'Region IV-A'),
  ('OCCIDENTAL MINDORO', 'Region IV-B'), ('ORIENTAL MINDORO', 'Region IV-B'), ('MARINDUQUE', 'Region IV-B'), ('ROMBLON', 'Region IV-B'), ('PALAWAN', 'Region IV-B'), ('PUERTO PRINCESA', 'Region IV-B'),
  ('ALBAY', 'Region V'), ('CAMARINES NORTE', 'Region V'), ('CAMARINES SUR', 'Region V'), ('CATANDUANES', 'Region V'), ('MASBATE', 'Region V'), ('SORSOGON', 'Region V'),
  ('AKLAN', 'Region VI'), ('ANTIQUE', 'Region VI'), ('CAPIZ', 'Region VI'), ('GUIMARAS', 'Region VI'), ('ILOILO', 'Region VI'), ('NEGROS OCCIDENTAL', 'Region VI'), ('BACOLOD', 'Region VI'),
  ('BOHOL', 'Region VII'), ('CEBU', 'Region VII'), ('NEGROS ORIENTAL', 'Region VII'), ('SIQUIJOR', 'Region VII'), ('LAPU-LAPU', 'Region VII'), ('MANDAUE', 'Region VII'),
  ('BILIRAN', 'Region VIII'), ('EASTERN SAMAR', 'Region VIII'), ('LEYTE', 'Region VIII'), ('NORTHERN SAMAR', 'Region VIII'), ('SAMAR', 'Region VIII'), ('SOUTHERN LEYTE', 'Region VIII'), ('TACLOBAN', 'Region VIII'),
  ('ZAMBOANGA DEL NORTE', 'Region IX'), ('ZAMBOANGA DEL SUR', 'Region IX'), ('ZAMBOANGA SIBUGAY', 'Region IX'), ('ZAMBOANGA', 'Region IX'),
  ('BUKIDNON', 'Region X'), ('CAMIGUIN', 'Region X'), ('LANAO DEL NORTE', 'Region X'), ('MISAMIS OCCIDENTAL', 'Region X'), ('MISAMIS ORIENTAL', 'Region X'), ('CAGAYAN DE ORO', 'Region X'), ('ILIGAN', 'Region X'),
  ('DAVAO DE ORO', 'Region XI'), ('DAVAO DEL NORTE', 'Region XI'), ('DAVAO DEL SUR', 'Region XI'), ('DAVAO OCCIDENTAL', 'Region XI'), ('DAVAO ORIENTAL', 'Region XI'), ('DAVAO', 'Region XI'),
  ('COTABATO', 'Region XII'), ('SARANGANI', 'Region XII'), ('SOUTH COTABATO', 'Region XII'), ('SULTAN KUDARAT', 'Region XII'), ('GENERAL SANTOS', 'Region XII'),
  ('AGUSAN DEL NORTE', 'Region XIII'), ('AGUSAN DEL SUR', 'Region XIII'), ('DINAGAT ISLANDS', 'Region XIII'), ('SURIGAO DEL NORTE', 'Region XIII'), ('SURIGAO DEL SUR', 'Region XIII'), ('BUTUAN', 'Region XIII'),
  ('BASILAN', 'BARMM'), ('LANAO DEL SUR', 'BARMM'), ('MAGUINDANAO', 'BARMM'), ('SULU', 'BARMM'), ('TAWI-TAWI', 'BARMM')
ON CONFLICT (area_keyword) DO NOTHING;

-- 3. Auto-Resolver RPC: resolves active DOLE Wage Order from stores.area_province / stores.area_city
CREATE OR REPLACE FUNCTION public.fn_resolve_dole_wage_order(
  p_area_province text DEFAULT NULL,
  p_area_city text DEFAULT NULL
)
RETURNS TABLE (
  id uuid,
  region text,
  wage_order_number text,
  base_rate numeric,
  standard_allowance numeric,
  combined_rate numeric,
  effective_date date
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH matched_region AS (
    SELECT m.region
    FROM public.dole_region_area_map m
    WHERE upper(trim(COALESCE(p_area_province, ''))) LIKE '%' || m.area_keyword || '%'
       OR upper(trim(COALESCE(p_area_city, ''))) LIKE '%' || m.area_keyword || '%'
    ORDER BY length(m.area_keyword) DESC
    LIMIT 1
  )
  SELECT
    d.id,
    d.region,
    d.wage_order_number,
    d.base_rate,
    d.standard_allowance,
    (d.base_rate + d.standard_allowance) AS combined_rate,
    d.effective_date
  FROM public.dole_wage_orders d
  JOIN matched_region mr ON mr.region = d.region
  WHERE d.is_active = true
  ORDER BY d.effective_date DESC
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.fn_resolve_dole_wage_order(text, text) TO authenticated;
