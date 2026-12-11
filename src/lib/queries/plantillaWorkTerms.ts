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

function toTitleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

export function formatCoordinatorName(raw: string): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ');
  if (!cleaned) return '';

  if (cleaned.includes(',')) {
    const [lastPart, ...rest] = cleaned.split(',');
    const lastName = toTitleCase(lastPart.trim());
    const firstTokens = rest.join(' ').trim().split(/\s+/).filter(Boolean);
    const firstName = firstTokens.length > 0 ? toTitleCase(firstTokens[0]) : '';
    return firstName ? `${lastName}, ${firstName}` : lastName;
  }

  const tokens = cleaned.split(' ').filter(Boolean);
  if (tokens.length === 1) return toTitleCase(tokens[0]);

  const firstName = toTitleCase(tokens[0]);
  const lastName = toTitleCase(tokens[tokens.length - 1]);
  return `${lastName}, ${firstName}`;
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

  const deduped = new Map<string, CoordinatorRecord>();
  for (const row of (data ?? []) as CoordinatorRecord[]) {
    const formatted = formatCoordinatorName(row.name ?? '');
    if (!formatted) continue;
    const key = formatted.toLowerCase();
    if (!deduped.has(key)) {
      deduped.set(key, { ...row, name: formatted });
    }
  }

  return Array.from(deduped.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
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
