import { createClient } from '@/lib/supabase/client';

export interface CoordinatorRecord {
  id: string;
  name: string;
  is_active: boolean;
}

export interface PlantillaCompensation {
  daily_rate: number | null;
  rate: number | null;
  allowance: number;
  coordinator: string | null;
}

export async function fetchCoordinatorDb(): Promise<CoordinatorRecord[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('coordinator_db')
    .select('id, name, is_active')
    .eq('is_active', true)
    .order('name', { ascending: true });

  if (error) {
    console.error('[PostgREST Schema Error] fetchCoordinatorDb:', error);
    throw error;
  }
  return (data ?? []) as CoordinatorRecord[];
}

export async function fetchPlantillaCompensation(
  plantillaId: string
): Promise<PlantillaCompensation | null> {
  if (!plantillaId) return null;
  const supabase = createClient();
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(plantillaId);

  let query = supabase
    .from('plantilla')
    .select('daily_rate, rate, allowance, coordinator');

  query = isUuid ? query.eq('id', plantillaId) : query.eq('employee_no', plantillaId);

  const { data, error } = await query.maybeSingle();
  if (error) {
    console.error('[PostgREST Schema Error] fetchPlantillaCompensation:', error);
    return null;
  }
  if (!data) return null;

  return {
    daily_rate: data.daily_rate != null ? Number(data.daily_rate) : null,
    rate: data.rate != null ? Number(data.rate) : null,
    allowance: data.allowance != null ? Number(data.allowance) : 0,
    coordinator: data.coordinator ?? null,
  };
}

export async function updatePlantillaWorkTerms(params: {
  plantillaId: string;
  dailyRate: number | null;
  allowance: number | null;
  coordinatorName: string | null;
}): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase.rpc('update_plantilla_work_terms', {
    p_plantilla_id: params.plantillaId,
    p_daily_rate: params.dailyRate,
    p_allowance: params.allowance,
    p_coordinator_name: params.coordinatorName,
  });

  if (error) {
    console.error('[PostgREST Schema Error] update_plantilla_work_terms:', error);
    throw error;
  }
}
