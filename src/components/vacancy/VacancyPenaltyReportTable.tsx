'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchVacancyPenalties, VacancyPenaltyRow } from '@/lib/queries/vacancyPenalties';
import { PenaltyConfigurationForm, PdcaPenaltyDashboard } from '@/components/feature-plan/FeaturePlanComponents';

interface VacancyPenaltyReportTableProps {
  accountId?: string | null;
}

export function VacancyPenaltyReportTable({ accountId = null }: VacancyPenaltyReportTableProps) {
  const [month, setMonth] = useState<string>(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['vacancy-penalties', accountId, month],
    queryFn: () => fetchVacancyPenalties(accountId, month),
  });

  const grouped = useMemo(() => {
    const map = new Map<string, { accountName: string; totalPenalty: number; items: VacancyPenaltyRow[] }>();
    for (const r of rows) {
      const existing = map.get(r.account_id) ?? {
        accountName: r.account_name,
        totalPenalty: 0,
        items: [],
      };
      existing.totalPenalty += Number(r.total_penalty || 0);
      existing.items.push(r);
      map.set(r.account_id, existing);
    }
    return Array.from(map.entries());
  }, [rows]);

  const grandTotal = useMemo(
    () => rows.reduce((sum, r) => sum + Number(r.total_penalty || 0), 0),
    [rows]
  );

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Vacancy Penalty Report</h3>
          <p className="text-xs text-slate-500">
            Automated daily calculation excluding days covered by Active/Approved MOSES HQ Relievers.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-800"
          />
          <div className="rounded-lg bg-rose-50 px-3 py-1.5 text-sm font-semibold text-rose-700">
            Total: ₱{grandTotal.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
          </div>
        </div>
      </div>

      {isLoading && <div className="py-8 text-center text-sm text-slate-500">Calculating penalties...</div>}
      {error && (
        <div className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">
          Failed to load vacancy penalties.
        </div>
      )}

      {!isLoading && !error && grouped.length === 0 && (
        <div className="py-8 text-center text-sm text-slate-500">
          No open vacancy penalties recorded for {month}.
        </div>
      )}

      {!isLoading &&
        !error &&
        grouped.map(([accId, group]) => (
          <div key={accId} className="overflow-hidden rounded-lg border border-slate-200">
            <div className="flex items-center justify-between bg-slate-50 px-4 py-2.5">
              <span className="text-sm font-semibold text-slate-800">{group.accountName}</span>
              <span className="text-sm font-semibold text-rose-700">
                ₱{group.totalPenalty.toLocaleString('en-PH', { minimumFractionDigits: 2 })}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 bg-white text-slate-500">
                  <tr>
                    <th className="px-4 py-2 font-medium">Store</th>
                    <th className="px-4 py-2 font-medium">VCode</th>
                    <th className="px-4 py-2 font-medium">Position</th>
                    <th className="px-4 py-2 text-right font-medium">Daily Rate</th>
                    <th className="px-4 py-2 text-right font-medium">Vacant Days</th>
                    <th className="px-4 py-2 text-right font-medium">Reliever Covered</th>
                    <th className="px-4 py-2 text-right font-medium">Uncovered Days</th>
                    <th className="px-4 py-2 text-right font-medium">Accrued Penalty</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {group.items.map((item, idx) => (
                    <tr key={`${item.vcode}-${item.position}-${idx}`} className="hover:bg-slate-50">
                      <td className="px-4 py-2 font-medium text-slate-800">{item.store_name}</td>
                      <td className="px-4 py-2 font-mono text-slate-600">{item.vcode}</td>
                      <td className="px-4 py-2 text-slate-700">{item.position}</td>
                      <td className="px-4 py-2 text-right text-slate-700">
                        ₱{Number(item.daily_rate).toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-700">{item.total_vacant_days}</td>
                      <td className="px-4 py-2 text-right text-emerald-700">{item.covered_days}</td>
                      <td className="px-4 py-2 text-right font-medium text-amber-700">{item.uncovered_days}</td>
                      <td className="px-4 py-2 text-right font-semibold text-rose-700">
                        ₱{Number(item.total_penalty).toLocaleString('en-PH', { minimumFractionDigits: 2 })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
    </div>
  );
}
