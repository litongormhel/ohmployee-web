'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Settings2 } from 'lucide-react';
import { Modal } from '@/components/shared/Modal';
import { VacancyPenaltyRatesMatrix } from '@/components/more/VacancyPenaltyRatesMatrix';
import {
  exportVacancyPenaltiesCsv,
  exportVacancyPenaltiesXlsx,
  fetchVacancyPenalties,
  VacancyPenaltyRow,
} from '@/lib/queries/vacancyPenalties';

interface VacancyPenaltyReportTableProps {
  accountId?: string | null;
  canEditRates?: boolean;
  canExport?: boolean;
}

interface MotherAccountGroup {
  motherAccountKey: string;
  motherAccountLabel: string;
  totalPenalty: number;
  items: VacancyPenaltyRow[];
}

interface AccountGroup {
  accountId: string;
  accountName: string;
  totalPenalty: number;
  slotCount: number;
  motherGroups: MotherAccountGroup[];
}

function formatSlotStatusBadge(status: string): { label: string; className: string } {
  const norm = status.toLowerCase();
  if (norm === 'open') {
    return {
      label: 'Open',
      className:
        'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-900/50',
    };
  }
  if (norm === 'pipeline') {
    return {
      label: 'Pipeline',
      className:
        'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-900/50',
    };
  }
  if (norm === 'hr_processing') {
    return {
      label: 'HR Emploc',
      className:
        'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-900/50',
    };
  }
  if (norm === 'occupied' || norm === 'filled') {
    return {
      label: 'Filled',
      className:
        'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-900/50',
    };
  }
  if (norm === 'hc_reduced') {
    return {
      label: 'HC Reduced',
      className:
        'bg-surface-muted text-text-secondary border-border-default',
    };
  }
  return {
    label: status === 'closed' ? 'Closed' : status,
    className: 'bg-surface-muted text-text-secondary border-border-default',
  };
}

