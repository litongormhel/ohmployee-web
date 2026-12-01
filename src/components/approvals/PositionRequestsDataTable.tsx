'use client';

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchPositionRequests,
  processPositionRequest,
  AccountPositionRequest,
} from '@/lib/queries/positionRequests';

export function PositionRequestsDataTable() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<'Pending' | 'Approved' | 'Rejected'>('Pending');

  const { data: requests = [], isLoading } = useQuery({
    queryKey: ['position-requests', statusFilter],
    queryFn: () => fetchPositionRequests(statusFilter),
  });

  const processMutation = useMutation({
    mutationFn: processPositionRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['position-requests'] });
    },
  });

  const handleApproveNew = (req: AccountPositionRequest) => {
    processMutation.mutate({
      requestId: req.id,
      action: 'create_and_link',
    });
  };

  const handleReject = (req: AccountPositionRequest) => {
    const reason = window.prompt('Rejection reason (optional):') ?? undefined;
    processMutation.mutate({
      requestId: req.id,
      action: 'reject',
      rejectionReason: reason,
    });
  };

  return (
    <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900">Position Requests</h3>
          <p className="text-xs text-slate-500">
            Review unlisted position requests from Ops and link or create master positions.
          </p>
        </div>
        <div className="flex gap-1.5 rounded-lg bg-slate-100 p-1">
          {(['Pending', 'Approved', 'Rejected'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => setStatusFilter(status)}
              className={`rounded-md px-3 py-1 text-xs font-medium ${
                statusFilter === status
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {status}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 text-slate-500">
            <tr>
              <th className="px-3 py-2 font-medium">Account</th>
              <th className="px-3 py-2 font-medium">Requested Position</th>
              <th className="px-3 py-2 font-medium">Justification</th>
              <th className="px-3 py-2 font-medium">Status</th>
              <th className="px-3 py-2 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                  Loading position requests...
                </td>
              </tr>
            )}
            {!isLoading && requests.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                  No {statusFilter.toLowerCase()} position requests.
                </td>
              </tr>
            )}
            {!isLoading &&
              requests.map((req) => (
                <tr key={req.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-medium text-slate-800">
                    {req.accounts?.name ?? req.account_id}
                  </td>
                  <td className="px-3 py-2 font-semibold text-slate-900">
                    {req.requested_position_name}
                  </td>
                  <td className="max-w-md px-3 py-2 text-slate-600">{req.justification}</td>
                  <td className="px-3 py-2">
                    <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                      {req.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right">
                    {req.status === 'Pending' && (
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          disabled={processMutation.isPending}
                          onClick={() => handleApproveNew(req)}
                          className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Create & Link
                        </button>
                        <button
                          type="button"
                          disabled={processMutation.isPending}
                          onClick={() => handleReject(req)}
                          className="rounded-md bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
