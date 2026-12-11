"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileSpreadsheet,
  History,
  Layers,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  UploadCloud,
  X,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Modal } from "@/components/shared/Modal";
import { Pagination, usePagination } from "@/components/shared/Pagination";
import { BatchImportPageShell } from "@/components/more/BatchImportPageShell";
import { useCurrentUser } from "@/lib/auth";
import { useUsersList } from "@/lib/queries/users";
import {
  downloadPlantillaImportTemplate,
  parseSpreadsheetToRows,
  PLANTILLA_REQUIRED_HEADERS,
  validateSpreadsheetScopeContext,
} from "@/lib/utils/data_control_xlsx";
import { coalescePlantillaBatch } from "@/lib/utils/plantilla_normalization";
import {
  approvePlantillaImportBatch,
  approvePlantillaImportRollback,
  emergencyRollbackPlantillaImport,
  formatRollbackRemaining,
  humanizeRollbackError,
  IMPORT_ROLLBACK_REASONS,
  PlantillaImportBatch,
  PlantillaRowValidationError,
  rejectPlantillaImportBatch,
  rejectPlantillaImportRollback,
  requestPlantillaImportRollback,
  submitPlantillaBaselineImport,
  SubmitPlantillaImportResult,
  validatePlantillaBaselineImport,
  ValidatePlantillaImportResult,
  useDataControlAccounts,
  useDataControlGroups,
  usePlantillaImportBatches,
  usePlantillaImportRollbackHistory,
  usePlantillaImportRows,
} from "@/lib/queries/dataControl";

export interface PlantillaImportModalProps {
  isOpen?: boolean;
  onClose: () => void;
}

const METRIC_SUMMARY_KEYS = new Set([
  "total_rows",
  "valid_rows",
  "flagged_rows",
  "skipped_rows",
  "blocked_rows",
  "roving_detected",
  "new_stores_count",
  "existing_stores_count",
  "existing_employees_count",
  "over_20_store_warnings",
]);

function getActualErrorEntries(errorSummary?: Record<string, number | unknown>): [string, number][] {
  if (!errorSummary || typeof errorSummary !== "object") return [];
  return Object.entries(errorSummary)
    .filter(([key, val]) => {
      if (METRIC_SUMMARY_KEYS.has(key)) return false;
      const num = Number(val);
      return !isNaN(num) && num > 0;
    })
    .map(([key, val]) => [key, Number(val)]);
}

export function formatFriendlyValidationMessage(
  err: { field?: string; conflictType?: string; conflictingEmpNo?: string; dobStatus?: string; msg?: string }
): string {
  const rawMsg = err.msg || "";
  const conflictType = err.conflictType || "";
  const field = err.field || "";
  const conflictingEmp = err.conflictingEmpNo ? ` (${err.conflictingEmpNo})` : "";
  const dobStatus = err.dobStatus || "";

  // 1. Underage employee
  if (conflictType === "underage_employee_under_18" || rawMsg.toLowerCase().includes("underage")) {
    return "Underage employee. Minimum legal working age is 18.";
  }

  // 2. Mismatched date hired across rows
  if (
    field === "DATE_HIRED" &&
    (conflictType === "core_identity_mismatch_in_batch" || rawMsg.toLowerCase().includes("distinct date_hired"))
  ) {
    return "Mismatched hired date across roving store rows.";
  }

  // 3. Mismatched date hired against DB
  if (field === "DATE_HIRED" && conflictType === "core_identity_mismatch_with_db") {
    return "Hire date does not match master record in database.";
  }

  // 4. Mismatched name/suffix across rows in batch
  if (
    ["LAST_NAME", "FIRST_NAME", "MIDDLE_NAME", "SUFFIX"].includes(field) &&
    conflictType === "core_identity_mismatch_in_batch"
  ) {
    return field === "SUFFIX"
      ? "Mismatched name suffix across roving store rows."
      : "Mismatched employee name across roving store rows.";
  }

  // 5. Mismatched name/suffix against DB
  if (
    ["LAST_NAME", "FIRST_NAME", "MIDDLE_NAME", "SUFFIX"].includes(field) &&
    conflictType === "core_identity_mismatch_with_db"
  ) {
    return field === "SUFFIX"
      ? "Name suffix does not match master record in database."
      : "Employee name does not match master record in database.";
  }

  // 6. Duplicate identity (same person assigned multiple distinct employee numbers in batch)
  if (conflictType === "duplicate_identity_distinct_emp_no") {
    const empMatch = rawMsg.match(/\(([^)]+)\)/);
    const empList = empMatch ? ` (${empMatch[1]})` : conflictingEmp;
    if (dobStatus === "missing_dob" || rawMsg.toLowerCase().includes("without date of birth")) {
      return `Same full name assigned multiple Emp Nos${empList} without Date of Birth. Add DATE_OF_BIRTH (or SUFFIX) to confirm distinct persons, or use the same Emp No for roving.`;
    }
    return `Multiple employee numbers assigned to the same person${empList} with identical Date of Birth. Roving employees must share the same Emp No.`;
  }

  // 7. Duplicate identity against DB (Suffix + DOB disambiguation)
  if (conflictType === "duplicate_identity_db_mismatch") {
    if (dobStatus === "same_dob") {
      return `Employee already exists in database with a different Emp No${conflictingEmp} and the same Date of Birth.`;
    }
    if (dobStatus === "file_dob_missing") {
      return `Same full name exists in database${conflictingEmp}. Add DATE_OF_BIRTH (or SUFFIX) in the file to verify this is a different person, or correct the Emp No.`;
    }
    if (dobStatus === "db_dob_missing") {
      return `Same full name exists in database${conflictingEmp}, which has no Date of Birth on file. Update the existing employee's Date of Birth (or add SUFFIX) before uploading.`;
    }
    if (dobStatus === "both_dob_missing") {
      return `Same full name exists in database${conflictingEmp} and both records lack Date of Birth. Populate Date of Birth (or SUFFIX) on the existing profile and file first.`;
    }
    return rawMsg || `Employee already exists in database with a different Emp No${conflictingEmp}.`;
  }

  // 7b. Namesake verified via distinct Date of Birth or DB missing DOB (non-blocking warnings)
  if (conflictType === "same_name_distinct_dob") {
    return rawMsg || `Namesake detected${conflictingEmp} — distinct Date of Birth verified. Confirm in Review Queue.`;
  }
  if (conflictType === "same_name_db_dob_missing") {
    return rawMsg || `Same full name exists in database${conflictingEmp} with no Date of Birth on file. Verify in Review Queue.`;
  }

  // 8. Inactive plantilla status lock
  if (conflictType === "inactive_or_archived_existing_record") {
    return "Employee exists in plantilla with inactive/archived status. Re-import blocked.";
  }

  // 8b. Rollback-safe employee (re-upload permitted)
  if (conflictType === "rollback_safe_employee") {
    return "Rollback record detected — eligible for re-upload.";
  }

  // 9. Cross-account active employee
  if (conflictType === "cross_account_employee") {
    return "Employee is currently active under a different account.";
  }

  // 10. Required fields
  if (rawMsg.includes("is required")) {
    return rawMsg.replace(/_/g, " ");
  }

  // 11. Schedule errors
  if (conflictType === "invalid_schedule_days" || field === "SCHEDULE_DAYS") {
    return rawMsg;
  }

  // Fallback: strip technical bracket prefixes like "[FIELD]: "
  return rawMsg.replace(/^\[[^\]]+\]:\s*/, "");
}

type TabType = "upload" | "review" | "history";

