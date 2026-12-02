import { createClient } from '@/lib/supabase/client';

export interface DoleWageOrder {
  id: string;
  region: string;
  wage_order_number: string;
  base_rate: number;
  standard_allowance: number;
  effective_date: string;
  is_active: boolean;
  created_at: string;
}

export const PH_DOLE_REGIONS = [
  'NCR',
  'CAR',
  'Region I',
  'Region II',
  'Region III',
  'Region IV-A',
  'Region IV-B',
  'Region V',
  'Region VI',
  'Region VII',
  'Region VIII',
  'Region IX',
  'Region X',
  'Region XI',
  'Region XII',
  'Region XIII',
  'BARMM',
] as const;

export interface ResolvedDoleWageOrder {
  id: string;
  region: string;
  wage_order_number: string;
  base_rate: number;
  standard_allowance: number;
  combined_rate: number;
  effective_date: string;
}

export async function resolveDoleWageOrderForArea(
  areaProvince?: string | null,
  areaCity?: string | null
): Promise<ResolvedDoleWageOrder | null> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('fn_resolve_dole_wage_order', {
    p_area_province: areaProvince ?? null,
    p_area_city: areaCity ?? null,
  });

  if (error) {
    console.error('[PostgREST Schema Error] fn_resolve_dole_wage_order:', error);
    return null;
  }

  const rows = (data ?? []) as ResolvedDoleWageOrder[];
  return rows[0] ?? null;
}

export async function fetchDoleWageOrders(activeOnly = false): Promise<DoleWageOrder[]> {
  const supabase = createClient();
  let query = supabase
    .from('dole_wage_orders')
    .select('*')
    .order('region', { ascending: true })
    .order('effective_date', { ascending: false });

  if (activeOnly) {
    query = query.eq('is_active', true);
  }

  const { data, error } = await query;
  if (error) {
    console.error('[PostgREST Schema Error] fetchDoleWageOrders:', error);
    throw error;
  }
  return (data ?? []) as DoleWageOrder[];
}

export async function upsertDoleWageOrder(payload: {
  id?: string;
  region: string;
  wage_order_number: string;
  base_rate: number;
  standard_allowance: number;
  effective_date: string;
  is_active?: boolean;
}): Promise<DoleWageOrder> {
  const supabase = createClient();
  const rowPayload = {
    region: payload.region.trim(),
    wage_order_number: payload.wage_order_number.trim(),
    base_rate: payload.base_rate,
    standard_allowance: payload.standard_allowance,
    effective_date: payload.effective_date,
    is_active: payload.is_active ?? true,
    updated_at: new Date().toISOString(),
  };

  if (payload.id) {
    const { data, error } = await supabase
      .from('dole_wage_orders')
      .update(rowPayload)
      .eq('id', payload.id)
      .select()
      .single();

    if (error) {
      console.error('[PostgREST Schema Error] updateDoleWageOrder:', error);
      throw error;
    }
    return data as DoleWageOrder;
  }

  const { data, error } = await supabase
    .from('dole_wage_orders')
    .upsert(rowPayload, { onConflict: 'region,wage_order_number' })
    .select()
    .single();

  if (error) {
    console.error('[PostgREST Schema Error] upsertDoleWageOrder:', error);
    throw error;
  }
  return data as DoleWageOrder;
}
