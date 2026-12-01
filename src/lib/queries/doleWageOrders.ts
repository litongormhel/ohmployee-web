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
  const { data, error } = await supabase
    .from('dole_wage_orders')
    .upsert({
      ...(payload.id ? { id: payload.id } : {}),
      region: payload.region.trim(),
      wage_order_number: payload.wage_order_number.trim(),
      base_rate: payload.base_rate,
      standard_allowance: payload.standard_allowance,
      effective_date: payload.effective_date,
      is_active: payload.is_active ?? true,
      updated_at: new Date().toISOString(),
    })
    .select()
    .single();

  if (error) {
    console.error('[PostgREST Schema Error] upsertDoleWageOrder:', error);
    throw error;
  }
  return data as DoleWageOrder;
}
