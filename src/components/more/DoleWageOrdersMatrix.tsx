'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  DoleWageOrder,
  fetchDoleWageOrders,
  PH_DOLE_REGIONS,
  upsertDoleWageOrder,
} from '@/lib/queries/doleWageOrders';

interface DoleWageOrdersMatrixProps {
  canEdit?: boolean;
}

export function DoleWageOrdersMatrix({ canEdit = false }: DoleWageOrdersMatrixProps) {
  const queryClient = useQueryClient();
  const [region, setRegion] = useState<string>('NCR');
  const [wageOrderNumber, setWageOrderNumber] = useState('');
  const [baseRate, setBaseRate] = useState('');
  const [effectiveDate, setEffectiveDate] = useState('');

  // Inline row editing state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editOrderNo, setEditOrderNo] = useState('');
  const [editBaseRate, setEditBaseRate] = useState('');
  const [editEffectiveDate, setEditEffectiveDate] = useState('');

  const { data: orders = [], isLoading, error } = useQuery({
    queryKey: ['dole-wage-orders'],
    queryFn: () => fetchDoleWageOrders(false),
  });

  const saveMutation = useMutation({
    mutationFn: upsertDoleWageOrder,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['dole-wage-orders'] });
      setRegion('NCR');
      setWageOrderNumber('');
      setBaseRate('');
      setEffectiveDate('');
      setEditingId(null);
    },
  });

  const handleAddNew = (e: React.FormEvent) => {
    e.preventDefault();
    if (!region.trim() || !wageOrderNumber.trim() || !baseRate || !effectiveDate) return;
    saveMutation.mutate({
      region,
      wage_order_number: wageOrderNumber,
      base_rate: Number(baseRate),
      standard_allowance: 0,
      effective_date: effectiveDate,
      is_active: true,
    });
  };

  const startEdit = (order: DoleWageOrder) => {
    setEditingId(order.id);
    setEditOrderNo(order.wage_order_number);
    setEditBaseRate(String(order.base_rate));
    setEditEffectiveDate(order.effective_date);
  };

  const handleSaveEdit = (order: DoleWageOrder) => {
    if (!editOrderNo.trim() || !editBaseRate || !editEffectiveDate) return;
    saveMutation.mutate({
      id: order.id,
      region: order.region,
      wage_order_number: editOrderNo,
      base_rate: Number(editBaseRate),
      standard_allowance: 0,
      effective_date: editEffectiveDate,
      is_active: order.is_active,
    });
  };

  return (
    <div className="space-y-4 rounded-xl border border-border-default bg-surface-primary p-4 shadow-sm">
      <div>
        <h3 className="text-base font-semibold text-text-primary">DOLE Wage Orders & Rates</h3>
        <p className="text-xs text-text-muted">
          Manage regional minimum base wage orders for Plantilla & Vacancy reference (allowances are configured per Account, Position, Area, and City).
        </p>
      </div>

      {canEdit && (
        <form onSubmit={handleAddNew} className="grid grid-cols-1 gap-3 rounded-lg border border-border-default bg-surface-secondary p-3 md:grid-cols-5">
        <select
          value={region}
          onChange={(e) => setRegion(e.target.value)}
          className="rounded-md border border-border-default bg-surface-primary px-2.5 py-1.5 text-sm text-text-primary"
          required
        >
          {PH_DOLE_REGIONS.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>
        <input
          type="text"
          placeholder="New Order No. (e.g. NCR-26)"
          value={wageOrderNumber}
          onChange={(e) => setWageOrderNumber(e.target.value)}
          className="rounded-md border border-border-default bg-surface-primary px-2.5 py-1.5 text-sm text-text-primary placeholder:text-text-muted"
          required
        />
        <input
          type="number"
          step="0.01"
          placeholder="Base Rate (₱)"
          value={baseRate}
          onChange={(e) => setBaseRate(e.target.value)}
          className="rounded-md border border-border-default bg-surface-primary px-2.5 py-1.5 text-sm text-text-primary placeholder:text-text-muted"
          required
        />
        <input
          type="date"
          value={effectiveDate}
          onChange={(e) => setEffectiveDate(e.target.value)}
          className="rounded-md border border-border-default bg-surface-primary px-2.5 py-1.5 text-sm text-text-primary dark:[color-scheme:dark]"
          required
        />
        <button
          type="submit"
          disabled={saveMutation.isPending}
          className="rounded-md bg-text-primary px-3 py-1.5 text-sm font-medium text-surface-primary hover:opacity-90 disabled:opacity-50"
        >
          {saveMutation.isPending ? 'Saving...' : '+ Add New Wage'}
        </button>
      </form>
      )}

      {saveMutation.isError && (
        <div className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
          Failed to save DOLE wage order. Ensure you have Data Team permissions (Super Admin, Head Admin, or Encoder).
        </div>
      )}

      {error && (
        <div className="rounded-lg bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
          Failed to load DOLE wage orders: {error instanceof Error ? error.message : 'Permission or schema error'}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-border-default text-text-muted">
            <tr>
              <th className="px-3 py-2 font-medium">Region</th>
              <th className="px-3 py-2 font-medium">Wage Order #</th>
              <th className="px-3 py-2 text-right font-medium">Base Rate</th>
              <th className="px-3 py-2 font-medium">Effective Date</th>
              <th className="px-3 py-2 font-medium">Status</th>
              {canEdit && <th className="px-3 py-2 text-right font-medium">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-default">
            {isLoading && (
              <tr>
                <td colSpan={6} className="px-3 py-6 text-center text-text-muted">
                  Loading wage orders...
                </td>
              </tr>
            )}
            {!isLoading &&
              orders.map((order) => {
                const isEditing = editingId === order.id;
                return (
                  <tr key={order.id} className="hover:bg-surface-hover">
                    <td className="px-3 py-2 font-medium text-text-primary">{order.region}</td>
                    <td className="px-3 py-2 font-mono text-text-secondary">
                      {isEditing ? (
                        <input
                          type="text"
                          value={editOrderNo}
                          onChange={(e) => setEditOrderNo(e.target.value)}
                          className="w-28 rounded border border-border-default bg-surface-primary px-2 py-1 text-xs text-text-primary"
                        />
                      ) : (
                        order.wage_order_number
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-text-primary">
                      {isEditing ? (
                        <input
                          type="number"
                          step="0.01"
                          value={editBaseRate}
                          onChange={(e) => setEditBaseRate(e.target.value)}
                          className="w-24 rounded border border-border-default bg-surface-primary px-2 py-1 text-right text-xs text-text-primary"
                        />
                      ) : (
                        `₱${Number(order.base_rate).toFixed(2)}`
                      )}
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {isEditing ? (
                        <input
                          type="date"
                          value={editEffectiveDate}
                          onChange={(e) => setEditEffectiveDate(e.target.value)}
                          className="rounded border border-border-default bg-surface-primary px-2 py-1 text-xs text-text-primary dark:[color-scheme:dark]"
                        />
                      ) : (
                        order.effective_date
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ${
                          order.is_active
                            ? 'bg-emerald-500/15 text-emerald-500'
                            : 'bg-surface-secondary text-text-muted'
                        }`}
                      >
                        {order.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canEdit && (
                      <td className="px-3 py-2 text-right">
                        {isEditing ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={saveMutation.isPending}
                              onClick={() => handleSaveEdit(order)}
                              className="rounded bg-emerald-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded border border-border-default px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => startEdit(order)}
                            className="rounded border border-border-default px-2 py-1 text-[11px] font-medium text-text-primary hover:bg-surface-hover"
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
