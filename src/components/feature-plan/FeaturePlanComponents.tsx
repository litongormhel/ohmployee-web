'use client';

import { useEffect, useState } from 'react';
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
