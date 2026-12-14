"use client";

import { useState } from "react";
import { AlertCircle, Loader2, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/shared/Modal";
import {
  PLANTILLA_DELETION_REASONS,
  type PlantillaDeletionReason,
  requestPlantillaDeletion,
} from "@/lib/queries/plantilla";

type RequestPlantillaDeletionModalProps = {
  isOpen: boolean;
  onClose: () => void;
  plantillaId: string;
  employeeName: string;
  vcode: string;
  onSuccess: () => void;
};

export function RequestPlantillaDeletionModal({
  isOpen,
  onClose,
  plantillaId,
  employeeName,
  vcode,
  onSuccess,
}: RequestPlantillaDeletionModalProps) {
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<PlantillaDeletionReason>("Wrong Entry");
  const [remarks, setRemarks] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setIsSubmitting(true);

    try {
      await requestPlantillaDeletion({
        plantillaId,
        reason,
        remarks: remarks.trim() || null,
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["plantilla"] }),
        queryClient.invalidateQueries({ queryKey: ["approvals"] }),
      ]);
      onSuccess();
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to submit deletion request."
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Request Plantilla Deletion"
      maxWidthClass="max-w-lg"
      disableBackdropClick={true}
      isSubmitting={isSubmitting}
      isDirty={Boolean(remarks.trim())}
    >
      <div className="space-y-4">
        <div className="flex items-center gap-2 pb-2 border-b border-border-subtle">
          <div className="p-1.5 bg-[var(--danger-bg)] text-[var(--danger-text)] rounded border border-[var(--danger-border)]">
            <Trash2 className="h-4 w-4" />
          </div>
          <div>
            <h4 className="text-sm font-semibold text-text-primary">
              Deletion Request
            </h4>
            <p className="text-[11px] text-text-muted">
              Submit an auditable request to delete this plantilla record
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="rounded-md border border-border-subtle bg-surface-muted p-3 text-xs space-y-1">
            <div className="flex justify-between items-center">
              <span className="text-text-muted">Employee:</span>
              <span className="font-semibold text-text-primary">{employeeName}</span>
            </div>
            <div className="flex justify-between items-center">
              <span className="text-text-muted">VCode:</span>
              <span className="font-mono text-text-primary">{vcode || "—"}</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="plantilla-deletion-reason"
              className="block text-xs font-semibold text-text-primary"
            >
              Reason <span className="text-danger-text">*</span>
            </label>
            <select
              id="plantilla-deletion-reason"
              value={reason}
              onChange={(e) => setReason(e.target.value as PlantillaDeletionReason)}
              disabled={isSubmitting}
              className="w-full rounded-lg border border-border-default bg-surface-primary px-3 py-2 text-xs text-text-primary focus:outline-none focus:ring-2 focus:ring-brand-primary/30"
            >
              {PLANTILLA_DELETION_REASONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="plantilla-deletion-remarks"
              className="block text-xs font-semibold text-text-primary"
            >
              Remarks (Optional)
            </label>
            <textarea
              id="plantilla-deletion-remarks"
              rows={3}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              disabled={isSubmitting}
              placeholder="Provide additional context for the approver..."
              className="w-full rounded-lg border border-border-default bg-surface-primary px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-brand-primary/30"
            />
          </div>

          {errorMsg && (
            <div className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-bg/50 p-3 text-xs text-danger-text">
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-border-subtle">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-3 py-2 rounded-lg border border-border-default bg-surface-primary hover:bg-surface-muted text-xs font-semibold text-text-primary transition cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-danger-text hover:opacity-90 text-white text-xs font-semibold transition cursor-pointer disabled:opacity-50"
            >
              {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{isSubmitting ? "Submitting..." : "Submit Deletion Request"}</span>
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
