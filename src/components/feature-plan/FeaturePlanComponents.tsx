'use client';

import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { useResolveProposedMasterData } from '@/lib/queries/requests';

const DATA_TEAM_ROLE_KEYS = new Set([
  'super_admin',
  'head_admin',
  'encoder',
  'sa',
  'ha',
]);

function isDataTeamRole(role?: string | null): boolean {
  if (!role) return false;
  const normalized = role.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
  return DATA_TEAM_ROLE_KEYS.has(normalized);
}

export function MasterDataResolutionPanel({
  requestId,
  requestType,
  officialId,
  officialName,
  proposedName,
  existingOptions,
  userRole,
  onResolved,
}: {
  requestId: string;
  requestType: 'headcount_request' | 'new_store_request';
  officialId: string | null;
  officialName: string | null;
  proposedName: string | null;
  existingOptions: { id: string; name: string }[];
  userRole: string;
  onResolved: (result?: { resolved_id: string; resolved_name: string }) => void;
}) {
  const resolveMutation = useResolveProposedMasterData();
  const [mode, setMode] = useState<'create' | 'link'>('create');
  const [customName, setCustomName] = useState(proposedName ?? '');
  const [selectedExistingName, setSelectedExistingName] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (officialId) {
    return (
      <div className="rounded-lg border border-border-default bg-surface-subtle p-3 text-xs">
        <p className="font-semibold text-text-primary">{officialName ?? 'Standardized Record'}</p>
        {proposedName && (
          <p className="mt-0.5 text-text-muted">
            Originally proposed: &ldquo;{proposedName}&rdquo;
          </p>
        )}
      </div>
    );
  }

  if (!isDataTeamRole(userRole)) {
    return (
      <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
        <span className="font-semibold">{proposedName ?? 'Unassigned'}</span>
        <span className="ml-2 inline-block rounded border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium">
          Pending Data Team standardization
        </span>
      </div>
    );
  }

  async function handleResolve() {
    setError(null);
    const targetName = mode === 'create' ? customName.trim() : selectedExistingName.trim();
    if (targetName.length < 3) {
      setError('Official name must be at least 3 characters.');
      return;
    }
    try {
      const result = await resolveMutation.mutateAsync({
        requestType,
        requestId,
        officialName: targetName,
      });
      onResolved({
        resolved_id: result.resolved_id,
        resolved_name: result.resolved_name,
      });
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to standardize proposed master data.'
      );
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-border-brand/40 bg-surface-subtle p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold text-text-primary">
          Unresolved Proposal: &ldquo;{proposedName}&rdquo;
        </span>
        <div className="flex gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setMode('create')}
            className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
              mode === 'create'
                ? 'bg-brand-500 text-white'
                : 'border border-border-default bg-surface text-text-secondary hover:bg-surface-hover'
            }`}
          >
            Create &amp; Standardize
          </button>
          <button
            type="button"
            onClick={() => setMode('link')}
            className={`rounded-md px-2.5 py-1 font-medium transition cursor-pointer ${
              mode === 'link'
                ? 'bg-brand-500 text-white'
                : 'border border-border-default bg-surface text-text-secondary hover:bg-surface-hover'
            }`}
          >
            Link Existing
          </button>
        </div>
      </div>
      {mode === 'create' ? (
        <input
          type="text"
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder="Official standardized title..."
          className="w-full rounded-md border border-border-default bg-surface px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-border-brand focus:outline-hidden"
        />
      ) : (
        <select
          value={selectedExistingName}
          onChange={(e) => setSelectedExistingName(e.target.value)}
          className="w-full rounded-md border border-border-default bg-surface px-3 py-2 text-xs text-text-primary focus:border-border-brand focus:outline-hidden"
        >
          <option value="">Select existing official record...</option>
          {existingOptions.map((opt) => (
            <option key={opt.id} value={opt.name}>
              {opt.name}
            </option>
          ))}
        </select>
      )}
      {error && (
        <p className="rounded-md border border-border-danger bg-danger-subtle px-2.5 py-1.5 text-xs text-text-danger">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={resolveMutation.isPending}
        onClick={handleResolve}
        className="inline-flex h-8 items-center rounded-md bg-brand-500 px-3 text-xs font-semibold text-white shadow-2xs transition hover:bg-brand-600 disabled:opacity-50 cursor-pointer"
      >
        {resolveMutation.isPending ? 'Resolving...' : 'Standardize & Link'}
      </button>
    </div>
  );
}

export function PenaltyConfigurationForm({
  accounts,
  onSaved,
}: {
  accounts: { id: string; name: string }[];
  onSaved?: () => void;
}) {
  const supabase = createClient();
  const [motherAccountId, setMotherAccountId] = useState('');
  const [penaltyAmount, setPenaltyAmount] = useState('');
  const [startDate, setStartDate] = useState(new Date().toISOString().slice(0, 10));
  const [gracePeriodDays, setGracePeriodDays] = useState('0');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const amount = Number(penaltyAmount);
    const grace = Number(gracePeriodDays);
    if (!motherAccountId || !startDate || Number.isNaN(amount) || amount < 0 || grace < 0) {
      setError('Please provide valid account, start date, non-negative amount, and grace days.');
      return;
    }

    setSaving(true);
    // UTC-safe date arithmetic for startDate - 1 day
    const [y, m, d] = startDate.split('-').map(Number);
    const prevEnd = new Date(Date.UTC(y, m - 1, d));
    prevEnd.setUTCDate(prevEnd.getUTCDate() - 1);
    const prevEndDate = prevEnd.toISOString().slice(0, 10);

    const { error: closeErr } = await supabase
      .from('mother_account_penalties')
      .update({ end_date: prevEndDate, updated_at: new Date().toISOString() })
      .eq('mother_account_id', motherAccountId)
      .is('end_date', null)
      .lt('start_date', startDate);

    if (closeErr) {
      setSaving(false);
      setError(closeErr.message);
      return;
    }

    const { error: insertErr } = await supabase.from('mother_account_penalties').insert({
      mother_account_id: motherAccountId,
      penalty_amount: amount,
      start_date: startDate,
      end_date: null,
      grace_period_days: grace,
    });
    setSaving(false);
    if (insertErr) {
      setError(insertErr.message);
      return;
    }
    setPenaltyAmount('');
    onSaved?.();
  }

  return (
    <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded border p-4 sm:grid-cols-5">
      <select value={motherAccountId} onChange={(e) => setMotherAccountId(e.target.value)} className="rounded border px-2 py-1.5 text-sm" required>
        <option value="">Mother Account...</option>
        {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      <input type="number" min="0" step="0.01" value={penaltyAmount} onChange={(e) => setPenaltyAmount(e.target.value)} placeholder="Penalty (₱)" className="rounded border px-2 py-1.5 text-sm" required />
      <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="rounded border px-2 py-1.5 text-sm" required />
      <input type="number" min="0" value={gracePeriodDays} onChange={(e) => setGracePeriodDays(e.target.value)} placeholder="Grace Days" className="rounded border px-2 py-1.5 text-sm" required />
      <button type="submit" disabled={saving} className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white">
        {saving ? 'Saving...' : 'Add Penalty Rule'}
      </button>
      {error && <p className="col-span-full text-xs text-red-600">{error}</p>}
    </form>
  );
}

export function PdcaPenaltyDashboard({ accounts }: { accounts: { id: string; name: string }[] }) {
  const supabase = createClient();
  const [accountFilter, setAccountFilter] = useState('');
  const [targetDate, setTargetDate] = useState(new Date().toISOString().slice(0, 10));
  const [rows, setRows] = useState<
    {
      id: string;
      vcode: string;
      store_name: string;
      account_id: string;
      has_reliever: boolean | null;
      accountName: string;
      penaltyCharge: number;
      penaltyTag: string;
    }[]
  >([]);

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a.name])), [accounts]);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      let query = supabase.from('vacancies').select('id, vcode, store_name, account_id, has_reliever').eq('status', 'Open');
      if (accountFilter) query = query.eq('account_id', accountFilter);
      const { data: vacancies } = await query;

      const evaluated = await Promise.all(
        (vacancies ?? []).map(async (v) => {
          const { data } = await supabase.rpc('calculate_vacancy_daily_penalty', {
            p_vacancy_id: v.id,
            p_target_date: targetDate,
            p_reliever_deployed: Boolean(v.has_reliever),
          });
          const p = data?.[0];
          return {
            ...v,
            accountName: accountMap.get(v.account_id) ?? 'Unassigned',
            penaltyCharge: Number(p?.penalty_charge ?? 0),
            penaltyTag: p?.penalty_tag ?? 'No Active Penalty Rate',
          };
        })
      );
      if (!cancelled) setRows(evaluated);
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [accountFilter, targetDate, accountMap, supabase]);

  const summaryByAccount = useMemo(() => {
    const map = new Map<string, { accountName: string; openCount: number; relieverCount: number; totalPenalty: number }>();
    for (const r of rows) {
      const curr = map.get(r.account_id) ?? { accountName: r.accountName, openCount: 0, relieverCount: 0, totalPenalty: 0 };
      curr.openCount += 1;
      if (r.penaltyTag === 'Covered by Reliever') curr.relieverCount += 1;
      curr.totalPenalty += r.penaltyCharge;
      map.set(r.account_id, curr);
    }
    return Array.from(map.values());
  }, [rows]);

  function escapeCsvCell(val: unknown): string {
    if (val === null || val === undefined) return "";
    let str = String(val);
    if (!/^[+-]?\d+(\.\d+)?$/.test(str.trim())) {
      if (/^[=+\-@\t\r]/.test(str)) {
        str = `'${str}`;
      }
    }
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function exportCsv() {
    const summaryHeader = ['Mother Account', 'Open Vacancies', 'Covered by Reliever', 'Total Daily Penalty'];
    const summaryLines = summaryByAccount.map((s) =>
      [s.accountName, s.openCount, s.relieverCount, s.totalPenalty.toFixed(2)].map(escapeCsvCell).join(',')
    );
    const detailHeader = ['VCode', 'Store Name', 'Mother Account', 'Target Date', 'Penalty Charge', 'Status Tag'];
    const detailLines = rows.map((r) =>
      [r.vcode, r.store_name, r.accountName, targetDate, r.penaltyCharge.toFixed(2), r.penaltyTag].map(escapeCsvCell).join(',')
    );

    const csv = [
      summaryHeader.map(escapeCsvCell).join(','),
      ...summaryLines,
      '',
      detailHeader.map(escapeCsvCell).join(','),
      ...detailLines,
    ].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pdca-penalties-${targetDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <select value={accountFilter} onChange={(e) => setAccountFilter(e.target.value)} className="rounded border px-2 py-1 text-sm">
          <option value="">All Mother Accounts</option>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className="rounded border px-2 py-1 text-sm" />
        <button type="button" onClick={exportCsv} className="ml-auto rounded bg-slate-800 px-3 py-1 text-sm text-white">Export to CSV</button>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {summaryByAccount.map((s) => (
          <div key={s.accountName} className="rounded border bg-slate-50 p-3 text-sm">
            <p className="font-semibold">{s.accountName}</p>
            <p className="text-xs text-slate-600">Open: {s.openCount} • Reliever Covered: {s.relieverCount}</p>
            <p className="mt-1 font-bold text-red-700">₱{s.totalPenalty.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</p>
          </div>
        ))}
      </div>

      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="border-b text-left">
            <th className="py-2">VCode</th>
            <th>Store</th>
            <th>Mother Account</th>
            <th>Daily Penalty</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b">
              <td className="py-2 font-mono">{r.vcode}</td>
              <td>{r.store_name}</td>
              <td>{r.accountName}</td>
              <td>
                {r.penaltyTag === 'Covered by Reliever' ? (
                  <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs text-emerald-800">Covered by Reliever (₱0.00)</span>
                ) : r.penaltyCharge === 0 ? (
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">₱0.00 — {r.penaltyTag}</span>
                ) : (
                  <span className="rounded bg-red-100 px-2 py-0.5 text-xs font-semibold text-red-800">₱{r.penaltyCharge.toFixed(2)} / day</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function RateBreakdownAndAllowanceCard({
  regionName,
  motherAccountId,
  canEditAllowance,
}: {
  regionName: string;
  motherAccountId: string;
  canEditAllowance: boolean;
}) {
  const supabase = createClient();
  const [baseRate, setBaseRate] = useState(0);
  const [allowances, setAllowances] = useState<{ allowance_type: string; allowance_amount: number }[]>([]);
  const [typeInput, setTypeInput] = useState('transpo');
  const [amountInput, setAmountInput] = useState('');
  const [allowanceError, setAllowanceError] = useState<string | null>(null);

  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function run() {
      const today = new Date().toISOString().slice(0, 10);
      const [baseRes, allowRes] = await Promise.all([
        supabase
          .from('regional_base_rates')
          .select('daily_base_rate')
          .eq('region_name', regionName)
          .lte('effective_date', today)
          .order('effective_date', { ascending: false })
          .limit(1)
          .maybeSingle(),
        supabase
          .from('account_allowances')
          .select('allowance_type, allowance_amount')
          .eq('mother_account_id', motherAccountId),
      ]);
      if (!cancelled) {
        setBaseRate(Number(baseRes.data?.daily_base_rate ?? 0));
        setAllowances(allowRes.data ?? []);
      }
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [regionName, motherAccountId, reloadTick, supabase]);

  const totalAllowance = allowances.reduce((s, a) => s + Number(a.allowance_amount), 0);
  const totalDailyRate = baseRate + totalAllowance;

  async function handleUpsertAllowance(e: React.FormEvent) {
    e.preventDefault();
    setAllowanceError(null);
    const trimmedType = typeInput.trim().toLowerCase();
    const amount = Number(amountInput);
    if (!trimmedType || !Number.isFinite(amount) || amount < 0) {
      setAllowanceError('Please enter a valid allowance type and non-negative amount.');
      return;
    }
    const { error } = await supabase.from('account_allowances').upsert(
      {
        mother_account_id: motherAccountId,
        allowance_type: trimmedType,
        allowance_amount: amount,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'mother_account_id,allowance_type' }
    );
    if (error) {
      setAllowanceError(error.message);
      return;
    }
    setAmountInput('');
    setReloadTick((t) => t + 1);
  }

  return (
    <div className="space-y-4 rounded border p-4">
      <div className="text-sm font-semibold">
        Base (₱{baseRate.toFixed(2)}) + Allowance (₱{totalAllowance.toFixed(2)}) ={' '}
        <span className="text-blue-700">Total (₱{totalDailyRate.toFixed(2)})</span>
      </div>
      <div className="flex flex-wrap gap-2">
        {allowances.map((a) => (
          <span key={a.allowance_type} className="rounded bg-slate-100 px-2 py-1 text-xs">
            {a.allowance_type}: ₱{Number(a.allowance_amount).toFixed(2)}
          </span>
        ))}
      </div>
      {canEditAllowance && (
        <form onSubmit={handleUpsertAllowance} className="flex gap-2">
          <input value={typeInput} onChange={(e) => setTypeInput(e.target.value)} placeholder="Type (transpo, meal)" className="rounded border px-2 py-1 text-sm" required />
          <input type="number" min="0" step="0.01" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} placeholder="Amount" className="w-28 rounded border px-2 py-1 text-sm" required />
          <button type="submit" className="rounded bg-blue-600 px-3 py-1 text-sm text-white">Save</button>
        </form>
      )}
      {allowanceError && <p className="text-xs text-red-600">{allowanceError}</p>}
    </div>
  );
}