export function VacancyPenaltyReportTable({
  accountId = null,
  canEditRates = false,
  canExport = true,
}: VacancyPenaltyReportTableProps) {
  const [month, setMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [includeUnconfigured, setIncludeUnconfigured] = useState(false);
  const [ratesModalOpen, setRatesModalOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['vacancy-penalties', accountId, month, includeUnconfigured],
    queryFn: () => fetchVacancyPenalties(accountId, month, includeUnconfigured),
  });

  const groupedAccounts = useMemo<AccountGroup[]>(() => {
    const accountMap = new Map<
      string,
      {
        accountName: string;
        totalPenalty: number;
        slotCount: number;
        motherMap: Map<string, MotherAccountGroup>;
      }
    >();

    for (const r of rows) {
      let accEntry = accountMap.get(r.account_id);
      if (!accEntry) {
        accEntry = {
          accountName: r.account_name,
          totalPenalty: 0,
          slotCount: 0,
          motherMap: new Map(),
        };
        accountMap.set(r.account_id, accEntry);
      }

      const penaltyVal = Number(r.total_penalty || 0);
      accEntry.totalPenalty += penaltyVal;
      accEntry.slotCount += 1;

      const mKey = r.mother_account ? r.mother_account.toUpperCase() : '__UNASSIGNED__';
      const mLabel = r.mother_account || 'Unassigned Mother Account';
      let mGroup = accEntry.motherMap.get(mKey);
      if (!mGroup) {
        mGroup = {
          motherAccountKey: mKey,
          motherAccountLabel: mLabel,
          totalPenalty: 0,
          items: [],
        };
        accEntry.motherMap.set(mKey, mGroup);
      }
      mGroup.totalPenalty += penaltyVal;
      mGroup.items.push(r);
    }

    return Array.from(accountMap.entries()).map(([id, entry]) => ({
      accountId: id,
      accountName: entry.accountName,
      totalPenalty: entry.totalPenalty,
      slotCount: entry.slotCount,
      motherGroups: Array.from(entry.motherMap.values()),
    }));
  }, [rows]);

  const grandTotal = useMemo(
    () => rows.reduce((sum, r) => sum + Number(r.total_penalty || 0), 0),
    [rows]
  );

  const handleExportCsv = () => {
    if (!rows.length) return;
    exportVacancyPenaltiesCsv(rows, month);
  };

  const handleExportXlsx = async () => {
    if (!rows.length || isExporting) return;
    setIsExporting(true);
    try {
      await exportVacancyPenaltiesXlsx(rows, month);
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="space-y-4 rounded-xl border border-border-default bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-text-primary">Vacancy Penalty Report</h3>
          <p className="text-xs text-text-secondary">
            Slot-based daily accrual across Open, Pipeline, HR Emploc &amp; mid-month transitions,
            pro-rated by roving HC share and excluding grace days &amp; Active/Approved MOSES HQ Relievers.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="h-8 rounded-lg border border-border-strong bg-surface px-2.5 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-500/30"
          />

          <button
            type="button"
            onClick={() => setIncludeUnconfigured((prev) => !prev)}
            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition ${
              includeUnconfigured
                ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300'
                : 'border-border-default bg-surface-muted text-text-secondary hover:bg-surface-hover hover:text-text-primary'
            }`}
          >
            <span>Include Unconfigured (₱0)</span>
          </button>

          {canExport && (
            <div className="inline-flex items-center gap-1.5">
              <button
                type="button"
                disabled={rows.length === 0 || isExporting}
                onClick={handleExportCsv}
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border-default bg-surface px-2.5 text-xs font-medium text-text-primary transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 text-text-secondary" />
                <span>CSV</span>
              </button>
              <button
                type="button"
                disabled={rows.length === 0 || isExporting}
                onClick={handleExportXlsx}
                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-lg border border-border-default bg-surface px-2.5 text-xs font-medium text-text-primary transition hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-text-secondary" />
                <span>{isExporting ? 'Exporting...' : 'XLSX'}</span>
              </button>
            </div>
          )}

          {canEditRates && (
            <button
              type="button"
              onClick={() => setRatesModalOpen(true)}
              className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-brand-button px-3 text-xs font-semibold text-white transition hover:bg-brand-button-hover dark:text-zinc-950"
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span>Manage Penalty Rates</span>
            </button>
          )}

          <div className="inline-flex h-8 items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 text-xs font-semibold text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
            <span>Total: ₱{grandTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}</span>
            <span className="text-[11px] font-medium opacity-80">
              ({rows.length} {rows.length === 1 ? 'slot' : 'slots'})
            </span>
          </div>
        </div>
      </div>

      {isLoading && (
        <div className="py-8 text-center text-sm text-text-secondary">
          Calculating slot penalties...
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          Failed to load vacancy penalties:{' '}
          {error instanceof Error ? error.message : 'Unexpected query error.'}
        </div>
      )}

      {!isLoading && !error && groupedAccounts.length === 0 && (
        <div className="rounded-lg border border-dashed border-border-default py-8 text-center text-sm text-text-secondary">
          No billable vacancy penalties recorded for {month}
          {!includeUnconfigured && ' (toggle "Include Unconfigured (₱0)" to inspect unfilled slots without a rate yet)'}.
        </div>
      )}

      {!isLoading &&
        !error &&
        groupedAccounts.map((accGroup) => (
          <div
            key={accGroup.accountId}
            className="overflow-hidden rounded-lg border border-border-default bg-surface"
          >
            {/* Account Level Header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-muted px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-text-primary">
                  {accGroup.accountName}
                </span>
                <span className="rounded-full border border-border-default bg-surface px-2 py-0.5 text-[11px] font-medium text-text-secondary">
                  {accGroup.slotCount} {accGroup.slotCount === 1 ? 'slot' : 'slots'}
                </span>
              </div>
              <span className="text-sm font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                ₱{accGroup.totalPenalty.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
              </span>
            </div>

            {/* Mother Account Sub-Groups */}
            <div className="divide-y divide-border-subtle">
              {accGroup.motherGroups.map((mGroup) => (
                <div key={`${accGroup.accountId}-${mGroup.motherAccountKey}`}>
                  <div className="flex items-center justify-between bg-surface-base/70 px-4 py-2 border-b border-border-subtle">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
                        Mother Account:
                      </span>
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          mGroup.motherAccountKey === '__UNASSIGNED__'
                            ? 'border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300'
                            : 'border border-border-default bg-surface-muted font-mono text-text-primary'
                        }`}
                      >
                        {mGroup.motherAccountLabel}
                      </span>
                      <span className="text-[11px] text-text-muted">
                        ({mGroup.items.length} {mGroup.items.length === 1 ? 'slot' : 'slots'})
                      </span>
                    </div>
                    <span className="text-xs font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                      Subtotal: ₱
                      {mGroup.totalPenalty.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                    </span>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-border-subtle bg-table-header text-[11px] font-semibold text-text-secondary">
                        <tr>
                          <th className="px-4 py-2">Store</th>
                          <th className="px-4 py-2">VCode / Slot</th>
                          <th className="px-4 py-2">Position</th>
                          <th className="px-4 py-2 text-right">Daily Rate</th>
                          <th className="px-4 py-2 text-right">Vacant</th>
                          <th className="px-4 py-2 text-right">Grace</th>
                          <th className="px-4 py-2 text-right">Reliever</th>
                          <th className="px-4 py-2 text-right">Billable</th>
                          <th className="px-4 py-2 text-right">Accrued Penalty</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle bg-surface">
                        {mGroup.items.map((item) => {
                          const statusBadge = formatSlotStatusBadge(item.slot_status);
                          const isUnconfigured =
                            item.rate_source === 'unconfigured' || item.daily_rate <= 0;

                          return (
                            <tr key={item.slot_id} className="hover:bg-surface-hover">
                              <td className="px-4 py-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-text-primary">
                                    {item.store_name}
                                  </span>
                                  {item.is_roving && (
                                    <span className="inline-flex items-center rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700 dark:border-indigo-900/50 dark:bg-indigo-950/40 dark:text-indigo-300">
                                      Roving {item.hc_share.toFixed(2)} HC
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="px-4 py-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono text-text-secondary">{item.vcode}</span>
                                  <span className="rounded bg-surface-muted px-1 py-0.5 font-mono text-[10px] text-text-muted">
                                    #{item.slot_ordinal}
                                  </span>
                                  <span
                                    className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${statusBadge.className}`}
                                  >
                                    {statusBadge.label}
                                  </span>
                                </div>
                              </td>

                              <td className="px-4 py-2 text-text-primary">{item.position}</td>

                              <td className="px-4 py-2 text-right tabular-nums">
                                {isUnconfigured ? (
                                  <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-700 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300">
                                    No Rate
                                  </span>
                                ) : (
                                  <div className="flex flex-col items-end">
                                    <span className="font-medium text-text-primary">
                                      ₱
                                      {item.daily_rate.toLocaleString('en-PH', {
                                        minimumFractionDigits: 2,
                                      })}
                                    </span>
                                    {item.hc_share < 1 && (
                                      <span className="text-[10px] text-text-muted">
                                        ₱
                                        {item.effective_daily_rate.toLocaleString('en-PH', {
                                          minimumFractionDigits: 2,
                                        })}{' '}
                                        eff.
                                      </span>
                                    )}
                                  </div>
                                )}
                              </td>

                              <td className="px-4 py-2 text-right tabular-nums text-text-secondary">
                                {item.total_vacant_days}
                              </td>
                              <td className="px-4 py-2 text-right tabular-nums text-text-muted">
                                {item.grace_days}
                              </td>
                              <td className="px-4 py-2 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                                {item.covered_days}
                              </td>
                              <td className="px-4 py-2 text-right font-medium tabular-nums text-amber-700 dark:text-amber-400">
                                {item.billable_days}
                              </td>
                              <td className="px-4 py-2 text-right font-semibold tabular-nums text-rose-700 dark:text-rose-300">
                                ₱
                                {item.total_penalty.toLocaleString('en-PH', {
                                  minimumFractionDigits: 2,
                                })}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}

      <Modal
        isOpen={ratesModalOpen}
        onClose={() => setRatesModalOpen(false)}
        title="Manage Vacancy Penalty Rates"
        subtitle="Configure effective-dated Daily Penalty & Grace Periods by Account and Mother Account."
        icon={Settings2}
        maxWidthClass="max-w-5xl"
      >
        <VacancyPenaltyRatesMatrix
          canEdit={canEditRates}
          defaultAccountId={accountId}
        />
      </Modal>
    </div>
  );
}
