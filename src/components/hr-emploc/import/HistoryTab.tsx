"use client";

import React, { useMemo, useState } from "react";
import {
  History,
  Loader2,
  RefreshCw,
  Search,
  Undo2,
} from "lucide-react";
import {
  type HrEmplocImportBatch,
  useImportBatches,
  useRollbackImportBatch,
} from "@/lib/queries/hr_emploc_import";
import { BatchDetailsModal } from "./BatchDetailsModal";
import { RollbackBatchModal } from "./RollbackBatchModal";
import { TablePagination } from "@/components/shared/TablePagination";

interface HistoryTabProps {
  canAct: boolean;
}

export function HistoryTab({ canAct }: HistoryTabProps) {
  const [search, setSearch] = useState("");
  const [selectedBatch, setSelectedBatch] = useState<HrEmplocImportBatch | null>(
    null,
  );
  const [rollingBackBatch, setRollingBackBatch] =
    useState<HrEmplocImportBatch | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [historyPage, setHistoryPage] = useState(1);
  const HISTORY_PAGE_SIZE = 15;

  const { data: batches = [], isLoading, refetch, isFetching } = useImportBatches();
  const rollbackMutation = useRollbackImportBatch();

  const historyBatches = useMemo(() => {
    return batches.filter((b) => b.status !== "pending_approval");
  }, [batches]);

  const filteredBatches = useMemo(() => {
    if (!search.trim()) return historyBatches;
    const q = search.toLowerCase();
    return historyBatches.filter(
      (b) =>
        b.fileName.toLowerCase().includes(q) ||
        (b.groupName && b.groupName.toLowerCase().includes(q)) ||
        (b.uploadedByName && b.uploadedByName.toLowerCase().includes(q)) ||
        (b.approvedByName && b.approvedByName.toLowerCase().includes(q)) ||
        (b.rejectedByName && b.rejectedByName.toLowerCase().includes(q)),
    );
  }, [historyBatches, search]);

  const totalHistoryPages = Math.max(1, Math.ceil(filteredBatches.length / HISTORY_PAGE_SIZE));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const paginatedBatches = useMemo(() => {
    const startIndex = (safeHistoryPage - 1) * HISTORY_PAGE_SIZE;
    return filteredBatches.slice(startIndex, startIndex + HISTORY_PAGE_SIZE);
  }, [filteredBatches, safeHistoryPage]);

  return (
    <div className="space-y-4 text-xs">
      {/* Search and refresh toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative w-full sm:w-72">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-text-muted" />
          <input
            className="w-full rounded-lg border border-border-default bg-surface pl-8 pr-3 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus:border-brand-primary focus:outline-hidden focus:ring-1 focus:ring-brand-primary shadow-2xs"
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search processed batches..."
            type="text"
            value={search}
          />
        </div>

        <button
          className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-surface-hover transition shadow-2xs self-start sm:self-auto cursor-pointer"
          disabled={isFetching}
          onClick={() => void refetch()}
          type="button"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
          <span>Refresh History</span>
        </button>
      </div>

      {actionError && (
        <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-xs text-[var(--danger-text)] flex items-center justify-between">
          <span>{actionError}</span>
          <button
            className="text-[var(--danger-text)] hover:opacity-80 font-semibold cursor-pointer"
            onClick={() => setActionError(null)}
            type="button"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* History List */}
      {isLoading ? (
        <div className="flex h-56 flex-col items-center justify-center gap-2">
          <Loader2 className="h-6 w-6 animate-spin text-brand-primary" />
          <p className="text-xs text-text-muted">Loading import history...</p>
        </div>
      ) : filteredBatches.length === 0 ? (
        <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-dashed border-border-default bg-surface text-center p-6">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-text-muted mb-2 border border-border-subtle">
            <History className="h-6 w-6" />
          </div>
          <h4 className="text-sm font-bold text-text-primary">No Import History</h4>
          <p className="mt-1 text-xs text-text-muted max-w-sm">
            {search
              ? "No history records match your search criteria."
              : "Processed batches (Approved, Rejected, Rolled Back) will appear here for audit traceability."}
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-border-subtle bg-surface overflow-x-auto">
          <table className="w-full min-w-[920px] table-fixed text-left text-sm">
            <thead className="bg-surface-muted border-b border-border-subtle">
              <tr>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-20">Batch #</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-48">File Name</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-28">Status</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-20">Records</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-28">Group</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-32">Uploaded By</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-40">Approved / Rejected By</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-24">Date</th>
                <th className="text-xs font-semibold px-2.5 py-1.5 text-text-muted w-40 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle">
              {paginatedBatches.map((batch) => {
                const isApproved = batch.status === "approved";
                const isRejected = batch.status === "rejected";
                const isRolledBack = batch.status === "rolled_back";
                const actorName = isRejected
                  ? `[Rej] ${batch.rejectedByName || "Admin"}`
                  : isRolledBack
                  ? `[RB] ${batch.rolledBackByName || "Admin"}`
                  : isApproved
                  ? batch.approvedByName || "Admin"
                  : "—";
                const reasonTitle = isRejected
                  ? `Rejected by ${batch.rejectedByName || "Admin"} • Reason: ${batch.rejectionReasonCode || "—"}${batch.rejectionReasonNote ? ` (${batch.rejectionReasonNote})` : ""}`
                  : isRolledBack
                  ? `Rolled back by ${batch.rolledBackByName || "Admin"}${batch.rollbackReason ? ` • Reason: "${batch.rollbackReason}"` : ""}`
                  : isApproved
                  ? `${batch.createdRows} record(s) created • Approved by ${batch.approvedByName || "Admin"}`
                  : "";

                return (
                  <tr
                    key={batch.id}
                    onClick={() => setSelectedBatch(batch)}
                    className="cursor-pointer transition hover:bg-surface-muted/50"
                  >
                    <td className="px-2.5 py-1.5 align-middle font-mono text-xs font-semibold text-text-primary whitespace-nowrap">
                      #{batch.id.slice(0, 8)}
                    </td>
                    <td className="px-2.5 py-1.5 align-middle font-medium text-text-primary text-xs" title={batch.fileName}>
                      <span className="truncate block">{batch.fileName}</span>
                    </td>
                    <td className="px-2.5 py-1.5 align-middle whitespace-nowrap" title={reasonTitle}>
                      <span
                        className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-medium whitespace-nowrap leading-none ${
                          isRejected || isRolledBack
                            ? "bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)]"
                            : "bg-surface-muted text-text-primary border border-border-default"
                        }`}
                      >
                        {batch.status.replace("_", " ")}
                      </span>
                    </td>
                    <td className="px-2.5 py-1.5 align-middle font-mono text-xs font-medium text-text-primary whitespace-nowrap">
                      {batch.createdRows ?? 0}
                    </td>
                    <td className="px-2.5 py-1.5 align-middle text-text-muted text-xs" title={batch.groupName || "—"}>
                      <span className="truncate block">{batch.groupName || "—"}</span>
                    </td>
                    <td className="px-2.5 py-1.5 align-middle text-text-muted text-xs" title={batch.uploadedByName || "Encoder"}>
                      <span className="truncate block">{batch.uploadedByName || "Encoder"}</span>
                    </td>
                    <td className="px-2.5 py-1.5 align-middle text-text-muted text-xs" title={reasonTitle || actorName}>
                      <span className="truncate block">{actorName}</span>
                    </td>
                    <td
                      className="px-2.5 py-1.5 align-middle text-text-muted text-xs whitespace-nowrap"
                      title={batch.uploadedAt ? new Date(batch.uploadedAt).toLocaleString() : "—"}
                    >
                      {batch.uploadedAt ? new Date(batch.uploadedAt).toLocaleDateString() : "—"}
                    </td>
                    <td className="px-2.5 py-1.5 align-middle whitespace-nowrap text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <button
                          className="rounded-md border border-border-default bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-primary hover:bg-surface-hover transition cursor-pointer"
                          onClick={(e) => {
                            e.stopPropagation();
                            setSelectedBatch(batch);
                          }}
                          type="button"
                        >
                          View Rows
                        </button>
                        {isApproved && canAct && (
                          <button
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--danger-border)] bg-[var(--danger-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--danger-text)] hover:opacity-90 transition cursor-pointer"
                            disabled={rollbackMutation.isPending}
                            onClick={(e) => {
                              e.stopPropagation();
                              setRollingBackBatch(batch);
                            }}
                            type="button"
                          >
                            <Undo2 className="h-3 w-3" />
                            <span>Rollback</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <TablePagination
            page={safeHistoryPage}
            pageSize={HISTORY_PAGE_SIZE}
            totalCount={filteredBatches.length}
            onPageChange={setHistoryPage}
          />
        </div>
      )}

      {/* Row inspector modal */}
      <BatchDetailsModal
        batch={selectedBatch}
        canAct={false}
        isOpen={Boolean(selectedBatch)}
        onClose={() => setSelectedBatch(null)}
      />

      {/* Rollback confirmation modal */}
      {rollingBackBatch && (
        <RollbackBatchModal
          fileName={rollingBackBatch.fileName}
          isOpen={Boolean(rollingBackBatch)}
          onClose={() => setRollingBackBatch(null)}
          onConfirm={async (reason) => {
            setActionError(null);
            try {
              await rollbackMutation.mutateAsync({
                batchId: rollingBackBatch.id,
                reason,
              });
              void refetch();
            } catch (err: unknown) {
              setActionError(
                err instanceof Error ? err.message : "Failed to rollback import",
              );
            }
          }}
        />
      )}
    </div>
  );
}
