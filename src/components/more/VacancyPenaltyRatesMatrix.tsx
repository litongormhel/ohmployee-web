'use client';

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Search, X } from 'lucide-react';
import {
  fetchPenaltyRateTargets,
  fetchVacancyPenaltyRates,
  toggleVacancyPenaltyRateActive,
  upsertVacancyPenaltyRate,
  VacancyPenaltyRateRow,
} from '@/lib/queries/vacancyPenalties';

interface VacancyPenaltyRatesMatrixProps {
  canEdit?: boolean;
  defaultAccountId?: string | null;
  onSaved?: () => void;
}

const ACCOUNT_DEFAULT_SENTINEL = '__ACCOUNT_DEFAULT__';
const CUSTOM_MOTHER_SENTINEL = '__CUSTOM__';

function getTodayDateString(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function VacancyPenaltyRatesMatrix({
  canEdit = false,
  defaultAccountId = null,
  onSaved,
}: VacancyPenaltyRatesMatrixProps) {
  const queryClient = useQueryClient();

  // Add/Upsert form state
  const [selectedAccountId, setSelectedAccountId] = useState<string>(defaultAccountId ?? '');
  const [motherMode, setMotherMode] = useState<string>('');
  const [customMotherAccount, setCustomMotherAccount] = useState<string>('');
  const [dailyPenalty, setDailyPenalty] = useState<string>('');
  const [graceDays, setGraceDays] = useState<string>('0');
  const [effectiveDate, setEffectiveDate] = useState<string>(() => getTodayDateString());

  // Filter toolbar state
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activeOnly, setActiveOnly] = useState<boolean>(false);

  // Inline row editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDailyPenalty, setEditDailyPenalty] = useState<string>('');
  const [editGraceDays, setEditGraceDays] = useState<string>('0');
  const [editEffectiveDate, setEditEffectiveDate] = useState<string>('');

  const {
    data: rates = [],
    isLoading: isLoadingRates,
    error: ratesError,
  } = useQuery({
    queryKey: ['vacancy-penalty-rates'],
    queryFn: fetchVacancyPenaltyRates,
  });

  const { data: targets = [], isLoading: isLoadingTargets } = useQuery({
    queryKey: ['vacancy-penalty-rate-targets'],
    queryFn: fetchPenaltyRateTargets,
  });

  const { accounts, motherOptionsByAccount, storeCountMap } = useMemo(() => {
    const accountMap = new Map<string, string>();
    const perAccountMothers = new Map<string, Array<{ mother_account: string; store_count: number }>>();
    const counts = new Map<string, number>();

    for (const t of targets) {
      if (!accountMap.has(t.account_id)) {
        accountMap.set(t.account_id, t.account_name);
      }
      counts.set(`${t.account_id}::${t.mother_account}`, t.store_count);
      const list = perAccountMothers.get(t.account_id) ?? [];
      list.push({ mother_account: t.mother_account, store_count: t.store_count });
      perAccountMothers.set(t.account_id, list);
    }

    for (const r of rates) {
      if (!accountMap.has(r.account_id)) {
        accountMap.set(r.account_id, r.account_name);
      }
    }

    const sortedAccounts = Array.from(accountMap.entries())
      .map(([id, name]) => ({ account_id: id, account_name: name }))
      .sort((a, b) => a.account_name.localeCompare(b.account_name));

    return {
      accounts: sortedAccounts,
      motherOptionsByAccount: perAccountMothers,
      storeCountMap: counts,
    };
  }, [targets, rates]);

  const effectiveAccountId =
    selectedAccountId ||
    (defaultAccountId && accounts.some((a) => a.account_id === defaultAccountId)
      ? defaultAccountId
      : '');

  const currentAccountMotherOptions = useMemo(() => {
    if (!effectiveAccountId) return [];
    const list = motherOptionsByAccount.get(effectiveAccountId) ?? [];
    return list.filter((opt) => opt.mother_account !== '');
  }, [effectiveAccountId, motherOptionsByAccount]);

  const accountTotalStoreCount = useMemo(() => {
    if (!effectiveAccountId) return 0;
    return storeCountMap.get(`${effectiveAccountId}::`) ?? 0;
  }, [effectiveAccountId, storeCountMap]);

  const resolvedMotherMode = useMemo(() => {
    if (!effectiveAccountId) return '';
    if (motherMode === CUSTOM_MOTHER_SENTINEL || motherMode === ACCOUNT_DEFAULT_SENTINEL) {
      return motherMode;
    }
    if (motherMode && currentAccountMotherOptions.some((o) => o.mother_account === motherMode)) {
      return motherMode;
    }
    if (currentAccountMotherOptions.length > 0) {
      return currentAccountMotherOptions[0].mother_account;
    }
    return ACCOUNT_DEFAULT_SENTINEL;
  }, [effectiveAccountId, motherMode, currentAccountMotherOptions]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['vacancy-penalty-rates'] });
    queryClient.invalidateQueries({ queryKey: ['vacancy-penalty-rate-targets'] });
    queryClient.invalidateQueries({ queryKey: ['vacancy-penalties'] });
  };

  const saveMutation = useMutation({
    mutationFn: upsertVacancyPenaltyRate,
    onSuccess: () => {
      invalidateAll();
      setDailyPenalty('');
      setGraceDays('0');
      setCustomMotherAccount('');
      setEditingId(null);
      onSaved?.();
    },
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      toggleVacancyPenaltyRateActive(id, isActive),
    onSuccess: () => {
      invalidateAll();
      onSaved?.();
    },
  });

  const handleAccountChange = (nextAccountId: string) => {
    setSelectedAccountId(nextAccountId);
    const nextOptions = (motherOptionsByAccount.get(nextAccountId) ?? []).filter(
      (o) => o.mother_account !== ''
    );
    setMotherMode(nextOptions.length > 0 ? nextOptions[0].mother_account : ACCOUNT_DEFAULT_SENTINEL);
    setCustomMotherAccount('');
  };

  const handleAddNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveAccountId || !dailyPenalty || !effectiveDate) return;

    let finalMother = '';
    if (resolvedMotherMode === ACCOUNT_DEFAULT_SENTINEL) {
      finalMother = '';
    } else if (resolvedMotherMode === CUSTOM_MOTHER_SENTINEL) {
      finalMother = customMotherAccount.trim().toUpperCase();
      if (!finalMother) return;
    } else {
      finalMother = resolvedMotherMode.trim().toUpperCase();
    }

    const parsedPenalty = Number(dailyPenalty);
    const parsedGrace = Math.max(0, Math.trunc(Number(graceDays) || 0));
    if (Number.isNaN(parsedPenalty) || parsedPenalty < 0) return;

    saveMutation.mutate({
      account_id: effectiveAccountId,
      mother_account: finalMother,
      daily_penalty: parsedPenalty,
      grace_period_days: parsedGrace,
      effective_date: effectiveDate,
      is_active: true,
    });
  };

  const startEdit = (rate: VacancyPenaltyRateRow) => {
    setEditingId(rate.id);
    setEditDailyPenalty(String(rate.daily_penalty));
    setEditGraceDays(String(rate.grace_period_days));
    setEditEffectiveDate(rate.effective_date);
  };

  const handleSaveEdit = (rate: VacancyPenaltyRateRow) => {
    if (editDailyPenalty === '' || !editEffectiveDate) return;
    const parsedPenalty = Number(editDailyPenalty);
    const parsedGrace = Math.max(0, Math.trunc(Number(editGraceDays) || 0));
    if (Number.isNaN(parsedPenalty) || parsedPenalty < 0) return;

    saveMutation.mutate({
      id: rate.id,
      account_id: rate.account_id,
      mother_account: rate.mother_account,
      daily_penalty: parsedPenalty,
      grace_period_days: parsedGrace,
      effective_date: editEffectiveDate,
      is_active: rate.is_active,
      remarks: rate.remarks,
    });
  };

  const filteredRates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rates.filter((r) => {
      if (activeOnly && !r.is_active) return false;
      if (!q) return true;
      const motherLabel = r.mother_account || 'all / account default';
      return (
        r.account_name.toLowerCase().includes(q) ||
        motherLabel.toLowerCase().includes(q)
      );
    });
  }, [rates, searchQuery, activeOnly]);

  const mutationError = saveMutation.error || toggleMutation.error;

  return (
    <div className="space-y-4 rounded-xl border border-border-default bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-text-primary">
            Vacancy Penalty Rates (Mother Account Matrix)
          </h3>
          <p className="text-xs text-text-secondary">
            Configure daily vacancy penalty rates &amp; grace periods per Account &amp; Mother Account.
            Setting a rate automatically populates all matching stores and preserves prior months via effective dating.
          </p>
        </div>
        {!canEdit && (
          <span className="inline-flex items-center rounded-full border border-border-default bg-surface-muted px-2.5 py-0.5 text-[11px] font-medium text-text-secondary">
            Read-only (Data Team editable)
          </span>
        )}
      </div>

      {canEdit && (
        <form
          onSubmit={handleAddNew}
          className="space-y-3 rounded-lg border border-border-subtle bg-surface-muted p-3"
        >
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-12">
            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] font-semibold text-text-secondary">
                Account
              </label>
              <select
                value={effectiveAccountId}
                onChange={(e) => handleAccountChange(e.target.value)}
                disabled={isLoadingTargets}
                className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                required
              >
                <option value="">-- Select Account --</option>
                {accounts.map((acc) => (
                  <option key={acc.account_id} value={acc.account_id}>
                    {acc.account_name}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-3">
              <label className="mb-1 block text-[11px] font-semibold text-text-secondary">
                Mother Account
              </label>
              <select
                value={resolvedMotherMode}
                onChange={(e) => setMotherMode(e.target.value)}
                disabled={!effectiveAccountId}
                className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30 disabled:opacity-60"
                required
              >
                {!effectiveAccountId && <option value="">Select an account first</option>}
                {effectiveAccountId &&
                  currentAccountMotherOptions.map((opt) => (
                    <option key={opt.mother_account} value={opt.mother_account}>
                      {opt.mother_account} ({opt.store_count} {opt.store_count === 1 ? 'store' : 'stores'})
                    </option>
                  ))}
                {effectiveAccountId && (
                  <option value={ACCOUNT_DEFAULT_SENTINEL}>
                    All / Account Default ({accountTotalStoreCount}{' '}
                    {accountTotalStoreCount === 1 ? 'store' : 'stores'})
                  </option>
                )}
                {effectiveAccountId && (
                  <option value={CUSTOM_MOTHER_SENTINEL}>+ Custom Mother Account...</option>
                )}
              </select>
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-[11px] font-semibold text-text-secondary">
                Daily Penalty (₱)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                placeholder="e.g. 600"
                value={dailyPenalty}
                onChange={(e) => setDailyPenalty(e.target.value)}
                className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                required
              />
            </div>

            <div className="md:col-span-1">
              <label className="mb-1 block text-[11px] font-semibold text-text-secondary">
                Grace (d)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={graceDays}
                onChange={(e) => setGraceDays(e.target.value)}
                className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                required
              />
            </div>

            <div className="md:col-span-2">
              <label className="mb-1 block text-[11px] font-semibold text-text-secondary">
                Effective Date
              </label>
              <input
                type="date"
                value={effectiveDate}
                onChange={(e) => setEffectiveDate(e.target.value)}
                className="w-full rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                required
              />
            </div>

            <div className="flex items-end md:col-span-1">
              <button
                type="submit"
                disabled={saveMutation.isPending || !effectiveAccountId}
                className="w-full cursor-pointer rounded-md bg-brand-button px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-brand-button-hover disabled:cursor-not-allowed disabled:opacity-50 dark:text-zinc-950"
              >
                {saveMutation.isPending ? 'Saving...' : '+ Save'}
              </button>
            </div>
          </div>

          {resolvedMotherMode === CUSTOM_MOTHER_SENTINEL && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                placeholder="Enter custom Mother Account name (e.g. SUPER 8)"
                value={customMotherAccount}
                onChange={(e) => setCustomMotherAccount(e.target.value.toUpperCase())}
                className="w-full max-w-sm rounded-md border border-border-strong bg-surface px-2.5 py-1.5 text-xs uppercase text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
                required
              />
              <span className="text-[11px] text-text-muted">
                Normalized to uppercase; auto-applies to stores matching this Mother Account.
              </span>
            </div>
          )}
        </form>
      )}

      {mutationError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          Failed to save penalty rate:{' '}
          {mutationError instanceof Error
            ? mutationError.message
            : 'Ensure you have Data Team permissions (Super Admin, Head Admin, or Encoder).'}
        </div>
      )}

      {ratesError && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          Failed to load penalty rates:{' '}
          {ratesError instanceof Error ? ratesError.message : 'Permission or schema error'}
        </div>
      )}

      {/* Search & Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search account or mother account..."
            className="w-full rounded-lg border border-border-default bg-surface py-1.5 pl-8 pr-7 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer text-text-muted hover:text-text-primary"
              aria-label="Clear search"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-text-secondary">
            <input
              type="checkbox"
              checked={activeOnly}
              onChange={(e) => setActiveOnly(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-border-strong"
            />
            <span>Active only</span>
          </label>
          <span className="text-[11px] font-medium text-text-muted">
            {filteredRates.length} {filteredRates.length === 1 ? 'rule' : 'rules'}
          </span>
        </div>
      </div>

      {/* Rates Matrix Table */}
      <div className="overflow-x-auto rounded-lg border border-border-subtle">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border-subtle bg-table-header text-[11px] font-semibold text-text-secondary">
            <tr>
              <th className="px-3 py-2">Account</th>
              <th className="px-3 py-2">Mother Account</th>
              <th className="px-3 py-2 text-right">Stores Covered</th>
              <th className="px-3 py-2 text-right">Daily Penalty</th>
              <th className="px-3 py-2 text-right">Grace Days</th>
              <th className="px-3 py-2">Effective Date</th>
              <th className="px-3 py-2">Status</th>
              {canEdit && <th className="px-3 py-2 text-right">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle bg-surface">
            {isLoadingRates && (
              <tr>
                <td colSpan={canEdit ? 8 : 7} className="px-3 py-6 text-center text-text-muted">
                  Loading penalty rates...
                </td>
              </tr>
            )}
            {!isLoadingRates && filteredRates.length === 0 && (
              <tr>
                <td colSpan={canEdit ? 8 : 7} className="px-3 py-6 text-center text-text-muted">
                  No vacancy penalty rates configured yet. Use the form above to add one (e.g. PERFECT S8 / SUPER 8 / ₱600).
                </td>
              </tr>
            )}
            {!isLoadingRates &&
              filteredRates.map((rate) => {
                const isEditing = editingId === rate.id;
                const matchedStoreCount =
                  storeCountMap.get(`${rate.account_id}::${rate.mother_account}`) ?? 0;

                return (
                  <tr key={rate.id} className="hover:bg-surface-hover">
                    <td className="px-3 py-2 font-medium text-text-primary">{rate.account_name}</td>
                    <td className="px-3 py-2">
                      {rate.mother_account ? (
                        <span className="inline-flex items-center rounded-md border border-border-default bg-surface-muted px-2 py-0.5 font-mono text-[11px] font-semibold text-text-primary">
                          {rate.mother_account}
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-900/50 dark:bg-indigo-950/40 dark:text-indigo-300">
                          All / Account Default
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
                      {matchedStoreCount} {matchedStoreCount === 1 ? 'store' : 'stores'}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-text-primary">
                      {isEditing ? (
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={editDailyPenalty}
                          onChange={(e) => setEditDailyPenalty(e.target.value)}
                          className="w-24 rounded border border-border-strong bg-surface px-2 py-1 text-right text-xs text-text-primary"
                        />
                      ) : (
                        `₱${Number(rate.daily_penalty).toLocaleString('en-PH', { minimumFractionDigits: 2 })}`
                      )}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-text-secondary">
                      {isEditing ? (
                        <input
                          type="number"
                          min="0"
                          step="1"
                          value={editGraceDays}
                          onChange={(e) => setEditGraceDays(e.target.value)}
                          className="w-16 rounded border border-border-strong bg-surface px-2 py-1 text-right text-xs text-text-primary"
                        />
                      ) : (
                        `${rate.grace_period_days}d`
                      )}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-text-secondary">
                      {isEditing ? (
                        <input
                          type="date"
                          value={editEffectiveDate}
                          onChange={(e) => setEditEffectiveDate(e.target.value)}
                          className="rounded border border-border-strong bg-surface px-2 py-1 text-xs text-text-primary"
                        />
                      ) : (
                        rate.effective_date
                      )}
                    </td>
                    <td className="px-3 py-2">
                      {canEdit ? (
                        <button
                          type="button"
                          disabled={toggleMutation.isPending}
                          onClick={() =>
                            toggleMutation.mutate({ id: rate.id, isActive: !rate.is_active })
                          }
                          title="Click to toggle active status"
                          className={`inline-flex cursor-pointer rounded-full px-2 py-0.5 text-[11px] font-medium transition ${
                            rate.is_active
                              ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'bg-surface-muted text-text-muted hover:bg-surface-hover'
                          }`}
                        >
                          {rate.is_active ? 'Active' : 'Inactive'}
                        </button>
                      ) : (
                        <span
                          className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            rate.is_active
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'bg-surface-muted text-text-muted'
                          }`}
                        >
                          {rate.is_active ? 'Active' : 'Inactive'}
                        </span>
                      )}
                    </td>
                    {canEdit && (
                      <td className="px-3 py-2 text-right">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={saveMutation.isPending}
                              onClick={() => handleSaveEdit(rate)}
                              className="cursor-pointer rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="cursor-pointer rounded border border-border-default px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEdit(rate)}
                            className="cursor-pointer rounded border border-border-default px-2 py-1 text-[11px] font-medium text-text-primary hover:bg-surface-hover"
                          >
                            Edit
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
