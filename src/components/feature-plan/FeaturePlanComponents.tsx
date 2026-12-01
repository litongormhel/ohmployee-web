'use client';

import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

const OTHER_SENTINEL = '__OTHER__';
const DATA_TEAM_ROLES = new Set(['SA', 'HA', 'Encoder']);

export function HeadcountPositionField({
  positions,
  storeId,
  requiredHeadcount,
  onSuccess,
}: {
  positions: { id: string; title: string }[];
  storeId: string;
  requiredHeadcount: number;
  onSuccess?: () => void;
}) {
  const supabase = createClient();
  const [selectedPositionId, setSelectedPositionId] = useState('');
  const [proposedTitle, setProposedTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isProposingNew = selectedPositionId === OTHER_SENTINEL;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (!selectedPositionId) {
      setError('Please select a position.');
      return;
    }
    const trimmed = proposedTitle.trim();
    if (isProposingNew && trimmed.length < 3) {
      setError('Proposed position title must be at least 3 characters.');
      return;
    }
    setSubmitting(true);
    const { error: insertError } = await supabase.from('headcount_requests').insert({
      store_id: storeId,
      required_headcount: requiredHeadcount,
      position_id: isProposingNew ? null : selectedPositionId,
      proposed_position_title: isProposingNew ? trimmed : null,
      status: 'Pending',
    });
    setSubmitting(false);
    if (insertError) {
      setError(insertError.message);
      return;
    }
    onSuccess?.();
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <select
        value={selectedPositionId}
        onChange={(e) => {
          setSelectedPositionId(e.target.value);
          if (e.target.value !== OTHER_SENTINEL) setProposedTitle('');
        }}
        className="w-full rounded border px-3 py-2 text-sm"
        required
      >
        <option value="">Select position...</option>
        {positions.map((pos) => (
          <option key={pos.id} value={pos.id}>{pos.title}</option>
        ))}
        <option value={OTHER_SENTINEL}>Others / Request New</option>
      </select>
      {isProposingNew && (
        <input
          type="text"
          value={proposedTitle}
          onChange={(e) => setProposedTitle(e.target.value)}
          placeholder="Proposed Position Title (min 3 chars)"
          minLength={3}
          required
          className="w-full rounded border px-3 py-2 text-sm"
        />
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <button type="submit" disabled={submitting} className="rounded bg-blue-600 px-4 py-2 text-sm text-white">
        {submitting ? 'Submitting...' : 'Submit Request'}
      </button>
    </form>
  );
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
  onResolved: () => void;
}) {
  const supabase = createClient();
  const [mode, setMode] = useState<'create' | 'link'>('create');
  const [customName, setCustomName] = useState(proposedName ?? '');
  const [selectedExistingName, setSelectedExistingName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (officialId) {
    return (
      <div className="rounded border bg-slate-50 p-3">
        <p className="font-medium text-slate-900">{officialName ?? 'Standardized Record'}</p>
        {proposedName && <p className="text-xs text-slate-500">Originally proposed: &ldquo;{proposedName}&rdquo;</p>}
      </div>
    );
  }

  if (!DATA_TEAM_ROLES.has(userRole)) {
    return (
      <div className="rounded border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">
        <span className="font-medium">{proposedName ?? 'Unassigned'}</span>
        <span className="ml-2 rounded bg-amber-200 px-2 py-0.5 text-xs">Pending Data Team standardization</span>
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
    setLoading(true);
    const { error: rpcError } = await supabase.rpc('resolve_proposed_master_data', {
      p_request_type: requestType,
      p_request_id: requestId,
      p_official_name: targetName,
    });
    setLoading(false);
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    onResolved();
  }

  return (
    <div className="space-y-3 rounded border border-blue-200 bg-blue-50 p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-semibold text-blue-900">Unresolved: &ldquo;{proposedName}&rdquo;</span>
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={() => setMode('create')} className={`rounded px-2 py-1 ${mode === 'create' ? 'bg-blue-600 text-white' : 'bg-white'}`}>
            Create &amp; Standardize
          </button>
          <button type="button" onClick={() => setMode('link')} className={`rounded px-2 py-1 ${mode === 'link' ? 'bg-blue-600 text-white' : 'bg-white'}`}>
            Link Existing
          </button>
        </div>
      </div>
      {mode === 'create' ? (
        <input type="text" value={customName} onChange={(e) => setCustomName(e.target.value)} className="w-full rounded border bg-white px-3 py-2 text-sm" />
      ) : (
        <select value={selectedExistingName} onChange={(e) => setSelectedExistingName(e.target.value)} className="w-full rounded border bg-white px-3 py-2 text-sm">
          <option value="">Select existing official record...</option>
          {existingOptions.map((opt) => <option key={opt.id} value={opt.name}>{opt.name}</option>)}
        </select>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <button type="button" disabled={loading} onClick={handleResolve} className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white">
        {loading ? 'Resolving...' : 'Standardize & Link'}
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

  function exportCsv() {
    const summaryHeader = ['Mother Account', 'Open Vacancies', 'Covered by Reliever', 'Total Daily Penalty'];
    const summaryLines = summaryByAccount.map((s) => [`"${s.accountName}"`, s.openCount, s.relieverCount, s.totalPenalty.toFixed(2)].join(','));
    const detailHeader = ['VCode', 'Store Name', 'Mother Account', 'Target Date', 'Penalty Charge', 'Status Tag'];
    const detailLines = rows.map((r) => [r.vcode, `"${r.store_name}"`, `"${r.accountName}"`, targetDate, r.penaltyCharge.toFixed(2), `"${r.penaltyTag}"`].join(','));

    const csv = [summaryHeader.join(','), ...summaryLines, '', detailHeader.join(','), ...detailLines].join('\n');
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
    const { error } = await supabase.from('account_allowances').upsert(
      {
        mother_account_id: motherAccountId,
        allowance_type: typeInput.trim().toLowerCase(),
        allowance_amount: Number(amountInput),
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'mother_account_id,allowance_type' }
    );
    if (!error) {
      setAmountInput('');
      setReloadTick((t) => t + 1);
    }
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
    </div>
  );
}
