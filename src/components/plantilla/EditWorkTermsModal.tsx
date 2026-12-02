'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchCoordinatorDb,
  updatePlantillaWorkTerms,
} from '@/lib/queries/plantillaWorkTerms';

interface EditWorkTermsModalProps {
  isOpen: boolean;
  onClose: () => void;
  plantillaId: string;
  employeeName: string;
  initialDailyRate: number | null;
  initialAllowance: number;
  initialCoordinator: string;
  onSaved?: () => void;
}

const CREATE_NEW_OPTION = '__CREATE_NEW__';

export function EditWorkTermsModal(props: EditWorkTermsModalProps) {
  if (!props.isOpen) return null;
  return <EditWorkTermsForm key={props.plantillaId} {...props} />;
}

function EditWorkTermsForm({
  onClose,
  plantillaId,
  employeeName,
  initialDailyRate,
  initialAllowance,
  initialCoordinator,
  onSaved,
}: EditWorkTermsModalProps) {
  const queryClient = useQueryClient();
  const [dailyRate, setDailyRate] = useState(
    initialDailyRate != null && initialDailyRate > 0 ? String(initialDailyRate) : ''
  );
  const [allowance, setAllowance] = useState(String(initialAllowance ?? 0));
  const [selectedCoordinator, setSelectedCoordinator] = useState(initialCoordinator || '');
  const [newCoordinatorName, setNewCoordinatorName] = useState('');

  const { data: coordinators = [] } = useQuery({
    queryKey: ['coordinator-db'],
    queryFn: fetchCoordinatorDb,
    enabled: true,
  });

  const saveMutation = useMutation({
    mutationFn: updatePlantillaWorkTerms,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['plantilla-compensation'] });
      queryClient.invalidateQueries({ queryKey: ['coordinator-db'] });
      queryClient.invalidateQueries({ queryKey: ['plantilla-detail'] });
      onSaved?.();
      onClose();
    },
  });

  const isCreatingNew = selectedCoordinator === CREATE_NEW_OPTION;
  const resolvedCoordinator = isCreatingNew
    ? newCoordinatorName.trim()
    : selectedCoordinator.trim();

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsedRate = dailyRate.trim() !== '' ? Number(dailyRate) : null;
    const parsedAllowance = allowance.trim() !== '' ? Number(allowance) : 0;

    if (parsedRate != null && (isNaN(parsedRate) || parsedRate < 0)) return;
    if (isNaN(parsedAllowance) || parsedAllowance < 0) return;

    saveMutation.mutate({
      plantillaId,
      dailyRate: parsedRate,
      allowance: parsedAllowance,
      coordinatorName: resolvedCoordinator,
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl">
        <div className="mb-4 flex items-center justify-between border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Edit Compensation & Coordinator</h3>
            <p className="text-xs text-slate-500">{employeeName}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100"
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Daily Wage / Base Rate (₱)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={dailyRate}
              onChange={(e) => setDailyRate(e.target.value)}
              placeholder="e.g. 645.00"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Daily Allowance (₱)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={allowance}
              onChange={(e) => setAllowance(e.target.value)}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Account, position, area, or city-specific allowance.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">
              Assigned Coordinator (coordinator_db)
            </label>
            <select
              value={selectedCoordinator}
              onChange={(e) => setSelectedCoordinator(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
            >
              <option value="">— Unassigned —</option>
              {initialCoordinator &&
                !coordinators.some(
                  (c) => c.name.toLowerCase() === initialCoordinator.toLowerCase()
                ) && (
                  <option value={initialCoordinator}>{initialCoordinator}</option>
                )}
              {coordinators.map((coord) => (
                <option key={coord.id} value={coord.name}>
                  {coord.name}
                </option>
              ))}
              <option value={CREATE_NEW_OPTION}>+ Add New Coordinator...</option>
            </select>

            {isCreatingNew && (
              <input
                type="text"
                value={newCoordinatorName}
                onChange={(e) => setNewCoordinatorName(e.target.value)}
                placeholder="Enter new coordinator full name"
                className="mt-2 w-full rounded-lg border border-blue-300 bg-blue-50/30 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none"
                required
              />
            )}
          </div>

          {saveMutation.isError && (
            <div className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {saveMutation.error instanceof Error
                ? saveMutation.error.message
                : 'Failed to update compensation & coordinator.'}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saveMutation.isPending}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saveMutation.isPending ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
