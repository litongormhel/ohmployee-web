'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchDoleWageOrders, upsertDoleWageOrder } from '@/lib/queries/doleWageOrders';

export function DoleWageOrdersMatrix() {
  const queryClient = useQueryClient();
  const [region, setRegion] = useState('');
  const [wageOrderNumber, setWageOrderNumber] = useState('');
  const [baseRate, setBaseRate] = useState('');
  const [standardAllowance, setStandardAllowance] = useState('0');
  const [effectiveDate, setEffectiveDate] = useState('');

  const { data: orders = [], isLoading } = useQuery({
    queryKey: ['dole-wage-orders'],
    queryFn: () => fetchDoleWageOrders(false),
  });

  const saveMutation = useMutation({
    mutationFn: upsertDoleWageOrder,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dole-wage-orders'] });
      setRegion('');
      setWageOrderNumber('');
      setBaseRate('');
      setStandardAllowance('0');
      setEffectiveDate('');
    },
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!region.trim() || !wageOrderNumber.trim() || !baseRate || !effectiveDate) return;
    saveMutation.mutate({
      region,
      wage_order_number: wageOrderNumber,
      base_rate: Number(baseRate),
      standard_allowance: Number(standardAllowance || 0),
      effective_date: effectiveDate,
      is_active: true,
    });
  };

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div>
        <h3 className="text-base font-semibold text-slate-900">DOLE Wage Orders & Rates</h3>
        <p className="text-xs text-slate-500">
          Manage regional minimum wage orders for Plantilla & Vacancy reference (no Payroll linkage).
        </p>
      </div>

      <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 rounded-lg bg-slate-50 p-3 md:grid-cols-6">
        <input
          type="text"
          placeholder="Region (e.g. NCR)"
          value={region}
          onChange={(e) => setRegion(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          required
        />
        <input
          type="text"
          placeholder="Order No. (e.g. NCR-25)"
          value={wageOrderNumber}
          onChange={(e) => setWageOrderNumber(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          required
        />
        <input
          type="number"
          step="0.01"
          placeholder="Base Rate"
          value={baseRate}
          onChange={(e) => setBaseRate(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          required
        />
        <input
          type="number"
          step="0.01"
          placeholder="Allowance"
          value={standardAllowance}
          onChange={(e) => setStandardAllowance(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
        />
        <input
          type="date"
          value={effectiveDate}
          onChange={(e) => setEffectiveDate(e.target.value)}
          className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          required
        />
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : 'Save Order'}
        </button>
      </form>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Region</th>
              <th className="px-3 py-2 font-medium">Wage Order #</th>
              <th className="px-3 py-2 text-right font-medium">Base Rate</th>
              <th className="px-3 py-2 text-right font-medium">Allowance</th>
              <th className="px-3 py-2 text-right font-medium">Combined Rate</th>
              <th className="px-3 py-2 font-medium">Effective Date</th>
              <th className="px-3 py-2 font-medium">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading && (
              <tr>
                <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                  Loading wage orders...
                </td>
              </tr>
            )}
            {!isLoading &&
              orders.map((order) => {
                const combined = Number(order.base_rate) + Number(order.standard_allowance);
                return (
                  <tr key={order.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-medium text-slate-800">{order.region}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">{order.wage_order_number}</td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      ₱{Number(order.base_rate).toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right text-slate-700">
                      ₱{Number(order.standard_allowance).toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-slate-900">
                      ₱{combined.toFixed(2)}
                    </td>
                    <td className="px-3 py-2 text-slate-600">{order.effective_date}</td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          order.is_active
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {order.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
