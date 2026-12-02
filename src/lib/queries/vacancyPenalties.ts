import { createClient } from '@/lib/supabase/client';
import { exportToCsv, exportToXlsx } from '@/lib/utils/reports_export';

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
  mother_account: string | null;
  slot_id: string;
  slot_ordinal: number;
  slot_status: string;
  is_roving: boolean;
  hc_share: number;
  grace_days: number;
  billable_days: number;
  effective_daily_rate: number;
  rate_source: 'account_mother' | 'account_default' | 'unconfigured' | string;
  vacant_start: string;
  vacant_end: string;
}

export interface VacancyPenaltyRateRow {
  id: string;
  account_id: string;
  account_name: string;
  mother_account: string;
  daily_penalty: number;
  grace_period_days: number;
  effective_date: string;
  is_active: boolean;
  remarks: string | null;
  updated_at: string;
}

export interface PenaltyRateTargetOption {
  account_id: string;
  account_name: string;
  mother_account: string;
  store_count: number;
}

export interface UpsertVacancyPenaltyRateInput {
  id?: string;
  account_id: string;
  mother_account: string;
  daily_penalty: number;
  grace_period_days: number;
  effective_date: string;
  is_active?: boolean;
  remarks?: string | null;
}

export async function fetchVacancyPenalties(
  accountId?: string | null,
  month?: string | null,
  includeUnconfigured = false
): Promise<VacancyPenaltyRow[]> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('get_vacancy_penalties', {
    p_account_id: accountId ?? null,
    p_month: month ?? null,
    p_include_unconfigured: includeUnconfigured,
  });

  if (error) {
    console.error('[PostgREST Schema Error] get_vacancy_penalties:', error);
    throw error;
  }

  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    account_id: String(row.account_id ?? ''),
    account_name: String(row.account_name ?? ''),
    store_id: row.store_id ? String(row.store_id) : null,
    store_name: String(row.store_name ?? 'Unknown Store'),
    vcode: String(row.vcode ?? ''),
    position: String(row.position ?? 'Unassigned Position'),
    daily_rate: Number(row.daily_rate ?? 0),
    total_vacant_days: Number(row.total_vacant_days ?? 0),
    covered_days: Number(row.covered_days ?? 0),
    uncovered_days: Number(row.uncovered_days ?? 0),
    total_penalty: Number(row.total_penalty ?? 0),
    mother_account: row.mother_account ? String(row.mother_account) : null,
    slot_id: String(row.slot_id ?? ''),
    slot_ordinal: Number(row.slot_ordinal ?? 1),
    slot_status: String(row.slot_status ?? 'open'),
    is_roving: Boolean(row.is_roving),
    hc_share: Number(row.hc_share ?? 1),
    grace_days: Number(row.grace_days ?? 0),
    billable_days: Number(row.billable_days ?? 0),
    effective_daily_rate: Number(row.effective_daily_rate ?? 0),
    rate_source: String(row.rate_source ?? 'unconfigured'),
    vacant_start: String(row.vacant_start ?? ''),
    vacant_end: String(row.vacant_end ?? ''),
  }));
}

interface RawPenaltyRateJoin {
  id: string;
  account_id: string;
  mother_account: string;
  daily_penalty: number | string;
  grace_period_days: number;
  effective_date: string;
  is_active: boolean;
  remarks: string | null;
  updated_at: string;
  accounts: { account_name?: string | null } | Array<{ account_name?: string | null }> | null;
}

export async function fetchVacancyPenaltyRates(): Promise<VacancyPenaltyRateRow[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('vacancy_penalty_rates')
    .select(
      'id, account_id, mother_account, daily_penalty, grace_period_days, effective_date, is_active, remarks, updated_at, accounts(account_name)'
    )
    .order('effective_date', { ascending: false })
    .order('updated_at', { ascending: false });

  if (error) {
    console.error('[PostgREST Schema Error] fetchVacancyPenaltyRates:', error);
    throw error;
  }

  return ((data ?? []) as unknown as RawPenaltyRateJoin[]).map((row) => {
    const joinedAccount = Array.isArray(row.accounts) ? row.accounts[0] : row.accounts;
    return {
      id: row.id,
      account_id: row.account_id,
      account_name: joinedAccount?.account_name ?? 'Unknown Account',
      mother_account: (row.mother_account ?? '').trim().toUpperCase(),
      daily_penalty: Number(row.daily_penalty ?? 0),
      grace_period_days: Number(row.grace_period_days ?? 0),
      effective_date: row.effective_date,
      is_active: Boolean(row.is_active),
      remarks: row.remarks ?? null,
      updated_at: row.updated_at,
    };
  });
}