export function PlantillaImportModal({ isOpen = true, onClose }: PlantillaImportModalProps) {
  const queryClient = useQueryClient();
  const currentUser = useCurrentUser();
  const { data: usersList = [] } = useUsersList();

  const userMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of usersList) {
      if (u.fullName) {
        if (u.id) map.set(u.id.toLowerCase(), u.fullName);
        if (u.authUserId) map.set(u.authUserId.toLowerCase(), u.fullName);
      }
    }
    return map;
  }, [usersList]);

  const formatActor = (actor?: string | null): string => {
    if (!actor) return "—";
    const trimmed = actor.trim();
    const lower = trimmed.toLowerCase();
    if (userMap.has(lower)) {
      return userMap.get(lower)!;
    }
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (uuidRegex.test(trimmed)) {
      return `${trimmed.slice(0, 8)}...`;
    }
    return trimmed;
  };

  const [activeTab, setActiveTab] = useState<TabType>("upload");

  // Selection & staging
  const [selectedGroupId, setSelectedGroupId] = useState<string>("");
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [file, setFile] = useState<File | null>(null);
  const [parsedRows, setParsedRows] = useState<Record<string, string>[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  // Dry-run Pre-Upload Validation state
  const [validationResult, setValidationResult] = useState<ValidatePlantillaImportResult | null>(null);
  const [isValidating, setIsValidating] = useState(false);
  const [uploadPreviewFilter, setUploadPreviewFilter] = useState<"all" | "blocked" | "flagged" | "valid" | "skipped">("all");

  // Review detail & action
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isActionPending, setIsActionPending] = useState(false);

  // Dedicated Rejection Modal state
  const [rejectTargetBatch, setRejectTargetBatch] = useState<PlantillaImportBatch | null>(null);
  const [isRejectModalOpen, setIsRejectModalOpen] = useState(false);
  const [rejectionNote, setRejectionNote] = useState("");
  const [rejectionNoteError, setRejectionNoteError] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((prev) => (prev === msg ? null : prev));
    }, 4000);
  };

  const openRejectModal = (batch: PlantillaImportBatch) => {
    setRejectTargetBatch(batch);
    setRejectionNote("");
    setRejectionNoteError(null);
    setIsRejectModalOpen(true);
  };

  const closeRejectModal = () => {
    if (isActionPending) return;
    setIsRejectModalOpen(false);
    setRejectTargetBatch(null);
    setRejectionNote("");
    setRejectionNoteError(null);
  };

  const handleConfirmRejection = async () => {
    if (!rejectTargetBatch) return;

    const trimmed = rejectionNote.trim();
    if (!trimmed) {
      setRejectionNoteError("Please provide an audited reason note for rejection.");
      return;
    }

    setIsActionPending(true);
    setRejectionNoteError(null);
    setActionError(null);
    try {
      await rejectPlantillaImportBatch({
        batchId: rejectTargetBatch.id,
        reasonCode: "other",
        reasonNote: trimmed,
      });
      const batchShortId = rejectTargetBatch.id.slice(0, 8);
      closeRejectModal();
      refetchBatches();
      queryClient.invalidateQueries({ queryKey: ["plantilla-import-batches"] });
      setSelectedBatchId(null);
      showToast(`Plantilla batch #${batchShortId} has been successfully rejected.`);
      setReviewNotice({
        type: "success",
        message: `Plantilla batch #${batchShortId} has been rejected.`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setRejectionNoteError(msg || "Failed to reject plantilla batch.");
    } finally {
      setIsActionPending(false);
    }
  };

  // Rollback Governance & History state
  const [historySelectedBatch, setHistorySelectedBatch] = useState<PlantillaImportBatch | null>(null);
  const [historyRowSearch, setHistoryRowSearch] = useState("");
  const [isRequestRollbackOpen, setIsRequestRollbackOpen] = useState(false);
  const [selectedRollbackReason, setSelectedRollbackReason] = useState<string>("wrong_batch");
  const [rollbackRemarks, setRollbackRemarks] = useState("");
  const [isApproveRollbackConfirmOpen, setIsApproveRollbackConfirmOpen] = useState(false);
  const [isEmergencyRollbackOpen, setIsEmergencyRollbackOpen] = useState(false);
  const [emergencyReason, setEmergencyReason] = useState("");
  const [isRollbackHistoryOpen, setIsRollbackHistoryOpen] = useState(false);
  const [rollbackActionBusy, setRollbackActionBusy] = useState(false);
  const [rollbackActionError, setRollbackActionError] = useState<string | null>(null);
  const [rollbackActionSuccess, setRollbackActionSuccess] = useState<string | null>(null);

  type RowFilterType = "all" | "blocked" | "flagged" | "valid" | "skipped";
  const [rowFilter, setRowFilter] = useState<RowFilterType>("all");
  const [historyRowFilter, setHistoryRowFilter] = useState<RowFilterType>("all");
  const [reviewNotice, setReviewNotice] = useState<{ type: "error" | "warning" | "success"; message: string } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: groups = [] } = useDataControlGroups();
  const { data: accounts = [], isLoading: isLoadingAccounts } = useDataControlAccounts(selectedGroupId || null);
  const { data: batches = [], refetch: refetchBatches, isLoading: isLoadingBatches, isFetching: isFetchingBatches } = usePlantillaImportBatches();
  const { data: previewRows = [], isLoading: isLoadingPreviewRows } = usePlantillaImportRows(selectedBatchId);
  const { data: historyRows = [], isLoading: isLoadingHistoryRows } = usePlantillaImportRows(historySelectedBatch?.id || null);

  const filteredPreviewRows = useMemo(() => {
    if (rowFilter === "all") return previewRows;
    return previewRows.filter((r) => r.validationStatus === rowFilter);
  }, [previewRows, rowFilter]);

  const filteredHistoryRows = useMemo(() => {
    const q = historyRowSearch.trim().toLowerCase();
    return historyRows.filter((r) => {
      if (historyRowFilter !== "all" && r.validationStatus !== historyRowFilter) return false;
      if (!q) return true;
      return (
        (r.storeName || "").toLowerCase().includes(q) ||
        (r.vcode || "").toLowerCase().includes(q) ||
        (r.employeeName || "").toLowerCase().includes(q) ||
        (r.employeeNo || "").toLowerCase().includes(q) ||
        (r.position || "").toLowerCase().includes(q)
      );
    });
  }, [historyRows, historyRowFilter, historyRowSearch]);

  // RBAC resolution
  const roleStr = useMemo(() => {
    return (currentUser?.roleKey || currentUser?.roleName || "").toLowerCase();
  }, [currentUser]);

  const isSuperAdmin = useMemo(() => {
    return roleStr.includes("super_admin") || roleStr === "sa";
  }, [roleStr]);

  const isHeadAdmin = useMemo(() => {
    return roleStr.includes("head_admin") || roleStr === "ha";
  }, [roleStr]);

  const isEncoder = useMemo(() => {
    return roleStr.includes("encoder");
  }, [roleStr]);

  const canApprove = useMemo(() => {
    return isSuperAdmin || isHeadAdmin;
  }, [isSuperAdmin, isHeadAdmin]);

  const canRequestRollback = useMemo(() => {
    return isSuperAdmin || isHeadAdmin || isEncoder;
  }, [isSuperAdmin, isHeadAdmin, isEncoder]);

  const reviewableStatuses = useMemo(
    () => new Set(["draft_uploaded", "pending_approval", "pending_review", "validation_failed", "blocked", "partially_blocked"]),
    []
  );
  const pendingBatches = useMemo(
    () => batches.filter((b) => reviewableStatuses.has(b.status)),
    [batches, reviewableStatuses]
  );
  const [historySearch, setHistorySearch] = useState("");
  const historyBatches = useMemo(
    () => batches.filter((b) => !reviewableStatuses.has(b.status)),
    [batches, reviewableStatuses]
  );

  const filteredHistoryBatches = useMemo(() => {
    if (!historySearch.trim()) return historyBatches;
    const q = historySearch.toLowerCase();
    return historyBatches.filter(
      (b) =>
        b.id.toLowerCase().includes(q) ||
        b.fileName.toLowerCase().includes(q) ||
        (b.groupName && b.groupName.toLowerCase().includes(q)) ||
        (b.accountName && b.accountName.toLowerCase().includes(q)) ||
        (b.uploadedBy && b.uploadedBy.toLowerCase().includes(q)) ||
        (b.approvedByName && b.approvedByName.toLowerCase().includes(q)) ||
        (b.rejectedByName && b.rejectedByName.toLowerCase().includes(q))
    );
  }, [historyBatches, historySearch]);

  const historyPagination = usePagination({
    initialPage: 1,
    initialLimit: 10,
    totalCount: filteredHistoryBatches.length,
  });

  const paginatedHistoryBatches = useMemo(() => {
    return historyPagination.paginate(filteredHistoryBatches);
  }, [historyPagination, filteredHistoryBatches]);

  const handleGroupSelect = (gId: string) => {
    setSelectedGroupId(gId);
    setSelectedAccountId("");
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setFile(picked);
    setParseError(null);
    setSubmitSuccess(null);
    setIsParsing(true);

    try {
      const { headers, rows } = await parseSpreadsheetToRows(picked);
      const upperHeaders = new Set(headers.map((h) => h.toUpperCase()));
      const missing = PLANTILLA_REQUIRED_HEADERS.filter((req) => !upperHeaders.has(req));

      if (missing.length > 0) {
        throw new Error(`Missing required columns: ${missing.join(", ")}`);
      }
      const batchResult = coalescePlantillaBatch(rows);
      setParsedRows(batchResult.coalescedRows);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Failed to parse spreadsheet file.");
      setParsedRows([]);
    } finally {
      setIsParsing(false);
    }
  };

  // Run dry-run validation RPC as single source of truth when inputs are ready
  useEffect(() => {
    let isCancelled = false;
    const runValidation = async () => {
      if (!selectedGroupId || !selectedAccountId || parsedRows.length === 0 || !file) {
        setValidationResult(null);
        return;
      }

      setIsValidating(true);
      setParseError(null);
      try {
        const res = await validatePlantillaBaselineImport({
          fileName: file.name,
          groupId: selectedGroupId,
          accountId: selectedAccountId,
          rows: parsedRows,
        });
        if (!isCancelled) {
          const clientValidation = coalescePlantillaBatch(parsedRows);
          let additionalBlocked = 0;

          // Merge client-side batch validation errors (in-batch duplicate identity, schedule errors, etc.)
          for (const err of clientValidation.errors) {
            const rowIndex = err.rowNumber - 1;
            const row = res.rows[rowIndex];
            if (row) {
              row.validationErrors = row.validationErrors || [];
              const exists = row.validationErrors.some(
                (e) => e.conflictType === err.conflictType && e.field === err.field
              );
              if (!exists) {
                row.validationErrors.push({
                  field: err.field,
                  conflictType: err.conflictType,
                  msg: err.msg,
                });
                row.validationMessages = row.validationMessages || [];
                row.validationMessages.push(`[${err.field || "VALIDATION"}] ${err.msg}`);
                if (row.validationStatus === "valid" || row.validationStatus === "flagged") {
                  if (row.validationStatus === "valid") res.validRows--;
                  if (row.validationStatus === "flagged") res.flaggedRows--;
                  row.validationStatus = "blocked";
                  additionalBlocked++;
                }
              }
            }
          }

          // Merge client-side non-blocking warning flags (e.g. same_name_distinct_dob)
          let additionalFlagged = 0;
          for (const flg of clientValidation.flags) {
            const rowIndex = flg.rowNumber - 1;
            const row = res.rows[rowIndex];
            if (row && row.validationStatus !== "blocked") {
              row.validationFlags = row.validationFlags || [];
              const exists = row.validationFlags.some(
                (f) => f.conflictType === flg.conflictType || (flg.flag && f.flag === flg.flag)
              );
              if (!exists) {
                row.validationFlags.push({
                  flag: flg.flag,
                  conflictType: flg.conflictType,
                  msg: flg.msg,
                });
                row.validationMessages = row.validationMessages || [];
                row.validationMessages.push(`(Warning: ${flg.flag || "FLAG"}) ${flg.msg}`);
                if (row.validationStatus === "valid") {
                  res.validRows--;
                  row.validationStatus = "flagged";
                  additionalFlagged++;
                }
              }
            }
          }

          if (additionalFlagged > 0) {
            res.flaggedRows += additionalFlagged;
          }

          if (additionalBlocked > 0) {
            res.blockedRows += additionalBlocked;
            res.status = "invalid";
          }

          setValidationResult(res);
          if (res.blockedRows > 0) {
            setUploadPreviewFilter("blocked");
          } else {
            setUploadPreviewFilter("all");
          }
        }
      } catch (err: unknown) {
        if (!isCancelled) {
          const msg = err instanceof Error ? err.message : String(err);
          setParseError(`Validation check failed: ${msg}`);
          setValidationResult(null);
        }
      } finally {
        if (!isCancelled) {
          setIsValidating(false);
        }
      }
    };

    runValidation();
    return () => {
      isCancelled = true;
    };
  }, [selectedGroupId, selectedAccountId, parsedRows, file]);

  const handleSubmit = async () => {
    if (!selectedGroupId || !selectedAccountId || parsedRows.length === 0 || !file) {
      setParseError("Please select an operational Group, Account, and a valid spreadsheet.");
      return;
    }

    const currentGroup = groups.find((g) => g.id === selectedGroupId);
    const currentAccount = accounts.find((a) => a.id === selectedAccountId);
    const scopeCheck = validateSpreadsheetScopeContext(
      parsedRows,
      currentGroup?.label,
      currentAccount?.name
    );
    if (!scopeCheck.valid) {
      setParseError(scopeCheck.errors.join(" | "));
      return;
    }

    if (parsedRows.some((r) => r.__scheduleError)) {
      setParseError("Cannot submit: file contains invalid schedule days or rest day conflicts.");
      return;
    }

    const clientValidation = coalescePlantillaBatch(parsedRows);
    if (clientValidation.errors.length > 0) {
      setParseError(
        `Cannot submit: file contains ${clientValidation.errors.length} blocking error(s) (e.g. duplicate identity or schedule errors).`
      );
      return;
    }

    if (validationResult && validationResult.blockedRows > 0) {
      setParseError(
        `Cannot submit: file contains ${validationResult.blockedRows} blocked row(s). All blocking errors must be resolved before submission.`
      );
      return;
    }

    setIsSubmitting(true);
    setParseError(null);
    setReviewNotice(null);
    try {
      const result: SubmitPlantillaImportResult = await submitPlantillaBaselineImport({
        fileName: file.name,
        groupId: selectedGroupId,
        accountId: selectedAccountId,
        rows: parsedRows,
      });

      const breakdownText = `${result.validRows} valid · ${result.flaggedRows} warnings · ${result.blockedRows} blocked`;
      setSubmitSuccess(
        `Plantilla batch #${result.batchId.slice(0, 8)} submitted successfully for review (${breakdownText}).`
      );
      setReviewNotice({
        type: "success",
        message: `Plantilla batch #${result.batchId.slice(0, 8)} submitted successfully for review (${breakdownText}).`,
      });
      setRowFilter("all");

      setFile(null);
      setParsedRows([]);
      setValidationResult(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
      refetchBatches();
      setActiveTab("review");
      setSelectedBatchId(result.batchId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : (err as { message?: string })?.message || "Failed to submit plantilla import batch.";
      setParseError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApproveBatch = async (batchId: string) => {
    setIsActionPending(true);
    setActionError(null);
    try {
      await approvePlantillaImportBatch(batchId);
      refetchBatches();
      setSelectedBatchId(null);
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to approve plantilla batch.");
    } finally {
      setIsActionPending(false);
    }
  };

  const handleRollbackSuccess = (msg: string) => {
    setRollbackActionSuccess(msg);
    setRollbackActionError(null);
    refetchBatches();
    queryClient.invalidateQueries({ queryKey: ["plantilla-import-batches"] });
    queryClient.invalidateQueries({ queryKey: ["plantilla-import-rollback-history"] });
    queryClient.invalidateQueries({ queryKey: ["plantilla"] });
    queryClient.invalidateQueries({ queryKey: ["plantilla-scope-menu"] });
    queryClient.invalidateQueries({ queryKey: ["vacancies"] });
    queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
    queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
  };

  const handleDoRequestRollback = async () => {
    if (!historySelectedBatch || !selectedRollbackReason || rollbackRemarks.trim().length < 10) return;
    setRollbackActionBusy(true);
    setRollbackActionError(null);
    try {
      await requestPlantillaImportRollback({
        batchId: historySelectedBatch.id,
        reasonCode: selectedRollbackReason,
        reasonNote: rollbackRemarks.trim(),
      });
      setIsRequestRollbackOpen(false);
      setRollbackRemarks("");
      handleRollbackSuccess("Rollback request submitted for Super Admin approval.");
    } catch (err: unknown) {
      setRollbackActionError(humanizeRollbackError(err instanceof Error ? err.message : String(err)));
    } finally {
      setRollbackActionBusy(false);
    }
  };

  const handleDoApproveRollback = async () => {
    if (!historySelectedBatch) return;
    setRollbackActionBusy(true);
    setRollbackActionError(null);
    try {
      await approvePlantillaImportRollback(historySelectedBatch.id);
      setIsApproveRollbackConfirmOpen(false);
      handleRollbackSuccess("Rollback executed. Requester notified.");
    } catch (err: unknown) {
      setRollbackActionError(humanizeRollbackError(err instanceof Error ? err.message : String(err)));
    } finally {
      setRollbackActionBusy(false);
    }
  };

  const handleDoEmergencyRollback = async () => {
    if (!historySelectedBatch || emergencyReason.trim().length < 50) return;
    setRollbackActionBusy(true);
    setRollbackActionError(null);
    try {
      await emergencyRollbackPlantillaImport({
        batchId: historySelectedBatch.id,
        reason: emergencyReason.trim(),
      });
      setIsEmergencyRollbackOpen(false);
      setEmergencyReason("");
      handleRollbackSuccess("Emergency rollback override executed.");
    } catch (err: unknown) {
      setRollbackActionError(humanizeRollbackError(err instanceof Error ? err.message : String(err)));
    } finally {
      setRollbackActionBusy(false);
    }
  };

  if (!isOpen) return null;

  return (
    <>
      <BatchImportPageShell
        onBack={onClose}
        title={
          <span className="flex items-center gap-2">
            <span>Import Plantilla</span>
            <span className="rounded-md bg-[var(--surface-sunken)] text-[var(--foreground)] text-xs font-semibold px-2 py-0.5 border border-[var(--border-subtle)]">
              Bulk baseline
            </span>
          </span>
        }
        subtitle="Ingest master store plantilla baselines, slot capacities, and employee assignments via CSV/XLSX."
        icon={FileSpreadsheet}
        footer={
          <div className="flex items-center justify-between w-full">
            <p className="text-xs text-[var(--text-muted)]">
              Full Mobile Store Import Parity with ADR-001 slot validation and rollback governance.
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition cursor-pointer"
            >
              Close
            </button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Floating Toast Notification */}
          {toastMessage && (
            <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] text-sm font-semibold text-[var(--foreground)] flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--foreground)]" />
              <span>{toastMessage}</span>
            </div>
          )}

          {/* Tab Switcher */}
          <div className="flex items-center border-b border-[var(--border-subtle)] pb-2 gap-2">
            <button
              type="button"
              onClick={() => setActiveTab("upload")}
              className={`flex items-center gap-2 py-2 px-3 text-sm font-semibold border-b-2 transition ${
                activeTab === "upload"
                  ? "border-[var(--primary)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--foreground)]"
              }`}
            >
              <UploadCloud className="h-4 w-4" />
              Upload & Preview
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("review")}
              className={`flex items-center gap-2 py-2 px-3 text-sm font-semibold border-b-2 transition ${
                activeTab === "review"
                  ? "border-[var(--primary)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--foreground)]"
              }`}
            >
              <Layers className="h-4 w-4" />
              Review Queue
              {pendingBatches.length > 0 && (
                <span className="rounded-full bg-[var(--surface-sunken)] text-[var(--foreground)] font-bold px-1.5 py-0.5 text-xs">
                  {pendingBatches.length}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("history")}
              className={`flex items-center gap-2 py-2 px-3 text-sm font-semibold border-b-2 transition ${
                activeTab === "history"
                  ? "border-[var(--primary)] text-[var(--foreground)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--foreground)]"
              }`}
            >
              <History className="h-4 w-4" />
              Import History
            </button>
          </div>

          {/* Tab 1: Upload */}
          {activeTab === "upload" && (
            <div className="space-y-6">
              {submitSuccess && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-3.5 flex items-start gap-3">
                  <CheckCircle2 className="h-5 w-5 text-[var(--foreground)] shrink-0 mt-0.5" />
                  <p className="text-sm font-medium text-[var(--foreground)]">{submitSuccess}</p>
                </div>
              )}

              {parseError && (
                <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3.5 flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-[var(--danger)] shrink-0 mt-0.5" />
                  <p className="text-sm font-medium text-[var(--danger)]">{parseError}</p>
                </div>
              )}

              {/* Scope selectors & Template Download */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-bold text-[var(--text-muted)] mb-1.5">
                    1. Target Group
                  </label>
                  <select
                    value={selectedGroupId}
                    onChange={(e) => handleGroupSelect(e.target.value)}
                    className="w-full h-10 rounded-lg border border-border-default bg-surface-card px-3 text-sm font-medium text-text-primary focus:outline-hidden focus:border-brand-500 transition-colors"
                  >
                    <option value="" className="bg-surface-card text-text-primary">Select Operational Group...</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id} className="bg-surface-card text-text-primary">
                        {g.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-[var(--text-muted)] mb-1.5">
                    2. Target Account
                  </label>
                  <select
                    value={selectedAccountId}
                    onChange={(e) => setSelectedAccountId(e.target.value)}
                    disabled={!selectedGroupId || isLoadingAccounts}
                    className="w-full h-10 rounded-lg border border-border-default bg-surface-card px-3 text-sm font-medium text-text-primary focus:outline-hidden focus:border-brand-500 transition-colors disabled:opacity-50"
                  >
                    <option value="" className="bg-surface-card text-text-primary">
                      {!selectedGroupId
                        ? "Select a group first..."
                        : isLoadingAccounts
                        ? "Loading accounts..."
                        : "Select Account Scope..."}
                    </option>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id} className="bg-surface-card text-text-primary">
                        {a.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-col justify-end">
                  <button
                    type="button"
                    onClick={downloadPlantillaImportTemplate}
                    className="h-10 inline-flex items-center justify-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] hover:bg-[var(--surface-muted)] text-[var(--foreground)] text-sm font-semibold transition"
                  >
                    <Download className="h-4 w-4" />
                    Download Official Template
                  </button>
                </div>
              </div>

              {/* Upload Dropzone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-[var(--border-subtle)] hover:border-[var(--primary)] bg-[var(--surface-muted)] hover:bg-[var(--surface-sunken)] rounded-2xl p-8 flex flex-col items-center justify-center cursor-pointer transition text-center"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="h-12 w-12 rounded-xl bg-[var(--surface-sunken)] flex items-center justify-center text-[var(--foreground)] mb-3">
                  <UploadCloud className="h-6 w-6" />
                </div>
                <p className="text-sm font-semibold text-[var(--foreground)]">
                  {file ? file.name : "Click or drag & drop Plantilla XLSX or CSV file here"}
                </p>
                <p className="text-xs text-[var(--text-muted)] mt-1">
                  Supports Store Master & Baseline Plantilla with slot capacities and initial employee bindings.
                </p>
                {isParsing && (
                  <div className="flex items-center gap-2 mt-3 text-sm text-[var(--text-muted)]">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Parsing and validating columns...
                  </div>
                )}
              </div>

              {/* Parsed Preview Table */}
              {parsedRows.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[var(--foreground)]">
                        File Preview & Pre-Upload Validation ({parsedRows.length} total rows)
                      </h3>
                      <p className="text-xs text-[var(--text-muted)]">
                        Validated server-side via single source of truth rules. All rows must be valid to submit.
                      </p>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      {isValidating ? (
                        <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] font-medium">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Validating with DB...
                        </span>
                      ) : validationResult ? (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setUploadPreviewFilter("all")}
                            className={`px-2 py-0.5 rounded text-xs font-semibold transition ${
                              uploadPreviewFilter === "all"
                                ? "bg-[var(--foreground)] text-[var(--background)]"
                                : "bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--foreground)]"
                            }`}
                          >
                            All ({validationResult.totalRows})
                          </button>
                          <button
                            type="button"
                            onClick={() => setUploadPreviewFilter("valid")}
                            className={`px-2 py-0.5 rounded text-xs font-semibold transition ${
                              uploadPreviewFilter === "valid"
                                ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                : "bg-[var(--surface-muted)] text-[var(--text-muted)] hover:text-[var(--foreground)]"
                            }`}
                          >
                            Valid ({validationResult.validRows})
                          </button>
                          {validationResult.flaggedRows > 0 && (
                            <button
                              type="button"
                              onClick={() => setUploadPreviewFilter("flagged")}
                              className={`px-2 py-0.5 rounded text-xs font-semibold transition ${
                                uploadPreviewFilter === "flagged"
                                  ? "bg-[var(--warning-bg)] text-[var(--warning-text)] border border-[var(--warning-border)] font-bold"
                                  : "bg-[var(--warning-bg)]/50 text-[var(--warning-text)] hover:opacity-90"
                              }`}
                            >
                              Flagged ({validationResult.flaggedRows})
                            </button>
                          )}
                          {validationResult.blockedRows > 0 && (
                            <button
                              type="button"
                              onClick={() => setUploadPreviewFilter("blocked")}
                              className={`px-2 py-0.5 rounded text-xs font-semibold transition ${
                                uploadPreviewFilter === "blocked"
                                  ? "bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] font-bold"
                                  : "bg-[var(--danger-bg)]/50 text-[var(--danger-text)] hover:opacity-90"
                              }`}
                            >
                              Blocked ({validationResult.blockedRows})
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-xs text-[var(--text-muted)]">Select Group and Account to validate</span>
                      )}
                    </div>
                  </div>

                  {validationResult && validationResult.blockedRows > 0 && (
                    <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3.5 flex items-start gap-3">
                      <AlertCircle className="h-5 w-5 text-[var(--danger-text)] shrink-0 mt-0.5" />
                      <div>
                        <p className="text-sm font-bold text-[var(--danger-text)]">
                          Pre-Upload Validation Failed ({validationResult.blockedRows} blocked rows)
                        </p>
                        <p className="text-xs text-[var(--danger-text)] mt-0.5">
                          The entire file is blocked from reaching the review queue. Please fix the row errors highlighted below in your spreadsheet and re-upload.
                        </p>
                      </div>
                    </div>
                  )}

                  {validationResult && validationResult.blockedRows === 0 && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="h-4 w-4 text-[var(--foreground)] shrink-0" />
                        <span className="text-xs font-semibold text-[var(--foreground)]">
                          Validation Passed: {validationResult.validRows} valid{validationResult.flaggedRows > 0 ? ` · ${validationResult.flaggedRows} flagged for review` : ""} ({validationResult.rows.filter((r) => r.isRoving).length} roving). Ready for HA/SA review.
                        </span>
                      </div>
                      <span className="text-xs font-mono text-[var(--text-muted)]">0 blocked</span>
                    </div>
                  )}

                  <div className="rounded-xl border border-[var(--border-subtle)] overflow-x-auto max-h-[380px]">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)] sticky top-0 text-xs text-[var(--text-muted)] font-bold z-10">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Status</th>
                          <th className="py-2.5 px-3">VCode</th>
                          <th className="py-2.5 px-3">Store Name</th>
                          <th className="py-2.5 px-3 whitespace-nowrap">Emp No</th>
                          <th className="py-2.5 px-3">Employee Name</th>
                          <th className="py-2.5 px-3">Details / Validation</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {(() => {
                          const rowsToDisplay = validationResult
                            ? uploadPreviewFilter === "all"
                              ? validationResult.rows
                              : validationResult.rows.filter((r) => r.validationStatus === uploadPreviewFilter)
                            : parsedRows.map((r, idx) => ({
                                rowNumber: idx + 1,
                                vcode: r.VCODE || "",
                                storeName: r.STORE_NAME || "",
                                position: r.POSITION || "",
                                employeeNo: r.EMPLOYEE_NO || "",
                                employeeName: [
                                  [r.LAST_NAME, r.FIRST_NAME].filter(Boolean).join(", "),
                                  r.MIDDLE_NAME,
                                  r.SUFFIX,
                                ].filter(Boolean).join(" "),
                                employmentType: "stationary",
                                validationStatus: "pending",
                                validationMessages: [] as string[],
                                validationErrors: [] as PlantillaRowValidationError[],
                                validationFlags: [] as Array<{ flag?: string; msg?: string; conflictType?: string }>,
                                isRoving: false,
                                rovingStoreCount: 0,
                                requiredHc: "1.00",
                              }));

                          if (rowsToDisplay.length === 0) {
                            return (
                              <tr>
                                <td colSpan={7} className="py-6 text-center text-xs text-[var(--text-muted)]">
                                  No rows matching &quot;{uploadPreviewFilter}&quot; filter.
                                </td>
                              </tr>
                            );
                          }

                          return rowsToDisplay.slice(0, 50).map((row, idx) => {
                            const isBlocked = row.validationStatus === "blocked";
                            const isFlagged = row.validationStatus === "flagged";
                            const isRoving = row.isRoving || (row.rovingStoreCount && row.rovingStoreCount > 1);
                            const namesakeFlags = (row.validationFlags || []).filter(
                              (f) =>
                                f.conflictType === "same_name_distinct_dob" ||
                                f.flag === "same_name_distinct_dob" ||
                                f.conflictType === "same_name_db_dob_missing" ||
                                f.flag === "same_name_db_dob_missing"
                            );

                            return (
                              <tr
                                key={idx}
                                className={`hover:bg-[var(--surface-muted)]/50 ${
                                  isBlocked ? "bg-[var(--danger-bg)]/20" : isFlagged ? "bg-[var(--warning-bg)]/15" : ""
                                }`}
                              >
                                <td className="py-2 px-3 text-[var(--text-muted)]">{row.rowNumber}</td>
                                <td className="py-2 px-3">
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-xs font-bold leading-none uppercase ${
                                      isBlocked
                                        ? "bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)]"
                                        : isFlagged
                                        ? "bg-[var(--warning-bg)] text-[var(--warning-text)] border border-[var(--warning-border)]"
                                        : row.validationStatus === "skipped"
                                        ? "bg-[var(--surface-muted)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
                                        : "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                    }`}
                                  >
                                    {row.validationStatus}
                                  </span>
                                </td>
                                <td className="py-2 px-3 font-semibold font-mono text-[var(--foreground)] whitespace-nowrap">
                                  {row.vcode || "—"}
                                </td>
                                <td className="py-2 px-3 text-[var(--foreground)]">{row.storeName || "—"}</td>
                                <td className="py-2 px-3 font-mono font-bold text-[var(--foreground)] whitespace-nowrap">
                                  {row.employeeNo || (
                                    <span className="italic text-[var(--text-muted)] font-sans font-normal">
                                      (Vacant Slot)
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-3 font-medium text-[var(--foreground)]">
                                  {row.employeeName || (
                                    <span className="italic text-[var(--text-muted)] font-normal">—</span>
                                  )}
                                </td>
                                <td className="py-2 px-3">
                                  {isBlocked ? (
                                    <div className="space-y-1 text-xs text-[var(--danger-text)]">
                                      {row.validationErrors && row.validationErrors.length > 0 ? (
                                        row.validationErrors.map((err: PlantillaRowValidationError, errIdx: number) => (
                                          <div key={errIdx} className="font-medium leading-relaxed">
                                            {formatFriendlyValidationMessage(err)}
                                          </div>
                                        ))
                                      ) : (
                                        (row.validationMessages || []).map((msg: string, mIdx: number) => (
                                          <div key={mIdx} className="font-medium leading-relaxed">
                                            {formatFriendlyValidationMessage({ msg })}
                                          </div>
                                        ))
                                      )}
                                    </div>
                                  ) : (
                                    <div className="space-y-1">
                                      {isRoving ? (
                                        <span className="inline-block rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]">
                                          Roving · {row.rovingStoreCount || 2} stores · {row.requiredHc ? Number(row.requiredHc).toFixed(2) : "0.50"} HC
                                        </span>
                                      ) : (
                                        <span className="text-xs text-[var(--text-muted)]">Stationary · 1.00 HC</span>
                                      )}
                                      {namesakeFlags.map((flg, fIdx) => (
                                        <div
                                          key={fIdx}
                                          className="text-xs font-medium text-[var(--warning-text)] leading-relaxed"
                                        >
                                          {formatFriendlyValidationMessage(flg)}
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          });
                        })()}
                      </tbody>
                    </table>
                  </div>
                  {parsedRows.length > 50 && (
                    <p className="text-xs text-[var(--text-muted)] text-right">
                      Showing first 50 rows of {parsedRows.length}.
                    </p>
                  )}

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={handleSubmit}
                      disabled={
                        isSubmitting ||
                        isValidating ||
                        !selectedGroupId ||
                        !selectedAccountId ||
                        !validationResult ||
                        validationResult.blockedRows > 0
                      }
                      className={`inline-flex items-center gap-2 rounded-xl font-semibold text-sm px-5 py-2.5 transition shadow-xs cursor-pointer ${
                        validationResult && validationResult.blockedRows > 0
                          ? "bg-surface-muted text-text-muted cursor-not-allowed opacity-50"
                          : "bg-brand-button text-brand-button-text hover:bg-brand-button-hover disabled:opacity-50"
                      }`}
                      title={
                        validationResult && validationResult.blockedRows > 0
                          ? `Cannot submit: ${validationResult.blockedRows} row(s) are blocked.`
                          : !validationResult
                          ? "Validating rows..."
                          : "Submit Batch for HA/SA Review"
                      }
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Submitting Baseline Import...
                        </>
                      ) : isValidating ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Validating File...
                        </>
                      ) : validationResult && validationResult.blockedRows > 0 ? (
                        <>
                          <AlertCircle className="h-4 w-4 text-[var(--danger-text)]" />
                          Submit Blocked ({validationResult.blockedRows} errors)
                        </>
                      ) : (
                        <>
                          <Send className="h-4 w-4" />
                          Submit Batch for HA/SA Review
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 2: Review Queue */}
          {activeTab === "review" && (
            <div className="space-y-4">
              {reviewNotice && (
                <div
                  className={`rounded-xl border p-3.5 flex items-start gap-3 ${
                    reviewNotice.type === "error"
                      ? "border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger)]"
                      : "border-[var(--border-subtle)] bg-[var(--surface-muted)] text-[var(--foreground)]"
                  }`}
                >
                  {reviewNotice.type === "error" ? (
                    <AlertCircle className="h-5 w-5 text-[var(--danger)] shrink-0 mt-0.5" />
                  ) : (
                    <CheckCircle2 className="h-5 w-5 text-[var(--foreground)] shrink-0 mt-0.5" />
                  )}
                  <p className="text-sm font-medium">{reviewNotice.message}</p>
                </div>
              )}

              {actionError && (
                <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3.5 flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-[var(--danger)] shrink-0 mt-0.5" />
                  <p className="text-sm font-medium text-[var(--danger)]">{actionError}</p>
                </div>
              )}

              <div className="flex items-center justify-between">
                <p className="text-sm text-[var(--text-muted)]">
                  Pending plantilla baseline batches awaiting administrative approval or validation error review.
                </p>
                <button
                  type="button"
                  onClick={() => refetchBatches()}
                  className="inline-flex items-center gap-1.5 text-sm text-[var(--text-muted)] hover:text-[var(--foreground)] transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Refresh
                </button>
              </div>

              {isLoadingBatches ? (
                <div className="flex justify-center p-8 text-sm text-[var(--text-muted)]">
                  <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading batches...
                </div>
              ) : pendingBatches.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-sm text-[var(--text-muted)]">
                  No batches currently awaiting approval or validation review.
                </div>
              ) : (
                <div className="space-y-4">
                  {pendingBatches.map((batch) => {
                    const isSelected = selectedBatchId === batch.id;
                    const isValidationFailed =
                      batch.status === "validation_failed" || batch.blockedRows > 0;

                    return (
                      <div
                        key={batch.id}
                        className={`rounded-xl border bg-[var(--card)] p-4 transition ${
                          isSelected ? "border-[var(--border-bold)]" : "border-[var(--border-subtle)]"
                        }`}
                      >
                        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-semibold text-sm text-[var(--foreground)]">{batch.fileName}</span>
                              <span
                                className={`rounded-md text-xs font-bold px-1.5 py-0.5 whitespace-nowrap leading-none ${
                                  isValidationFailed
                                    ? "bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)]"
                                    : "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                }`}
                              >
                                {batch.status.replace("_", " ")}
                              </span>
                              <span className="rounded-md bg-[var(--surface-sunken)] text-[var(--foreground)] text-xs font-semibold px-2 py-0.5 border border-[var(--border-subtle)] whitespace-nowrap leading-none">
                                {batch.validRows} valid · {batch.flaggedRows} warnings · {batch.blockedRows} blocked
                              </span>
                            </div>

                            <div className="text-xs text-[var(--text-muted)] flex flex-wrap gap-x-3 gap-y-1">
                              <span>Batch #{batch.id.slice(0, 8)}</span>
                              <span>Scope: {batch.groupName || "Group"} / {batch.accountName || "Account"}</span>
                              <span>Uploaded by: {batch.uploadedBy || "System"}</span>
                              <span>Rows: {batch.totalRows}</span>
                            </div>

                            {(() => {
                              const errorEntries = getActualErrorEntries(batch.errorSummary);
                              if (errorEntries.length === 0) return null;
                              return (
                                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                  <span className="text-xs text-[var(--danger-text)] font-bold">Errors:</span>
                                  {errorEntries.map(([f, cnt]) => (
                                    <span
                                      key={f}
                                      className="rounded-md bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] text-xs font-mono font-semibold px-2 py-0.5"
                                    >
                                      {f}: {cnt}
                                    </span>
                                  ))}
                                </div>
                              );
                            })()}
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setSelectedBatchId(isSelected ? null : batch.id)}
                              className={`h-9 px-3 rounded-lg border text-sm font-semibold transition cursor-pointer ${
                                isSelected
                                  ? "bg-[var(--surface-muted)] text-[var(--foreground)] border-[var(--border-bold)]"
                                  : "border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
                              }`}
                            >
                              {isSelected ? "Hide Rows" : "Inspect Rows"}
                            </button>

                            {canApprove && (() => {
                              const isApprovable =
                                (batch.status === "pending_approval" || batch.status === "commit_failed") &&
                                batch.blockedRows === 0;
                              const disabledReason =
                                batch.blockedRows > 0
                                  ? `Cannot approve batch: ${batch.blockedRows} row(s) failed validation.`
                                  : batch.status !== "pending_approval" && batch.status !== "commit_failed"
                                  ? `Cannot approve batch: current status is ${batch.status.replace("_", " ")}.`
                                  : undefined;

                              return (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleApproveBatch(batch.id)}
                                    disabled={isActionPending || !isApprovable}
                                    title={disabledReason || "Approve & Apply batch"}
                                    className={`h-9 px-3 rounded-lg text-sm font-semibold transition ${
                                      !isApprovable
                                        ? "bg-surface-muted text-text-muted cursor-not-allowed opacity-50"
                                        : "bg-brand-button text-brand-button-text hover:bg-brand-button-hover disabled:opacity-50 cursor-pointer"
                                    }`}
                                  >
                                    Approve & Apply
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openRejectModal(batch)}
                                    disabled={isActionPending}
                                    className="h-9 px-3 rounded-lg bg-[var(--danger-bg)] hover:opacity-90 text-[var(--danger-text)] border border-[var(--danger-border)] text-sm font-semibold transition disabled:opacity-50 cursor-pointer"
                                  >
                                    {isValidationFailed ? "Dismiss / Reject" : "Reject"}
                                  </button>
                                </>
                              );
                            })()}
                          </div>
                        </div>

                        {/* Batch Row Inspection Drawer */}
                        {isSelected && (
                          <div className="mt-4 pt-4 border-t border-[var(--border-subtle)] bg-[var(--surface-muted)]/50 rounded-xl p-3.5 space-y-3">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <h4 className="text-sm font-bold text-[var(--foreground)]">
                                Inspect Batch Rows (#{batch.id.slice(0, 8)})
                              </h4>

                              {/* Quick Filter Pills */}
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="text-xs font-semibold text-[var(--text-muted)] mr-1">Filter:</span>
                                <button
                                  type="button"
                                  onClick={() => setRowFilter("all")}
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold transition ${
                                    rowFilter === "all"
                                      ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                                      : "bg-surface-card border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--foreground)]"
                                  }`}
                                >
                                  All ({previewRows.length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRowFilter("blocked")}
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold transition ${
                                    rowFilter === "blocked"
                                      ? "bg-danger-button text-white shadow-2xs"
                                      : "bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger)]"
                                  }`}
                                >
                                  Blocked ({previewRows.filter((r) => r.validationStatus === "blocked").length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRowFilter("flagged")}
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold transition ${
                                    rowFilter === "flagged"
                                      ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                                      : "bg-[var(--surface-sunken)] border border-[var(--border-subtle)] text-[var(--foreground)]"
                                  }`}
                                >
                                  Flagged ({previewRows.filter((r) => r.validationStatus === "flagged").length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRowFilter("valid")}
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold transition ${
                                    rowFilter === "valid"
                                      ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                                      : "bg-[var(--surface-sunken)] border border-[var(--border-subtle)] text-[var(--foreground)]"
                                  }`}
                                >
                                  Valid ({previewRows.filter((r) => r.validationStatus === "valid").length})
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRowFilter("skipped")}
                                  className={`px-2 py-0.5 rounded-md text-xs font-semibold transition ${
                                    rowFilter === "skipped"
                                      ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                                      : "bg-[var(--card)] border border-[var(--border-subtle)] text-[var(--text-muted)]"
                                  }`}
                                >
                                  Skipped ({previewRows.filter((r) => r.validationStatus === "skipped").length})
                                </button>
                              </div>
                            </div>

                            {isLoadingPreviewRows ? (
                              <div className="flex justify-center p-6 text-sm text-[var(--text-muted)]">
                                <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading rows...
                              </div>
                            ) : filteredPreviewRows.length === 0 ? (
                              <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-6 text-center text-sm text-[var(--text-muted)]">
                                No rows match the selected filter ({rowFilter}).
                              </div>
                            ) : (
                              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] overflow-x-auto">
                                <table className="w-full text-left text-sm">
                                  <thead className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)] sticky top-0">
                                    <tr>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-10">#</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-24">Status</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-28">VCode</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)]">Store & Mother</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)]">Employee</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)]">Position / HC</th>
                                      <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)]">Validation Issues & Guidance</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[var(--border-subtle)]">
                                    {filteredPreviewRows.map((r) => {
                                      const isRowBlocked = r.validationStatus === "blocked";
                                      const isRowFlagged = r.validationStatus === "flagged";
                                      const isRowValid = r.validationStatus === "valid";
                                      const isRowSkipped = r.validationStatus === "skipped";

                                      return (
                                        <tr
                                          key={r.rowNumber}
                                          className={`${
                                            isRowBlocked
                                              ? "bg-[var(--danger-bg)]/40 hover:bg-[var(--danger-bg)]/60"
                                              : isRowFlagged
                                              ? "bg-[var(--surface-sunken)]/40 hover:bg-[var(--surface-sunken)]/60"
                                              : isRowSkipped
                                              ? "bg-[var(--surface-muted)]/40 hover:bg-[var(--surface-muted)]/60 text-[var(--text-muted)]"
                                              : "hover:bg-[var(--surface-muted)]/50"
                                          }`}
                                        >
                                          <td className="px-2.5 py-1.5 align-middle font-mono text-sm text-[var(--text-muted)]">{r.rowNumber}</td>
                                          <td className="px-2.5 py-1.5 align-middle whitespace-nowrap">
                                            <span
                                              className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium  whitespace-nowrap leading-none ${
                                                isRowBlocked
                                                  ? "bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)]"
                                                  : isRowFlagged
                                                  ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                                  : isRowValid
                                                  ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                                  : isRowSkipped
                                                  ? "bg-[var(--surface-muted)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
                                                  : "bg-[var(--surface-muted)] text-[var(--foreground)]"
                                              }`}
                                            >
                                              {r.validationStatus}
                                            </span>
                                          </td>
                                          <td className="px-2.5 py-1.5 align-middle font-medium font-mono text-[var(--foreground)] text-sm whitespace-nowrap leading-tight">
                                            {r.vcode || "—"}
                                          </td>
                                          <td className="px-2.5 py-1.5 align-middle">
                                            <div className="font-medium text-[var(--foreground)] text-sm leading-tight">{r.storeName || "—"}</div>
                                            {r.motherAccount && (
                                              <div className="text-xs text-[var(--text-muted)] font-mono leading-tight mt-0.5">
                                                Mother: {r.motherAccount}
                                              </div>
                                            )}
                                          </td>
                                          <td className="px-2.5 py-1.5 align-middle">
                                            {r.employeeNo || r.employeeName ? (
                                              <div className="space-y-0.5">
                                                <div className="font-medium text-[var(--foreground)] text-sm leading-tight">{r.employeeName || "—"}</div>
                                                {r.employeeNo && (
                                                  <div className="flex items-center gap-1.5 flex-wrap leading-tight">
                                                    <span className="text-xs font-mono text-[var(--text-muted)] leading-tight">ID: {r.employeeNo}</span>
                                                  </div>
                                                )}
                                              </div>
                                            ) : (
                                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-medium bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)] whitespace-nowrap leading-none">
                                                (Vacant Baseline Slot)
                                              </span>
                                            )}
                                          </td>
                                          <td className="px-2.5 py-1.5 align-middle text-[var(--text-muted)]">
                                            <div className="font-medium text-[var(--foreground)] text-sm leading-tight">{r.position || "—"}</div>
                                            <div className="text-xs text-[var(--text-muted)] flex items-center gap-1.5 flex-wrap mt-0.5 leading-tight">
                                              {r.isRoving || (r.rovingStoreCount && r.rovingStoreCount > 1) ? (
                                                <span className="rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]">
                                                  Roving · {r.rovingStoreCount || 2} stores · {r.requiredHc ? Number(r.requiredHc).toFixed(2) : "0.50"} HC
                                                </span>
                                              ) : (
                                                <>
                                                  {r.employmentType && (
                                                    <span className="rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]">
                                                      {r.employmentType}
                                                    </span>
                                                  )}
                                                  {r.requiredHc !== undefined && <span>{r.requiredHc} HC</span>}
                                                </>
                                              )}
                                            </div>
                                            {(r.scheduleDays || r.scheduleTime || r.dayoff) && (
                                              <div
                                                className="text-xs text-[var(--text-muted)] truncate mt-0.5 leading-tight"
                                                title={[r.scheduleDays, r.scheduleTime, r.dayoff ? `Off: ${r.dayoff}` : null].filter(Boolean).join(" • ")}
                                              >
                                                {[r.scheduleDays, r.scheduleTime, r.dayoff ? `Off: ${r.dayoff}` : null].filter(Boolean).join(" • ")}
                                              </div>
                                            )}
                                          </td>
                                          <td className="px-2.5 py-1.5 align-middle">
                                            {isRowBlocked && (
                                              <div className="space-y-0.5 text-xs leading-snug">
                                                {r.validationErrors && r.validationErrors.length > 0 ? (
                                                  r.validationErrors.map((err, errIdx) => (
                                                    <div
                                                      key={errIdx}
                                                      className="flex items-start gap-1 text-[var(--danger-text)] leading-snug"
                                                    >
                                                      {err.conflictType && (
                                                        <span className="rounded bg-[var(--danger-bg)] text-[var(--danger-text)] px-1.5 py-0.5 text-xs font-mono font-medium shrink-0 leading-none border border-[var(--danger-border)]">
                                                          {err.conflictType}
                                                        </span>
                                                      )}
                                                      {!err.conflictType && err.field && (
                                                        <span className="rounded bg-[var(--danger-bg)] text-[var(--danger-text)] px-1.5 py-0.5 text-xs font-mono font-medium shrink-0 leading-none border border-[var(--danger-border)]">
                                                          {err.field}
                                                        </span>
                                                      )}
                                                      <span className="font-normal break-words">{err.msg}</span>
                                                    </div>
                                                  ))
                                                ) : (
                                                  r.validationMessages.map((msg, mIdx) => (
                                                    <div key={mIdx} className="text-[var(--danger)] font-normal break-words">
                                                      • {msg}
                                                    </div>
                                                  ))
                                                )}
                                              </div>
                                            )}
                                            {isRowFlagged && (
                                              <div className="space-y-0.5 text-xs leading-snug">
                                                {r.validationFlags && r.validationFlags.length > 0 ? (
                                                  r.validationFlags.map((flag, fIdx) => (
                                                    <div
                                                      key={fIdx}
                                                      className="flex items-start gap-1 text-[var(--foreground)] leading-snug"
                                                    >
                                                      {flag.flag && (
                                                        <span className="rounded bg-[var(--surface-sunken)] text-[var(--foreground)] px-1.5 py-0.5 text-xs font-mono font-medium shrink-0 leading-none border border-[var(--border-subtle)]">
                                                          {flag.flag}
                                                        </span>
                                                      )}
                                                      <span className="font-normal break-words">{flag.msg}</span>
                                                    </div>
                                                  ))
                                                ) : (
                                                  r.validationMessages.map((msg, mIdx) => (
                                                    <div key={mIdx} className="text-[var(--foreground)] font-normal break-words">
                                                      • {msg}
                                                    </div>
                                                  ))
                                                )}
                                              </div>
                                            )}
                                            {isRowValid && (
                                              <span className="inline-flex items-center gap-1 text-[var(--foreground)] text-xs font-medium leading-tight">
                                                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" /> Ready for import
                                              </span>
                                            )}
                                            {isRowSkipped && (
                                              <span className="inline-flex items-center gap-1 text-[var(--text-muted)] text-xs font-medium leading-tight">
                                                Existing VCODE skipped (vacant row)
                                              </span>
                                            )}
                                            {!isRowBlocked && !isRowFlagged && !isRowValid && !isRowSkipped && (
                                              <span className="text-[var(--text-subtle)] text-xs leading-tight">Pending</span>
                                            )}
                                          </td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                            )}

                            {canApprove && (
                              <div className="pt-2 flex justify-end">
                                <button
                                  type="button"
                                  onClick={() => openRejectModal(batch)}
                                  disabled={isActionPending}
                                  className="h-9 px-3 rounded-lg bg-[var(--danger-bg)] hover:opacity-90 text-[var(--danger)] border border-[var(--danger-border)] text-sm font-semibold transition disabled:opacity-50 shrink-0"
                                >
                                  {isValidationFailed ? "Dismiss / Reject Batch" : "Reject Batch"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Tab 3: History */}
          {activeTab === "history" && (
            <div className="space-y-4">
              {/* Search and refresh toolbar */}
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="relative w-full sm:w-72">
                  <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--text-muted)]" />
                  <input
                    className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] pl-8 pr-3 py-1.5 text-xs text-[var(--foreground)] placeholder:text-[var(--text-muted)] focus:border-[var(--brand-primary)] focus:outline-hidden focus:ring-1 focus:ring-[var(--brand-primary)] shadow-2xs"
                    onChange={(e) => setHistorySearch(e.target.value)}
                    placeholder="Search processed batches..."
                    type="text"
                    value={historySearch}
                  />
                </div>

                <button
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] px-3 py-1.5 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition shadow-2xs self-start sm:self-auto cursor-pointer"
                  disabled={isFetchingBatches}
                  onClick={() => void refetchBatches()}
                  type="button"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${isFetchingBatches ? "animate-spin" : ""}`} />
                  <span>Refresh History</span>
                </button>
              </div>

              {filteredHistoryBatches.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-8 text-center text-sm text-[var(--text-muted)]">
                  {historySearch.trim()
                    ? "No history records match your search criteria."
                    : "No historical import logs recorded yet."}
                </div>
              ) : (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] overflow-x-auto">
                  <table className="w-full min-w-[920px] table-fixed text-left text-sm">
                    <thead className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)]">
                      <tr>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-20">Batch #</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-44">File Name</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-28">Status</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-20">Stores / HC</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-44">Rollback State & Window</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-36">Scope</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-32">Uploaded By</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-36">Approved / Rejected By</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-24">Date</th>
                        <th className="text-xs font-semibold px-2.5 py-1.5 text-[var(--text-muted)] w-28 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {paginatedHistoryBatches.map((b) => {
                        const isSelected = historySelectedBatch?.id === b.id;
                        const isApproved = b.status.toLowerCase().includes("approved");
                        const rawActor = b.approvedByName || b.approvedBy || b.rejectedByName || b.rejectedBy || null;
                        const isRejection = !!(b.rejectedByName || b.rejectedBy);
                        const actorDisplay = formatActor(rawActor);

                        return (
                          <tr
                            key={b.id}
                            onClick={() => setHistorySelectedBatch(b)}
                            className={`cursor-pointer transition ${
                              isSelected ? "bg-[var(--surface-muted)]" : "hover:bg-[var(--surface-muted)]/50"
                            }`}
                          >
                            <td className="px-2.5 py-1.5 align-middle font-mono text-sm font-semibold text-[var(--foreground)] whitespace-nowrap leading-tight">
                              #{b.id.slice(0, 8)}
                            </td>
                            <td className="px-2.5 py-1.5 align-middle font-medium text-[var(--foreground)] text-sm leading-tight">
                              <div className="flex items-center gap-1.5 min-w-0" title={b.fileName}>
                                <span className="truncate">{b.fileName}</span>
                                {isSelected && (
                                  <span className="rounded-full bg-[var(--surface-sunken)] text-[var(--foreground)] text-xs font-bold px-1.5 py-0.5 whitespace-nowrap shrink-0 border border-[var(--border-subtle)]">
                                    Selected
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 align-middle whitespace-nowrap leading-tight">
                              <span
                                className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium  whitespace-nowrap leading-none ${
                                  b.status.includes("rolled_back") || b.status.includes("reject")
                                    ? "bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)]"
                                    : isApproved
                                    ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                    : "bg-[var(--surface-muted)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                }`}
                              >
                                {b.status.replace("_", " ")}
                              </span>
                            </td>
                            <td className="px-2.5 py-1.5 align-middle font-mono text-sm font-medium text-[var(--foreground)] whitespace-nowrap leading-tight">
                              {b.committedStores ?? b.totalRows} / {b.committedEmployees ?? b.validRows}
                            </td>
                            <td className="px-2.5 py-1.5 align-middle whitespace-nowrap leading-tight">
                              {b.rollbackStatus === "requested" ? (
                                <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-sunken)] text-[var(--foreground)] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none border border-[var(--border-subtle)]">
                                  <Clock className="h-3 w-3 shrink-0" /> Rollback Requested
                                </span>
                              ) : b.rollbackStatus === "completed" || b.status === "rolled_back" ? (
                                <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger)] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none border border-[var(--danger-border)]">
                                  <RotateCcw className="h-3 w-3 shrink-0" /> Rolled Back
                                </span>
                              ) : b.rollbackStatus === "failed" ? (
                                <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger)] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none border border-[var(--danger-border)]">
                                  <AlertCircle className="h-3 w-3 shrink-0" /> Rollback Failed
                                </span>
                              ) : isApproved ? (
                                b.rollbackAllowed ? (
                                  <span className="inline-flex items-center gap-1 rounded bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none">
                                    <Clock className="h-3 w-3 text-[var(--text-muted)] shrink-0" />
                                    Expires: {formatRollbackRemaining(b.rollbackRemainingSeconds)}
                                  </span>
                                ) : (
                                  <span className="rounded bg-[var(--surface-muted)] text-[var(--text-muted)] px-1.5 py-0.5 text-xs font-medium whitespace-nowrap leading-none">
                                    Window Expired
                                  </span>
                                )
                              ) : (
                                <span className="text-[var(--text-subtle)] text-sm">—</span>
                              )}
                            </td>
                            <td
                              className="px-2.5 py-1.5 align-middle text-[var(--text-muted)] text-sm leading-tight"
                              title={`${b.groupName ?? "—"} / ${b.accountName ?? "—"}`}
                            >
                              <span className="truncate block max-w-full">
                                {b.groupName ?? "—"} / {b.accountName ?? "—"}
                              </span>
                            </td>
                            <td
                              className="px-2.5 py-1.5 align-middle text-[var(--text-muted)] text-sm leading-tight"
                              title={formatActor(b.uploadedBy)}
                            >
                              <span className="truncate block max-w-full">
                                {formatActor(b.uploadedBy)}
                              </span>
                            </td>
                            <td
                              className="px-2.5 py-1.5 align-middle text-[var(--text-muted)] text-sm leading-tight"
                              title={rawActor ? (isRejection ? `[Rej] ${actorDisplay}` : actorDisplay) : "—"}
                            >
                              <span className="truncate block max-w-full">
                                {isRejection && rawActor ? `[Rej] ${actorDisplay}` : actorDisplay}
                              </span>
                            </td>
                            <td
                              className="px-2.5 py-1.5 align-middle text-[var(--text-subtle)] text-sm leading-tight whitespace-nowrap"
                              title={b.uploadedAt ? new Date(b.uploadedAt).toLocaleString() : "—"}
                            >
                              {b.uploadedAt ? new Date(b.uploadedAt).toLocaleDateString() : "—"}
                            </td>
                            <td className="px-2.5 py-1.5 align-middle whitespace-nowrap text-right">
                              <button
                                className="rounded-md border border-[var(--border-subtle)] bg-[var(--card)] px-2.5 py-1 text-xs font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition cursor-pointer"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setHistorySelectedBatch(b);
                                }}
                                type="button"
                              >
                                View Rows
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <Pagination
                    page={historyPagination.page}
                    limit={historyPagination.limit}
                    totalCount={filteredHistoryBatches.length}
                    onPageChange={historyPagination.handlePageChange}
                    onLimitChange={historyPagination.handleLimitChange}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </BatchImportPageShell>

      {/* BATCH DETAILS MODAL (Opens when clicking any row in Import History table) */}
      {historySelectedBatch && (
        <Modal
          isOpen={Boolean(historySelectedBatch)}
          onClose={() => setHistorySelectedBatch(null)}
          title={
            <div className="flex items-center gap-2 flex-wrap">
              <span>Batch #{historySelectedBatch.id.slice(0, 8)}</span>
              <span
                className={`inline-flex items-center rounded-md px-2 py-0.5 text-xs font-semibold ${
                  historySelectedBatch.status.includes("rolled_back") ||
                  historySelectedBatch.status.includes("reject") ||
                  historySelectedBatch.status.includes("failed")
                    ? "bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)]"
                    : historySelectedBatch.status.toLowerCase().includes("approved")
                    ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                    : "bg-[var(--surface-muted)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                }`}
              >
                {historySelectedBatch.status.replace("_", " ").toUpperCase()}
              </span>
            </div>
          }
          subtitle={`File: ${historySelectedBatch.fileName}`}
          icon={FileSpreadsheet}
          maxWidthClass="max-w-4xl"
        >
          <div className="space-y-4">
            {/* If validation_failed or rejected: Failure Audit & Error Log */}
            {(historySelectedBatch.status === "validation_failed" ||
              historySelectedBatch.status === "rejected") && (
              <div className="space-y-4">
                {/* Summary / Meta */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                  <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                    <span className="text-[var(--text-muted)] block">Batch Status</span>
                    <span className="font-bold text-[var(--danger)] mt-0.5 block">
                      {historySelectedBatch.status.replace("_", " ")}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                    <span className="text-[var(--text-muted)] block">Scope</span>
                    <span className="font-bold text-[var(--foreground)] mt-0.5 block truncate">
                      {historySelectedBatch.groupName || "—"} / {historySelectedBatch.accountName || "—"}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                    <span className="text-[var(--text-muted)] block">Failed / Blocked Rows</span>
                    <span className="font-bold text-[var(--danger)] mt-0.5 block">
                      {historySelectedBatch.blockedRows} / {historySelectedBatch.totalRows} rows
                    </span>
                  </div>
                  <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                    <span className="text-[var(--text-muted)] block">Valid Rows</span>
                    <span className="font-bold text-[var(--foreground)] mt-0.5 block">
                      {historySelectedBatch.validRows} rows
                    </span>
                  </div>
                </div>

                {(historySelectedBatch.rejectionReasonNote ||
                  historySelectedBatch.rejectionReason) && (
                  <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger)] space-y-1">
                    <div className="font-bold text-xs">Rejection Reason / Note:</div>
                    <div>
                      {historySelectedBatch.rejectionReasonNote ||
                        historySelectedBatch.rejectionReason}
                    </div>
                  </div>
                )}

                {(() => {
                  const errorEntries = getActualErrorEntries(historySelectedBatch.errorSummary);
                  if (errorEntries.length === 0) return null;
                  return (
                    <div className="flex flex-wrap items-center gap-1.5 p-2 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-xs text-[var(--danger)] font-bold">
                        Field error breakdown:
                      </span>
                      {errorEntries.map(([f, cnt]) => (
                        <span
                          key={f}
                          className="rounded-md bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)] text-xs font-mono font-semibold px-2 py-0.5"
                        >
                          {f}: {cnt}
                        </span>
                      ))}
                    </div>
                  );
                })()}

                {/* Row Inspection in History */}
                <div className="space-y-3 pt-2">
                  <div className="flex flex-col gap-2">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <h5 className="text-sm font-bold text-[var(--foreground)]">
                        Row Error Breakdown ({historyRows.length} total rows)
                      </h5>

                      {/* Quick Filter Pills */}
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-[var(--text-muted)] mr-1">Filter:</span>
                      <button
                        type="button"
                        onClick={() => setHistoryRowFilter("all")}
                        className={`px-2 py-0.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                          historyRowFilter === "all"
                            ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                            : "bg-surface-card border border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--foreground)]"
                        }`}
                      >
                        All ({historyRows.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryRowFilter("blocked")}
                        className={`px-2 py-0.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                          historyRowFilter === "blocked"
                            ? "bg-danger-button text-white shadow-2xs"
                            : "bg-[var(--danger-bg)] border border-[var(--danger-border)] text-[var(--danger)]"
                        }`}
                      >
                        Blocked ({historyRows.filter((r) => r.validationStatus === "blocked").length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryRowFilter("flagged")}
                        className={`px-2 py-0.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                          historyRowFilter === "flagged"
                            ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                            : "bg-[var(--surface-sunken)] border border-[var(--border-subtle)] text-[var(--foreground)]"
                        }`}
                      >
                        Flagged ({historyRows.filter((r) => r.validationStatus === "flagged").length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setHistoryRowFilter("valid")}
                        className={`px-2 py-0.5 rounded-md text-xs font-semibold transition cursor-pointer ${
                          historyRowFilter === "valid"
                            ? "bg-tab-active-bg text-tab-active-text border border-tab-active-border shadow-2xs"
                            : "bg-[var(--surface-sunken)] border border-[var(--border-subtle)] text-[var(--foreground)]"
                        }`}
                      >
                        Valid ({historyRows.filter((r) => r.validationStatus === "valid").length})
                      </button>
                    </div>
                  </div>
                    <div className="relative w-full sm:w-72">
                      <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={historyRowSearch}
                        onChange={(e) => setHistoryRowSearch(e.target.value)}
                        placeholder="Search store, vcode, employee..."
                        className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-[var(--foreground)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--primary)]"
                      />
                    </div>
                  </div>

                  {isLoadingHistoryRows ? (
                    <div className="flex justify-center p-6 text-sm text-[var(--text-muted)]">
                      <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading rows...
                    </div>
                  ) : filteredHistoryRows.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-[var(--border-subtle)] p-6 text-center text-sm text-[var(--text-muted)]">
                      No rows match the selected filter ({historyRowFilter}).
                    </div>
                  ) : (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] overflow-x-auto max-h-72">
                      <table className="w-full text-left text-sm">
                        <thead className="bg-[var(--surface-muted)] border-b border-[var(--border-subtle)] sticky top-0 text-xs text-[var(--text-muted)] font-bold">
                          <tr>
                            <th className="py-2 px-2.5 w-10">#</th>
                            <th className="py-2 px-2.5 w-24">Status</th>
                            <th className="py-2 px-2.5 w-28">VCode</th>
                            <th className="py-2 px-2.5">Store</th>
                            <th className="py-2 px-2.5">Employee</th>
                            <th className="py-2 px-2.5">Position</th>
                            <th className="py-2 px-2.5">Validation Issues & Guidance</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {filteredHistoryRows.map((r) => {
                            const isRowBlocked = r.validationStatus === "blocked";
                            const isRowFlagged = r.validationStatus === "flagged";
                            const isRowValid = r.validationStatus === "valid";

                            return (
                              <tr
                                key={r.rowNumber}
                                className={`${
                                  isRowBlocked
                                    ? "bg-[var(--danger-bg)]/40 hover:bg-[var(--danger-bg)]/60"
                                    : isRowFlagged
                                    ? "bg-[var(--surface-sunken)]/40 hover:bg-[var(--surface-sunken)]/60"
                                    : "hover:bg-[var(--surface-muted)]/50"
                                }`}
                              >
                                <td className="py-2 px-2.5 font-mono text-sm text-[var(--text-muted)]">{r.rowNumber}</td>
                                <td className="py-2 px-2.5 whitespace-nowrap">
                                  <span
                                    className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-bold whitespace-nowrap leading-none ${
                                      isRowBlocked
                                        ? "bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)]"
                                        : isRowFlagged
                                        ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                        : isRowValid
                                        ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                                        : "bg-[var(--surface-muted)] text-[var(--foreground)]"
                                    }`}
                                  >
                                    {r.validationStatus}
                                  </span>
                                </td>
                                <td className="py-2 px-2.5 font-bold font-mono text-[var(--foreground)] text-sm whitespace-nowrap">
                                  {r.vcode || "—"}
                                </td>
                                <td className="py-2 px-2.5">
                                  <div className="font-semibold text-[var(--foreground)] text-sm leading-tight">{r.storeName || "—"}</div>
                                </td>
                                <td className="py-2 px-2.5">
                                  {r.employeeNo || r.employeeName ? (
                                    <div className="space-y-0.5">
                                      <div className="font-medium text-[var(--foreground)] text-sm leading-tight">{r.employeeName || "—"}</div>
                                      {r.employeeNo && (
                                        <div className="text-xs font-mono text-[var(--text-muted)] leading-tight">
                                          ID: {r.employeeNo}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-xs font-semibold bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)] whitespace-nowrap leading-none">
                                      (Vacant Slot)
                                    </span>
                                  )}
                                </td>
                                <td className="py-2 px-2.5 text-[var(--text-muted)]">
                                  <div className="font-medium text-[var(--foreground)] text-sm leading-tight">{r.position || "—"}</div>
                                  {r.employmentType && (
                                    <div className="mt-0.5 leading-tight">
                                      <span className="rounded px-1.5 py-0.5 text-xs font-bold whitespace-nowrap leading-none bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]">
                                        {r.employmentType}
                                      </span>
                                    </div>
                                  )}
                                </td>
                                <td className="py-2 px-2.5">
                                  {isRowBlocked && (
                                    <div className="space-y-1">
                                      {r.validationErrors && r.validationErrors.length > 0 ? (
                                        r.validationErrors.map((err, errIdx) => (
                                          <div
                                            key={errIdx}
                                            className="flex items-start gap-1.5 text-[var(--danger)] text-sm leading-tight"
                                          >
                                            {err.conflictType && (
                                              <span className="rounded bg-[var(--danger-bg)] text-[var(--danger)] px-1.5 py-0.5 text-xs font-mono font-bold shrink-0 leading-none border border-[var(--danger-border)]">
                                                {err.conflictType}
                                              </span>
                                            )}
                                            {!err.conflictType && err.field && (
                                              <span className="rounded bg-[var(--danger-bg)] text-[var(--danger)] px-1.5 py-0.5 text-xs font-mono font-bold shrink-0 leading-none border border-[var(--danger-border)]">
                                                {err.field}
                                              </span>
                                            )}
                                            <span className="font-medium break-words leading-tight">{err.msg}</span>
                                          </div>
                                        ))
                                      ) : (
                                        r.validationMessages.map((msg, mIdx) => (
                                          <div key={mIdx} className="text-[var(--danger)] text-sm font-medium break-words leading-tight">
                                            • {msg}
                                          </div>
                                        ))
                                      )}
                                    </div>
                                  )}
                                  {isRowFlagged && (
                                    <div className="space-y-1">
                                      {r.validationFlags && r.validationFlags.length > 0 ? (
                                        r.validationFlags.map((flag, fIdx) => (
                                          <div
                                            key={fIdx}
                                            className="flex items-start gap-1.5 text-[var(--foreground)] text-sm leading-tight"
                                          >
                                            {flag.flag && (
                                              <span className="rounded bg-[var(--surface-sunken)] text-[var(--foreground)] px-1.5 py-0.5 text-xs font-mono font-bold shrink-0 leading-none border border-[var(--border-subtle)]">
                                                {flag.flag}
                                              </span>
                                            )}
                                            <span className="font-medium break-words leading-tight">{flag.msg}</span>
                                          </div>
                                        ))
                                      ) : (
                                        r.validationMessages.map((msg, mIdx) => (
                                          <div key={mIdx} className="text-[var(--foreground)] text-sm font-medium break-words leading-tight">
                                            • {msg}
                                          </div>
                                        ))
                                      )}
                                    </div>
                                  )}
                                  {isRowValid && (
                                    <span className="inline-flex items-center gap-1 text-[var(--foreground)] text-sm font-semibold leading-tight">
                                      <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--text-muted)]" /> Valid slot
                                    </span>
                                  )}
                                  {!isRowBlocked && !isRowFlagged && !isRowValid && (
                                    <span className="text-[var(--text-muted)] text-sm leading-tight">Skipped</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* If approved or other: Rollback Governance */}
            {historySelectedBatch.status !== "validation_failed" &&
              historySelectedBatch.status !== "rejected" && (
                <div className="space-y-4">
                  {/* Summary / Meta */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Batch Status</span>
                      <span className="font-bold text-[var(--foreground)] mt-0.5 block">
                        {historySelectedBatch.status}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Rollback Status</span>
                      <span className="font-bold text-[var(--foreground)] mt-0.5 block">
                        {historySelectedBatch.rollbackStatus || "None"}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Governance Window</span>
                      <span className="font-semibold text-[var(--foreground)] mt-0.5 block">
                        {historySelectedBatch.rollbackAllowed
                          ? `Active (${formatRollbackRemaining(historySelectedBatch.rollbackRemainingSeconds)} left)`
                          : "Expired / Inactive"}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Total Headcount Rows</span>
                      <span className="font-bold text-[var(--foreground)] mt-0.5 block">
                        {historySelectedBatch.totalRows} rows
                      </span>
                    </div>
                  </div>

                  {/* Scope & Uploader Meta Card */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Scope</span>
                      <span className="font-semibold text-[var(--foreground)] mt-0.5 block truncate">
                        {historySelectedBatch.groupName || "—"} / {historySelectedBatch.accountName || "—"}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)]">
                      <span className="text-[var(--text-muted)] block">Uploaded By</span>
                      <span className="font-semibold text-[var(--foreground)] mt-0.5 block truncate">
                        {formatActor(historySelectedBatch.uploadedBy)}
                        {historySelectedBatch.uploadedAt && (
                          <span className="text-[var(--text-muted)] font-normal ml-1">
                            ({new Date(historySelectedBatch.uploadedAt).toLocaleString()})
                          </span>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Headcount Rows Preview */}
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h5 className="text-sm font-bold text-[var(--foreground)]">
                        Headcount Rows Preview ({historyRows.length})
                      </h5>
                      <div className="relative w-full sm:w-64">
                        <Search className="h-3.5 w-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={historyRowSearch}
                          onChange={(e) => setHistoryRowSearch(e.target.value)}
                          placeholder="Search store, vcode, employee..."
                          className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-[var(--foreground)] placeholder:text-[var(--text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--primary)]"
                        />
                      </div>
                    </div>
                    {isLoadingHistoryRows ? (
                      <div className="p-4 text-center text-sm text-[var(--text-muted)] border border-[var(--border-subtle)] rounded-xl">
                        Loading batch rows...
                      </div>
                    ) : historyRows.length === 0 ? (
                      <div className="p-4 text-center text-sm text-[var(--text-muted)] border border-[var(--border-subtle)] rounded-xl">
                        No headcount rows found for this batch.
                      </div>
                    ) : (
                      <div className="border border-[var(--border-subtle)] rounded-xl overflow-x-auto max-h-72 overflow-y-auto">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead className="sticky top-0 z-10 bg-[var(--surface-sunken)] border-b border-[var(--border-subtle)] text-[var(--text-muted)] uppercase">
                            <tr>
                              <th className="py-2 px-2.5 font-semibold w-12">Row</th>
                              <th className="py-2 px-2.5 font-semibold">Store / VCode</th>
                              <th className="py-2 px-2.5 font-semibold">Employee</th>
                              <th className="py-2 px-2.5 font-semibold">Position / Type</th>
                              <th className="py-2 px-2.5 font-semibold">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {historyRows
                              .filter((r) => {
                                const q = historyRowSearch.trim().toLowerCase();
                                if (!q) return true;
                                return (
                                  (r.storeName || "").toLowerCase().includes(q) ||
                                  (r.vcode || "").toLowerCase().includes(q) ||
                                  (r.employeeName || "").toLowerCase().includes(q) ||
                                  (r.employeeNo || "").toLowerCase().includes(q) ||
                                  (r.position || "").toLowerCase().includes(q)
                                );
                              })
                              .map((r) => {
                              const fullName = r.employeeName || "";
                              return (
                                <tr key={r.rowNumber} className="hover:bg-[var(--surface-muted)]/50">
                                  <td className="py-2 px-2.5 font-mono text-[var(--text-muted)]">#{r.rowNumber}</td>
                                  <td className="py-2 px-2.5">
                                    <div className="font-semibold text-[var(--foreground)] leading-tight">
                                      {r.storeName || "—"}
                                    </div>
                                    <div className="font-mono text-[11px] text-[var(--text-muted)] mt-0.5 leading-tight">
                                      {r.vcode || "—"}
                                    </div>
                                  </td>
                                  <td className="py-2 px-2.5">
                                    {fullName ? (
                                      <div>
                                        <div className="font-medium text-[var(--foreground)] leading-tight">
                                          {fullName}
                                        </div>
                                        {r.employeeNo && (
                                          <div className="font-mono text-[11px] text-[var(--text-muted)] mt-0.5 leading-tight">
                                            {r.employeeNo}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)] whitespace-nowrap leading-none">
                                        (Vacant Slot)
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2 px-2.5 text-[var(--text-muted)]">
                                    <div className="font-medium text-[var(--foreground)] leading-tight">
                                      {r.position || "—"}
                                    </div>
                                    {r.employmentType && (
                                      <div className="mt-0.5 leading-tight">
                                        <span className="rounded px-1.5 py-0.5 text-[11px] font-bold whitespace-nowrap leading-none bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]">
                                          {r.employmentType}
                                        </span>
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2 px-2.5">
                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[11px] font-semibold bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)] whitespace-nowrap leading-none">
                                      {r.validationStatus || "valid"}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Block / Notice Warnings */}
                  {historySelectedBatch.rollbackBlockReason && (
                    <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger)] flex items-start gap-2 font-medium">
                      <AlertTriangle className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5" />
                      <div>{humanizeRollbackError(historySelectedBatch.rollbackBlockReason)}</div>
                    </div>
                  )}

                  {historySelectedBatch.rollbackErrorDetail && (
                    <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger)] flex items-start gap-2">
                      <AlertCircle className="h-4 w-4 text-[var(--danger)] shrink-0 mt-0.5" />
                      <div>
                        Rollback attempt failed:{" "}
                        {humanizeRollbackError(historySelectedBatch.rollbackErrorDetail)}
                      </div>
                    </div>
                  )}

                  {rollbackActionSuccess && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-muted)] p-3 text-sm text-[var(--foreground)] flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      <span>{rollbackActionSuccess}</span>
                    </div>
                  )}

                  {rollbackActionError && (
                    <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3 text-sm text-[var(--danger)] flex items-center gap-2">
                      <AlertCircle className="h-4 w-4 text-[var(--danger)] shrink-0" />
                      <span>{rollbackActionError}</span>
                    </div>
                  )}

                  {/* Actions Bar */}
                  <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[var(--border-subtle)]">
                    {historySelectedBatch.rollbackAllowed &&
                      historySelectedBatch.rollbackStatus &&
                      historySelectedBatch.rollbackStatus !== "none" && (
                        <button
                          type="button"
                          onClick={() => setIsRollbackHistoryOpen(true)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition cursor-pointer"
                        >
                          <History className="h-4 w-4 text-[var(--text-muted)]" />
                          View Rollback History
                        </button>
                      )}

                    {/* Step 1: Request Rollback Button */}
                    {canRequestRollback &&
                      historySelectedBatch.rollbackAllowed &&
                      historySelectedBatch.rollbackStatus !== "requested" &&
                      historySelectedBatch.rollbackStatus !== "completed" && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRollbackReason("wrong_batch");
                            setRollbackRemarks("");
                            setRollbackActionError(null);
                            setIsRequestRollbackOpen(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] text-sm font-semibold text-[var(--danger)] hover:opacity-90 transition cursor-pointer"
                        >
                          <RotateCcw className="h-4 w-4 text-[var(--danger)]" />
                          Request Rollback
                        </button>
                      )}

                    {/* Step 2: Approve & Execute Rollback Button (Head Admin or Super Admin) */}
                    {canApprove &&
                      historySelectedBatch.status.toLowerCase().includes("approved") &&
                      historySelectedBatch.rollbackStatus === "requested" && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setRollbackActionError(null);
                              setIsApproveRollbackConfirmOpen(true);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-sm font-semibold text-white shadow-2xs transition cursor-pointer"
                          >
                            <ShieldCheck className="h-4 w-4" />
                            Approve & Execute Rollback
                          </button>

                          <button
                            type="button"
                            onClick={async () => {
                              setRollbackActionBusy(true);
                              setRollbackActionError(null);
                              try {
                                await rejectPlantillaImportRollback({
                                  batchId: historySelectedBatch.id,
                                  reason: "Rejected by Administrator",
                                });
                                setRollbackActionSuccess("Rollback request rejected successfully.");
                                refetchBatches();
                              } catch (err) {
                                setRollbackActionError(humanizeRollbackError(err instanceof Error ? err.message : String(err)));
                              } finally {
                                setRollbackActionBusy(false);
                              }
                            }}
                            disabled={rollbackActionBusy}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)] transition cursor-pointer"
                          >
                            <X className="h-4 w-4 text-[var(--text-muted)]" />
                            Reject Rollback Request
                          </button>
                        </>
                      )}

                    {/* Emergency Rollback Override (Super Admin Only) */}
                    {isSuperAdmin && historySelectedBatch.canEmergencyRollback && (
                      <button
                        type="button"
                        onClick={() => {
                          setEmergencyReason("");
                          setRollbackActionError(null);
                          setIsEmergencyRollbackOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-sm font-semibold text-white shadow-2xs transition cursor-pointer"
                      >
                        <ShieldAlert className="h-4 w-4" />
                        Emergency Rollback Override
                      </button>
                    )}
                  </div>
                </div>
              )}
          </div>
        </Modal>
      )}

      {/* REJECTION REASON MODAL */}
      {isRejectModalOpen && rejectTargetBatch && (
        <Modal
          isOpen={isRejectModalOpen}
          onClose={closeRejectModal}
          title={
            <span className="flex items-center gap-2">
              <span>Reject Plantilla Batch</span>
              <span className="rounded-md bg-[var(--danger-bg)] text-[var(--danger-text)] text-xs font-semibold px-2 py-0.5 border border-[var(--danger-border)]">
                Rejection
              </span>
            </span>
          }
          subtitle={`Batch #${rejectTargetBatch.id.slice(0, 8)} ${rejectTargetBatch.fileName ? `(${rejectTargetBatch.fileName})` : ""}`}
          icon={AlertCircle}
          maxWidthClass="max-w-md"
          disableBackdropClick={isActionPending}
          isSubmitting={isActionPending}
          isDirty={Boolean(rejectionNote.trim())}
          footer={
            <>
              <button
                type="button"
                onClick={closeRejectModal}
                disabled={isActionPending}
                className="px-3.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)] transition disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleConfirmRejection}
                disabled={isActionPending || !rejectionNote.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-white text-sm font-semibold transition disabled:opacity-50 cursor-pointer"
              >
                {isActionPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Rejecting...
                  </>
                ) : (
                  "Confirm Reject"
                )}
              </button>
            </>
          }
        >
          <div className="space-y-4">
            {(rejectTargetBatch.groupName || rejectTargetBatch.accountName) && (
              <div className="text-xs text-[var(--text-muted)] bg-[var(--surface-muted)] p-3 rounded-xl border border-[var(--border-subtle)]">
                <span className="font-semibold text-[var(--foreground)]">Scope:</span> {rejectTargetBatch.groupName || "—"} /{" "}
                {rejectTargetBatch.accountName || "—"}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-semibold text-[var(--foreground)] block">
                Rejection Reason / Audit Remarks <span className="text-[var(--danger-text)]">*</span>
              </label>
              <textarea
                value={rejectionNote}
                onChange={(e) => {
                  setRejectionNote(e.target.value);
                  if (rejectionNoteError) setRejectionNoteError(null);
                }}
                disabled={isActionPending}
                placeholder="Please provide an audited reason note for rejection..."
                rows={3}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] p-3 text-sm text-[var(--foreground)] placeholder:text-[var(--text-muted)] focus:outline-hidden focus:ring-2 focus:ring-[var(--danger-button)] resize-none"
              />
              {rejectionNoteError && (
                <div className="text-xs text-[var(--danger-text)] font-medium flex items-center gap-1.5 pt-1">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                  <span>{rejectionNoteError}</span>
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}

      {/* SUB-MODAL 1: Request Rollback Modal */}
      {isRequestRollbackOpen && historySelectedBatch && (
        <Modal
          isOpen={isRequestRollbackOpen}
          onClose={() => setIsRequestRollbackOpen(false)}
          title={
            <span className="flex items-center gap-2">
              <span>Request Import Rollback</span>
              <span className="rounded-md bg-[var(--danger-bg)] text-[var(--danger)] text-xs font-semibold px-2 py-0.5 border border-[var(--danger-border)]">
                Destructive
              </span>
            </span>
          }
          subtitle={`Batch #${historySelectedBatch.id.slice(0, 8)} (${historySelectedBatch.fileName})`}
          icon={RotateCcw}
          maxWidthClass="max-w-md"
          disableBackdropClick={rollbackActionBusy}
          isSubmitting={rollbackActionBusy}
          isDirty={Boolean(rollbackRemarks.trim())}
        >
          <div className="space-y-4">
            <div className="text-xs text-[var(--text-muted)] bg-[var(--surface-muted)] p-3 rounded-xl border border-[var(--border-subtle)] space-y-1">
              <div>
                <span className="font-semibold text-[var(--foreground)]">Batch:</span> #{historySelectedBatch.id.slice(0, 8)} (
                {historySelectedBatch.fileName})
              </div>
              <div>
                <span className="font-semibold text-[var(--foreground)]">Scope:</span> {historySelectedBatch.groupName} /{" "}
                {historySelectedBatch.accountName}
              </div>
            </div>

            <div className="space-y-3">
              <div>
                <label className="text-sm font-semibold text-[var(--foreground)] block mb-1">Rollback Reason (Required)</label>
                <select
                  value={selectedRollbackReason}
                  onChange={(e) => setSelectedRollbackReason(e.target.value)}
                  className="w-full h-10 rounded-lg border border-border-default bg-surface-card px-3 text-sm text-text-primary focus:outline-hidden focus:border-brand-500 transition-colors"
                >
                  {IMPORT_ROLLBACK_REASONS.map((r) => (
                    <option key={r.code} value={r.code} className="bg-surface-card text-text-primary">
                      {r.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-sm font-semibold text-[var(--foreground)] block mb-1">
                  Remarks / Justification (Min 10 characters)
                </label>
                <textarea
                  value={rollbackRemarks}
                  onChange={(e) => setRollbackRemarks(e.target.value)}
                  rows={3}
                  placeholder="Provide detailed audited reason for requesting this rollback..."
                  className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] p-2.5 text-sm text-[var(--foreground)] focus:outline-hidden resize-none"
                />
                <span
                  className={`text-xs block text-right mt-1 ${
                    rollbackRemarks.trim().length >= 10 ? "text-[var(--foreground)] font-semibold" : "text-[var(--text-muted)]"
                  }`}
                >
                  {rollbackRemarks.trim().length >= 10
                    ? "Remarks length requirement satisfied."
                    : `${10 - rollbackRemarks.trim().length} more characters required.`}
                </span>
              </div>
            </div>

            {rollbackActionError && (
              <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-2.5 text-xs text-[var(--danger)]">
                {rollbackActionError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setIsRequestRollbackOpen(false)}
                disabled={rollbackActionBusy}
                className="px-3.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDoRequestRollback}
                disabled={rollbackActionBusy || rollbackRemarks.trim().length < 10}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-sm font-semibold text-white shadow-2xs transition disabled:opacity-50 cursor-pointer"
              >
                {rollbackActionBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Submit Request
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* SUB-MODAL 2: Approve & Execute Rollback Modal */}
      {isApproveRollbackConfirmOpen && historySelectedBatch && (
        <Modal
          isOpen={isApproveRollbackConfirmOpen}
          onClose={() => setIsApproveRollbackConfirmOpen(false)}
          title={
            <span className="flex items-center gap-2">
              <span>Approve & Execute Rollback?</span>
              <span className="rounded-md bg-[var(--danger-bg)] text-[var(--danger)] text-xs font-semibold px-2 py-0.5 border border-[var(--danger-border)]">
                Destructive
              </span>
            </span>
          }
          icon={ShieldAlert}
          maxWidthClass="max-w-md"
          disableBackdropClick={rollbackActionBusy}
          isSubmitting={rollbackActionBusy}
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] p-3.5 text-sm text-[var(--danger)] leading-relaxed font-medium">
              WARNING: This will immediately deactivate plantilla rows and store allocations mutated by this batch and
              restore pre-commit snapshots. Rollback safety rules are still enforced server-side (newer approved imports
              for the same Group/Account will block this).
            </div>

            <div className="space-y-1.5 text-xs bg-[var(--surface-muted)] p-3 rounded-xl border border-[var(--border-subtle)]">
              <div>
                <span className="text-[var(--text-muted)]">Requested Reason:</span>{" "}
                <span className="font-semibold text-[var(--foreground)]">
                  {IMPORT_ROLLBACK_REASONS.find((r) => r.code === historySelectedBatch.rollbackReasonCode)?.label ||
                    historySelectedBatch.rollbackReason ||
                    "—"}
                </span>
              </div>
              {historySelectedBatch.rollbackReasonNote && (
                <div>
                  <span className="text-[var(--text-muted)]">Remarks:</span>{" "}
                  <span className="text-[var(--foreground)]">{historySelectedBatch.rollbackReasonNote}</span>
                </div>
              )}
              {historySelectedBatch.rollbackRequestedBy && (
                <div>
                  <span className="text-[var(--text-muted)]">Requested By:</span>{" "}
                  <span className="font-semibold text-[var(--foreground)]">{historySelectedBatch.rollbackRequestedBy}</span>
                </div>
              )}
            </div>

            {rollbackActionError && (
              <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-2.5 text-xs text-[var(--danger)]">
                {rollbackActionError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setIsApproveRollbackConfirmOpen(false)}
                disabled={rollbackActionBusy}
                className="px-3.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDoApproveRollback}
                disabled={rollbackActionBusy}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-sm font-semibold text-white shadow-2xs transition disabled:opacity-50 cursor-pointer"
              >
                {rollbackActionBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Approve & Execute
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* SUB-MODAL 3: Emergency Rollback Override Modal */}
      {isEmergencyRollbackOpen && historySelectedBatch && (
        <Modal
          isOpen={isEmergencyRollbackOpen}
          onClose={() => setIsEmergencyRollbackOpen(false)}
          title={
            <span className="flex items-center gap-2">
              <span>Emergency Rollback Override</span>
              <span className="rounded-md bg-surface-muted text-text-primary text-xs font-semibold px-2 py-0.5 border border-border-default">
                Emergency override
              </span>
            </span>
          }
          icon={ShieldAlert}
          maxWidthClass="max-w-md"
          disableBackdropClick={rollbackActionBusy}
          isSubmitting={rollbackActionBusy}
          isDirty={Boolean(emergencyReason.trim())}
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-border-default bg-surface-muted p-3 text-sm text-text-primary leading-relaxed font-medium">
              Super Admin Emergency Override: Bypasses standard window or block constraints. All actions are
              permanently recorded in immutable audit logs.
            </div>

            <div>
              <label className="text-sm font-semibold text-[var(--foreground)] block mb-1">
                Emergency Justification (Minimum 50 characters required)
              </label>
              <textarea
                value={emergencyReason}
                onChange={(e) => setEmergencyReason(e.target.value)}
                rows={4}
                placeholder="State the comprehensive business and operational justification for this emergency override..."
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] p-2.5 text-sm text-[var(--foreground)] focus:outline-hidden resize-none"
              />
              <span
                className={`text-xs block text-right mt-1 ${
                  emergencyReason.trim().length >= 50 ? "text-[var(--foreground)] font-semibold" : "text-[var(--text-muted)]"
                }`}
              >
                {emergencyReason.trim().length >= 50
                  ? "Emergency justification requirement satisfied."
                  : `${50 - emergencyReason.trim().length} more characters required.`}
              </span>
            </div>

            {rollbackActionError && (
              <div className="rounded-lg border border-[var(--danger-border)] bg-[var(--danger-bg)] p-2.5 text-xs text-[var(--danger)]">
                {rollbackActionError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                onClick={() => setIsEmergencyRollbackOpen(false)}
                disabled={rollbackActionBusy}
                className="px-3.5 py-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] text-sm font-semibold text-[var(--text-muted)] hover:bg-[var(--surface-muted)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDoEmergencyRollback}
                disabled={rollbackActionBusy || emergencyReason.trim().length < 50}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[var(--danger-button)] hover:bg-[var(--danger-button-hover)] text-sm font-semibold text-white shadow-2xs transition disabled:opacity-50 cursor-pointer"
              >
                {rollbackActionBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Execute Override
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* MODAL 4: Rollback History View Modal */}
      <PlantillaRollbackHistoryModal
        isOpen={isRollbackHistoryOpen}
        onClose={() => setIsRollbackHistoryOpen(false)}
        batchId={historySelectedBatch?.id ?? null}
      />
    </>
  );
}

function PlantillaRollbackHistoryModal({
  isOpen,
  onClose,
  batchId,
}: {
  isOpen: boolean;
  onClose: () => void;
  batchId: string | null;
}) {
  const { data: history, isLoading, refetch } = usePlantillaImportRollbackHistory(isOpen ? batchId : null);

  if (!isOpen || !batchId) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Rollback Audit History"
      icon={History}
      maxWidthClass="max-w-lg"
      footer={
        <div className="flex justify-between items-center w-full">
          <button
            type="button"
            onClick={() => refetch()}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-semibold text-[var(--text-muted)] hover:text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-lg bg-[var(--card)] border border-[var(--border-subtle)] text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--surface-muted)]"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="py-2 space-y-3">
        {isLoading ? (
          <div className="flex items-center justify-center py-8 text-sm text-[var(--text-muted)]">
            <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading rollback timeline...
          </div>
        ) : !history || !history.rollbackStatus ? (
          <div className="py-8 text-center text-sm text-[var(--text-muted)]">
            No rollback request has been submitted for this batch.
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--surface-muted)] border border-[var(--border-subtle)]">
              <span className="font-semibold text-[var(--foreground)]">Current Status</span>
              <span
                className={`rounded-md px-2 py-0.5 text-xs font-bold  ${
                  history.rollbackStatus === "completed"
                    ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                    : history.rollbackStatus === "requested"
                    ? "bg-[var(--surface-sunken)] text-[var(--foreground)] border border-[var(--border-subtle)]"
                    : "bg-[var(--danger-bg)] text-[var(--danger)] border border-[var(--danger-border)]"
                }`}
              >
                {history.rollbackStatus}
              </span>
            </div>

            <div className="space-y-2 p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--card)]">
              <div className="flex justify-between text-xs">
                <span className="text-[var(--text-muted)]">Requested By:</span>
                <span className="font-medium text-[var(--foreground)]">
                  {history.rollbackRequestedByName || history.rollbackRequestedBy || "—"}
                </span>
              </div>
              <div className="flex justify-between text-xs">
                <span className="text-[var(--text-muted)]">Requested At:</span>
                <span className="font-medium text-[var(--foreground)]">
                  {history.rollbackRequestedAt ? new Date(history.rollbackRequestedAt).toLocaleString() : "—"}
                </span>
              </div>
              <div className="pt-2 border-t border-[var(--border-subtle)]">
                <span className="text-xs text-[var(--text-muted)] block">Reason:</span>
                <span className="font-semibold text-[var(--foreground)] block mt-0.5">
                  {IMPORT_ROLLBACK_REASONS.find((r) => r.code === history.rollbackReasonCode)?.label ||
                    history.rollbackReason ||
                    "—"}
                </span>
              </div>
              {history.rollbackReasonNote && (
                <div className="pt-1">
                  <span className="text-xs text-[var(--text-muted)] block">Remarks:</span>
                  <span className="text-[var(--text-muted)] block mt-0.5 bg-[var(--surface-muted)] p-2 rounded-lg border border-[var(--border-subtle)]">
                    {history.rollbackReasonNote}
                  </span>
                </div>
              )}
            </div>

            {history.rollbackApprovedAt && (
              <div className="space-y-2 p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--card)]">
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--text-muted)]">Approved By:</span>
                  <span className="font-medium text-[var(--foreground)]">
                    {history.rollbackApprovedByName || history.rollbackApprovedBy || "—"}
                  </span>
                </div>
                <div className="flex justify-between text-xs">
                  <span className="text-[var(--text-muted)]">Approved At:</span>
                  <span className="font-medium text-[var(--foreground)]">
                    {new Date(history.rollbackApprovedAt).toLocaleString()}
                  </span>
                </div>
                {history.rollbackCompletedAt && (
                  <div className="flex justify-between text-xs">
                    <span className="text-[var(--text-muted)]">Completed At:</span>
                    <span className="font-medium text-[var(--foreground)]">
                      {new Date(history.rollbackCompletedAt).toLocaleString()}
                    </span>
                  </div>
                )}
                {history.rollbackErrorDetail && (
                  <div className="pt-2 border-t border-[var(--border-subtle)] text-[var(--danger)] text-xs font-semibold">
                    Error: {humanizeRollbackError(history.rollbackErrorDetail)}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
