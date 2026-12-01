import { createClient } from '@/lib/supabase/client';

export interface VacancyPenaltyRow {
  account_id: string;
  account_name: string;
  store_id: string | null;
  store_name: string;
  vcode: string;
  position: string;
  daily_rate: number;
  total_vacant_days: number;
  covered_days: number;
  uncovered_days: number;
  total_penalty: number;
}

export async function fetchVacancyPenalties(
  accountId?: string | null,
  month?: string | null
): Promise<VacancyPenaltyRow[]> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('get_vacancy_penalties', {
    p_account_id: accountId ?? null,
    p_month: month ?? null,
  });

  if (error) {
    console.error('[PostgREST Schema Error] get_vacancy_penalties:', error);
    throw error;
  }

  return (data ?? []) as VacancyPenaltyRow[];
}

export async function updateAccountPenaltyRate(
  accountId: string,
  rate: number
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase
    .from('accounts')
    .update({ default_vacancy_penalty_rate: rate })
    .eq('id', accountId);

  if (error) {
    console.error('[PostgREST Schema Error] updateAccountPenaltyRate:', error);
    throw error;
  }
}
