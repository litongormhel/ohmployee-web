"use client";

import { useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/shared/Modal";
import { RejectionReasonField } from "@/components/shared/RejectionReasonField";
import { TablePagination } from "@/components/shared/TablePagination";
import type { ApprovalStatusTab } from "@/lib/queries/requests";
import {
  processPositionRequest,
  type AccountPositionRequest,
} from "@/lib/queries/positionRequests";
import { POSITION_REQUEST_REJECTION_REASONS } from "@/lib/utils/rejectionReasons";

interface PositionRequestsDataTableProps {
  requests: AccountPositionRequest[];
  tab: ApprovalStatusTab;
  page?: number;
  pageSize?: number;
  totalCount?: number;
  onPageChange?: (newPage: number) => void;
  onPageSizeChange?: (newPageSize: number) => void;
}

function formatDate(dateStr: string | null): string {
  if (!dateStr) return "—";
  try {
    return new Date(dateStr).toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  } catch {
    return dateStr;
  }
}

const STATUS_STYLES: Record<AccountPositionRequest["status"], string> = {
  Pending: "bg-amber-50 text-amber-700 border-amber-200",
  Approved: "bg-emerald-50 text-emerald-700 border-emerald-200",
  Rejected: "bg-rose-50 text-rose-700 border-rose-200",
};

export function PositionRequestsDataTable({
  requests,
  tab,
  page,
  pageSize,
  totalCount,
  onPageChange,
  onPageSizeChange,
}: PositionRequestsDataTableProps) {
  const queryClient = useQueryClient();
  const currentPage = page ?? 1;
  const currentPageSize = pageSize ?? 10;
  const count = totalCount ?? requests.length;

  const paginatedRequests = useMemo(() => {
    const start = (currentPage - 1) * currentPageSize;
    return requests.slice(start, start + currentPageSize);
  }, [requests, currentPage, currentPageSize]);

  const [selectedRejectRequest, setSelectedRejectRequest] =
    useState<AccountPositionRequest | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const [rejectReasonError, setRejectReasonError] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const processMutation = useMutation({
    mutationFn: processPositionRequest,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["position-requests"] });
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
    },
  });

  const handleApprove = async (req: AccountPositionRequest) => {
    setActionError(null);
    try {
      await processMutation.mutateAsync({
        requestId: req.id,
        action: "create_and_link",
      });
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : "Failed to approve position request."
      );
    }
  };

  const handleOpenReject = (req: AccountPositionRequest) => {
    setActionError(null);
    setRejectionReason("");
    setRejectReasonError(false);
    setSelectedRejectRequest(req);
  };

  const handleConfirmReject = async () => {
    if (!selectedRejectRequest) return;
    setActionError(null);
    if (!rejectionReason.trim()) {
      setRejectReasonError(true);
      return;
    }
    try {
      await processMutation.mutateAsync({
        requestId: selectedRejectRequest.id,
        action: "reject",
        rejectionReason: rejectionReason.trim(),
      });
      setSelectedRejectRequest(null);
    } catch (err: unknown) {
      setActionError(
        err instanceof Error ? err.message : "Failed to reject position request."
      );
    }
  };

  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border-default bg-surface-base">
      {actionError && (
        <div className="border-b border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700">
          {actionError}
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 z-10 bg-table-header text-xs font-semibold text-text-secondary border-b border-table-rule-section">
            <tr>
              <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">Account</th>
              <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">Requested Position</th>
              <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">Justification</th>
              <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">Submitted</th>
              <th scope="col" className="px-4 py-2.5 font-semibold whitespace-nowrap">Status</th>
              {tab === "pending" && (
                <th scope="col" className="px-4 py-2.5 font-semibold text-right whitespace-nowrap">Actions</th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {paginatedRequests.map((req) => (
              <tr key={req.id} className="hover:bg-surface-hover">
                <td className="px-4 py-2.5 font-medium text-text-primary">
                  {req.accounts?.account_name ?? req.account_id}
                </td>
                <td className="px-4 py-2.5 font-semibold text-text-primary">
                  {req.requested_position_name}
                </td>
                <td className="max-w-md px-4 py-2.5 text-text-secondary">
                  {req.justification}
                  {req.status === "Rejected" && req.rejection_reason && (
                    <span className="mt-1 block text-[11px] italic text-rose-600">
                      Reason: {req.rejection_reason}
                    </span>
                  )}
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-text-secondary">
                  {formatDate(req.created_at)}
                </td>
                <td className="px-4 py-2.5">
                  <span
                    className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLES[req.status]}`}
                  >
                    {req.status}
                  </span>
                </td>
                {tab === "pending" && (
                  <td className="px-4 py-2.5 text-right">
                    {req.status === "Pending" ? (
                      <div className="inline-flex gap-2">
                        <button
                          type="button"
                          disabled={processMutation.isPending}
                          onClick={() => handleApprove(req)}
                          className="rounded-md bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Create & Link
                        </button>
                        <button
                          type="button"
                          disabled={processMutation.isPending}
                          onClick={() => handleOpenReject(req)}
                          className="rounded-md bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 hover:bg-rose-100"
                        >
                          Reject
                        </button>
                      </div>
                    ) : (
                      <span className="text-text-muted">—</span>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="border-t border-border-default px-4 py-3">
        <TablePagination
          page={currentPage}
          pageSize={currentPageSize}
          totalCount={count}
          onPageChange={(p) => onPageChange?.(p)}
          onPageSizeChange={(s) => onPageSizeChange?.(s)}
        />
      </div>

      <Modal
        isOpen={Boolean(selectedRejectRequest)}
        onClose={() => setSelectedRejectRequest(null)}
        title="Reject Position Request"
        subtitle={
          selectedRejectRequest
            ? `${selectedRejectRequest.requested_position_name} · ${selectedRejectRequest.accounts?.account_name ?? "Account"}`
            : undefined
        }
        footer={
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setSelectedRejectRequest(null)}
              className="rounded-md border border-border-default bg-surface-base px-3 py-1.5 text-xs font-medium text-text-secondary hover:bg-surface-hover"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={processMutation.isPending}
              onClick={handleConfirmReject}
              className="rounded-md bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              Confirm Rejection
            </button>
          </div>
        }
      >
        <div className="space-y-2">
          <label className="block text-xs font-medium text-text-secondary">
            Rejection reason <span className="text-rose-600">*</span>
          </label>
          <RejectionReasonField
            key={selectedRejectRequest?.id ?? "closed"}
            options={POSITION_REQUEST_REJECTION_REASONS}
            value={rejectionReason}
            onChange={(value) => {
              setRejectionReason(value);
              if (value.trim()) setRejectReasonError(false);
            }}
            error={rejectReasonError}
            disabled={processMutation.isPending}
            placeholder="Provide additional details for rejecting this position request..."
          />
          {rejectReasonError && (
            <p className="text-[11px] font-medium text-rose-600">
              Rejection reason is required.
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}