export async function fetchPenaltyRateTargets(): Promise<PenaltyRateTargetOption[]> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc('list_vacancy_penalty_rate_targets');

  if (error) {
    console.error('[PostgREST Schema Error] list_vacancy_penalty_rate_targets:', error);
    throw error;
  }

  return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
    account_id: String(row.account_id ?? ''),
    account_name: String(row.account_name ?? ''),
    mother_account: String(row.mother_account ?? '').trim().toUpperCase(),
    store_count: Number(row.store_count ?? 0),
  }));
}

export async function upsertVacancyPenaltyRate(
  payload: UpsertVacancyPenaltyRateInput
): Promise<void> {
  const supabase = createClient();
  const normalizedMother = (payload.mother_account ?? '').trim().toUpperCase();
  const rowPayload = {
    account_id: payload.account_id,
    mother_account: normalizedMother,
    daily_penalty: Number(payload.daily_penalty),
    grace_period_days: Math.max(0, Math.trunc(Number(payload.grace_period_days) || 0)),
    effective_date: payload.effective_date,
    is_active: payload.is_active ?? true,
    remarks: payload.remarks?.trim() || null,
  };

  if (payload.id) {
    const { error } = await supabase
      .from('vacancy_penalty_rates')
      .update(rowPayload)
      .eq('id', payload.id);

    if (error) {
      console.error('[PostgREST Schema Error] updateVacancyPenaltyRate:', error);
      throw error;
    }
    return;
  }

  const { error } = await supabase
    .from('vacancy_penalty_rates')
    .upsert(rowPayload, { onConflict: 'account_id,mother_account,effective_date' });

  if (error) {
    console.error('[PostgREST Schema Error] upsertVacancyPenaltyRate:', error);
    throw error;
  }
}

export async function toggleVacancyPenaltyRateActive(
  id: string,
  isActive: boolean
): Promise<void> {
  const supabase = createClient();
  const { error } = await supabase
    .from('vacancy_penalty_rates')
    .update({ is_active: isActive })
    .eq('id', id);

  if (error) {
    console.error('[PostgREST Schema Error] toggleVacancyPenaltyRateActive:', error);
    throw error;
  }
}

function buildVacancyPenaltyExportRows(rows: VacancyPenaltyRow[]): Record<string, unknown>[] {
  return rows.map((row) => ({
    Account: row.account_name,
    'Mother Account': row.mother_account || 'Unassigned Mother Account',
    Store: row.store_name,
    VCode: row.vcode,
    'Slot #': row.slot_ordinal,
    'Slot Status': row.slot_status,
    Position: row.position,
    Type: row.is_roving ? 'Roving' : 'Stationary',
    'HC Share': Number(row.hc_share.toFixed(2)),
    'Daily Penalty (PHP)': Number(row.daily_rate.toFixed(2)),
    'Effective Daily Rate (PHP)': Number(row.effective_daily_rate.toFixed(2)),
    'Vacant Days': row.total_vacant_days,
    'Grace Days': row.grace_days,
    'Reliever Covered': row.covered_days,
    'Billable Days': row.billable_days,
    'Accrued Penalty (PHP)': Number(row.total_penalty.toFixed(2)),
    'Rate Source':
      row.rate_source === 'account_mother'
        ? 'Account + Mother Account'
        : row.rate_source === 'account_default'
          ? 'Account Default'
          : 'Unconfigured',
  }));
}

export function exportVacancyPenaltiesCsv(rows: VacancyPenaltyRow[], month: string): void {
  const formatted = buildVacancyPenaltyExportRows(rows);
  if (!formatted.length) return;
  exportToCsv(formatted, `vacancy-penalty-report-${month}`);
}

export async function exportVacancyPenaltiesXlsx(
  rows: VacancyPenaltyRow[],
  month: string
): Promise<void> {
  const formatted = buildVacancyPenaltyExportRows(rows);
  if (!formatted.length) return;
  await exportToXlsx(formatted, `vacancy-penalty-report-${month}`, `Penalties ${month}`);
}
