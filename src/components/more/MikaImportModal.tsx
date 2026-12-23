"use client";

import React, { useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  Layers,
  Loader2,
  RefreshCw,
  Send,
  UploadCloud,
} from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import {
  downloadMikaImportTemplate,
  MAX_SPREADSHEET_FILE_BYTES,
  parseSpreadsheetToRows,
  validateSpreadsheetFile,
} from "@/lib/utils/data_control_xlsx";
import {
  approveMikaImport,
  MikaEmployeeRow,
  MikaImportLogItem,
  rejectMikaImport,
  rollbackMikaImport,
  submitMikaImport,
  useMikaImportLogs,
  useMikaImportRowsQuery,
} from "@/lib/queries/dataControl";
import { createClient } from "@/lib/supabase/client";
import { BatchImportPageShell } from "@/components/more/BatchImportPageShell";
import { TablePagination } from "@/components/shared/TablePagination";
import { Modal } from "@/components/shared/Modal";

export interface MikaImportModalProps {
  isOpen?: boolean;
  onClose: () => void;
}

type TabType = "upload" | "review" | "history";

export function MikaImportModal({ isOpen = true, onClose }: MikaImportModalProps) {
  const currentUser = useCurrentUser();
  const [activeTab, setActiveTab] = useState<TabType>("upload");

  // Selection & staging
  const [file, setFile] = useState<File | null>(null);
  const [stagedRows, setStagedRows] = useState<MikaEmployeeRow[]>([]);
  const previewScrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library
  const previewVirtualizer = useVirtualizer({
    count: stagedRows.length,
    getScrollElement: () => previewScrollRef.current,
    estimateSize: () => 40,
    overscan: 10,
  });
  const [parseError, setParseError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isCrossChecking, setIsCrossChecking] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  // Review detail & action
  const [selectedLogId, setSelectedLogId] = useState<string | null>(null);
  const [actionRemarks, setActionRemarks] = useState("");
  const [actionError, setActionError] = useState<string | null>(null);
  const [isActionPending, setIsActionPending] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const { data: pendingLogs = [], refetch: refetchPending, isLoading: isLoadingPending } = useMikaImportLogs("pending");
  const { data: historyLogs = [], refetch: refetchHistory, isLoading: isLoadingHistory } = useMikaImportLogs("history");
  const { data: inspectRows = [], isLoading: isLoadingInspectRows } = useMikaImportRowsQuery(selectedLogId);

  const [historyPage, setHistoryPage] = useState(1);
  const HISTORY_PAGE_SIZE = 15;
  const totalHistoryPages = Math.max(1, Math.ceil(historyLogs.length / HISTORY_PAGE_SIZE));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);

  const paginatedHistoryLogs = useMemo(() => {
    const startIndex = (safeHistoryPage - 1) * HISTORY_PAGE_SIZE;
    return historyLogs.slice(startIndex, startIndex + HISTORY_PAGE_SIZE);
  }, [historyLogs, safeHistoryPage]);

  // History Row Preview Modal state
  const [viewingHistoryLog, setViewingHistoryLog] = useState<MikaImportLogItem | null>(null);
  const { data: historyRows = [], isLoading: isLoadingHistoryRows } = useMikaImportRowsQuery(
    viewingHistoryLog?.id ?? null
  );

  // Rollback Modal state
  const [currentTimestamp] = useState(() => Date.now());
  const [rollingBackLog, setRollingBackLog] = useState<MikaImportLogItem | null>(null);
  const [rollbackReason, setRollbackReason] = useState("");
  const [isRollingBack, setIsRollingBack] = useState(false);
  const [rollbackError, setRollbackError] = useState<string | null>(null);

  const handleExecuteRollback = async () => {
    if (!rollingBackLog) return;
    if (!rollbackReason.trim()) {
      setRollbackError("Rollback reason is required.");
      return;
    }
    setIsRollingBack(true);
    setRollbackError(null);
    try {
      await rollbackMikaImport({
        importLogId: rollingBackLog.id,
        rolledBackBy: currentUser?.displayName || currentUser?.email || "Admin",
        reason: rollbackReason.trim(),
      });
      setRollingBackLog(null);
      setRollbackReason("");
      refetchHistory();
    } catch (err) {
      setRollbackError(err instanceof Error ? err.message : "Failed to execute rollback.");
    } finally {
      setIsRollingBack(false);
    }
  };

  const canApprove = useMemo(() => {
    const role = (currentUser?.roleKey || currentUser?.roleName || "").toLowerCase();
    return role.includes("super_admin") || role.includes("head_admin") || role === "sa" || role === "ha";
  }, [currentUser]);

  // Split Name Helper
  const splitFullName = (fullName: string) => {
    const clean = fullName.trim();
    const parts = clean.split(",");
    if (parts.length >= 2) {
      return {
        lastName: parts[0].trim(),
        firstName: parts[1].trim(),
        middleName: parts.length > 2 ? parts.slice(2).join(",").trim() : "",
      };
    }
    const spaceParts = clean.split(" ");
    if (spaceParts.length >= 2) {
      return {
        lastName: spaceParts[spaceParts.length - 1].trim(),
        firstName: spaceParts.slice(0, spaceParts.length - 1).join(" ").trim(),
        middleName: "",
      };
    }
    return { lastName: clean, firstName: "", middleName: "" };
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    if (!picked) return;
    setParseError(null);
    setSubmitSuccess(null);

    // Pre-read file size and magic-byte validation before allocating full workbook buffer
    if (picked.size > MAX_SPREADSHEET_FILE_BYTES) {
      setFile(null);
      setStagedRows([]);
      setParseError(
        `File exceeds the maximum allowed size of ${Math.round(MAX_SPREADSHEET_FILE_BYTES / (1024 * 1024))} MB.`
      );
      return;
    }

    setFile(picked);
    setIsParsing(true);

    try {
      await validateSpreadsheetFile(picked, MAX_SPREADSHEET_FILE_BYTES);
      const { headers, rows } = await parseSpreadsheetToRows(picked);
      const upperHeaders = new Set(headers.map((h) => h.toUpperCase()));

      // Check required columns
      const hasEmpNo =
        upperHeaders.has("EMPLOYEE NO.") ||
        upperHeaders.has("EMPLOYEE NO") ||
        upperHeaders.has("EMPLOYEE_NO") ||
        upperHeaders.has("EMPLOYEE NUMBER") ||
        upperHeaders.has("EMPLOYEE ID");
      const hasFullName = upperHeaders.has("FULLNAME") || upperHeaders.has("FULL_NAME") || upperHeaders.has("FULL NAME");
      const hasSplitName = upperHeaders.has("LAST_NAME") && upperHeaders.has("FIRST_NAME");
      const hasAccount = upperHeaders.has("ACCOUNT") || upperHeaders.has("ACCOUNT_NAME");

      if (!hasEmpNo || (!hasFullName && !hasSplitName) || !hasAccount) {
        throw new Error("Missing required columns: Employee No., Fullname (or Last/First), and Account.");
      }

      // Convert rows
      const converted: MikaEmployeeRow[] = rows.map((r) => {
        const empNo = r["Employee No."] || r["EMPLOYEE NO."] || r["EMPLOYEE_NO"] || r["Employee Number"] || r["Employee ID"] || "";
        const rawName = r["Fullname"] || r["FULLNAME"] || r["Full Name"] || "";
        const nameParts = rawName ? splitFullName(rawName) : { lastName: r["Last Name"] || r["LAST_NAME"] || "", firstName: r["First Name"] || r["FIRST_NAME"] || "", middleName: r["Middle Name"] || r["MIDDLE_NAME"] || "" };
        const acct = r["Account"] || r["ACCOUNT"] || r["ACCOUNT_NAME"] || "";

        return {
          employeeNo: empNo.trim(),
          account: acct.trim(),
          lastName: nameParts.lastName,
          firstName: nameParts.firstName,
          middleName: nameParts.middleName || undefined,
          position: r["Position"] || r["POSITION"] || undefined,
          contactNumber: r["Contact No."] || r["CONTACT_NO"] || r["CONTACT"] || undefined,
          address: r["Address"] || r["ADDRESS"] || undefined,
          sssNo: r["SSS"] || r["SSS_NO"] || undefined,
          philhealthNo: r["PhilHealth"] || r["PHILHEALTH"] || undefined,
          pagibigNo: r["Pag-IBIG"] || r["PAGIBIG"] || undefined,
          tinNo: r["TIN"] || r["TIN_NO"] || undefined,
          atmNo: r["ATM No."] || r["ATM_NO"] || undefined,
          birthdate: r["Birth Date"] || r["BIRTHDATE"] || undefined,
          civilStatus: r["Civil Status"] || r["CIVIL_STATUS"] || undefined,
          dateHired: r["Date Hired"] || r["DATE_HIRED"] || undefined,
          flagType: "clean",
        };
      });

      setStagedRows(converted);
      setIsParsing(false);

      // Perform cross-check with active plantilla and official accounts
      setIsCrossChecking(true);
      const supabase = createClient();

      // 1. Fetch official active accounts
      const { data: accountsData } = await supabase
        .from("accounts")
        .select("account_name")
        .eq("is_active", true);

      const officialAccountSet = new Set(
        (accountsData ?? [])
          .map((a) => (a.account_name ?? "").trim().toUpperCase())
          .filter(Boolean)
      );

      // 2. Server-side cross-check via rpc_mika_cross_check in 2,500-row chunks
      const plantillaMap = new Map<
        string,
        {
          account: string;
          status: string;
          isActive: boolean;
        }
      >();

      const CHUNK_SIZE = 2500;
      for (let i = 0; i < converted.length; i += CHUNK_SIZE) {
        const chunk = converted.slice(i, i + CHUNK_SIZE).map((r) => ({
          employee_no: r.employeeNo,
          account: r.account,
        }));
        const { data: crossData, error: crossError } = await supabase.rpc(
          "rpc_mika_cross_check",
          { p_rows: chunk }
        );
        if (crossError) {
          console.error("[PostgREST Schema Error] rpc_mika_cross_check:", crossError);
        } else if (Array.isArray(crossData)) {
          for (const p of crossData as Array<{
            employee_no: string | null;
            plantilla_id: string | null;
            plantilla_status: string | null;
            plantilla_account: string | null;
          }>) {
            if (p.employee_no && p.plantilla_id) {
              const key = String(p.employee_no).trim().toUpperCase();
              const status = String(p.plantilla_status ?? "Unknown");
              plantillaMap.set(key, {
                account: String(p.plantilla_account ?? "").trim(),
                status,
                isActive: status === "Active",
              });
            }
          }
        }
      }

      const evaluated = converted.map((row) => {
        const key = row.employeeNo.trim().toUpperCase();
        const inputAccountUpper = row.account.trim().toUpperCase();
        const match = plantillaMap.get(key);

        if (!match) {
          return { ...row, flagType: "ghost" as const, flagReason: "Possible Ghost Employee (No Plantilla match)" };
        }
        if (!match.isActive) {
          return {
            ...row,
            flagType: "ghost" as const,
            flagReason: `Inactive in Plantilla (status: ${match.status})`,
          };
        }

        // Check 1: Account must exist in the official accounts list
        const isOfficialAccount = officialAccountSet.has(inputAccountUpper);
        if (!isOfficialAccount) {
          return {
            ...row,
            flagType: "blocked" as const,
            flagReason: `Invalid Account: "${row.account}" is not in the official accounts list.`,
          };
        }

        // Check 2: Account must match the employee's assigned account in Plantilla
        const matchAccountUpper = match.account.toUpperCase();
        if (inputAccountUpper !== matchAccountUpper) {
          return {
            ...row,
            flagType: "blocked" as const,
            flagReason: `Account mismatch: MIKA has "${row.account}", Plantilla has "${match.account}".`,
          };
        }

        return { ...row, flagType: "matched" as const, flagReason: "Verified match" };
      });

      setStagedRows(evaluated);
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "Failed to parse MIKA spreadsheet.");
      setStagedRows([]);
    } finally {
      setIsParsing(false);
      setIsCrossChecking(false);
    }
  };

  const handleSubmit = async () => {
    if (stagedRows.length === 0 || !file) {
      setParseError("Please select a valid MIKA spreadsheet.");
      return;
    }

    setIsSubmitting(true);
    setParseError(null);
    try {
      const logId = await submitMikaImport({
        uploadedBy: currentUser?.displayName || currentUser?.email || "Super Admin",
        uploadedByRole: currentUser?.roleKey || "super_admin",
        fileName: file.name,
        rows: stagedRows,
      });

      setSubmitSuccess(`MIKA import log #${logId.slice(0, 8)} submitted for approval.`);
      setFile(null);
      setStagedRows([]);
      if (fileInputRef.current) fileInputRef.current.value = "";
      refetchPending();
      setActiveTab("review");
      setSelectedLogId(logId);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : (err as { message?: string })?.message || "Failed to submit MIKA import log.";
      setParseError(msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleApproveLog = async (logId: string, cleanCount: number) => {
    setIsActionPending(true);
    setActionError(null);
    try {
      await approveMikaImport({
        importLogId: logId,
        approvedBy: currentUser?.displayName || currentUser?.email || "Super Admin",
        remarks: actionRemarks.trim() || undefined,
        cleanRowsCount: cleanCount,
      });
      refetchPending();
      setSelectedLogId(null);
      setActionRemarks("");
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : (err as { message?: string })?.message || "Failed to approve MIKA import log.";
      setActionError(msg);
    } finally {
      setIsActionPending(false);
    }
  };

  const handleRejectLog = async (logId: string) => {
    setIsActionPending(true);
    setActionError(null);
    try {
      await rejectMikaImport({
        importLogId: logId,
        rejectedBy: currentUser?.displayName || currentUser?.email || "Super Admin",
        remarks: actionRemarks.trim() || undefined,
      });
      refetchPending();
      setSelectedLogId(null);
      setActionRemarks("");
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : (err as { message?: string })?.message || "Failed to reject MIKA import log.";
      setActionError(msg);
    } finally {
      setIsActionPending(false);
    }
  };

  const ghostCount = stagedRows.filter((r) => r.flagType === "ghost").length;
  const blockedCount = stagedRows.filter((r) => r.flagType === "blocked").length;
  const matchedCount = stagedRows.filter((r) => r.flagType === "matched").length;

  if (!isOpen) return null;

  return (
    <BatchImportPageShell
      onBack={onClose}
      title="Import MIKA"
      subtitle="Upload MIKA biometric and store activity sheets with ghost employee cross-check detection."
      icon={FileSpreadsheet}
      footer={
        <div className="flex w-full items-center justify-between text-xs text-text-muted">
          <span>Full Mobile MIKA Biometric Parity with Ghost Case Isolation and Checker Security.</span>
          <button
            onClick={onClose}
            className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-primary transition hover:bg-surface-hover cursor-pointer"
            type="button"
          >
            Close
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        {/* Tab Switcher */}
        <div className="flex items-center border-b border-border-default pb-2 gap-2">
          <button
            onClick={() => setActiveTab("upload")}
            className={`flex items-center gap-2 py-1.5 px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "upload"
                ? "bg-brand-50 text-brand-900 border border-brand-200"
                : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
            }`}
          >
            <UploadCloud className="h-4 w-4" />
            <span>Upload & Preview</span>
          </button>
          <button
            onClick={() => setActiveTab("review")}
            className={`flex items-center gap-2 py-1.5 px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "review"
                ? "bg-brand-50 text-brand-900 border border-brand-200"
                : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
            }`}
          >
            <Layers className="h-4 w-4" />
            <span>Review Queue</span>
            {pendingLogs.length > 0 && (
              <span className="rounded-full bg-surface-subtle text-text-primary font-bold px-1.5 py-0.2 text-xs border border-border-default">
                {pendingLogs.length}
              </span>
            )}
          </button>
          <button
            onClick={() => setActiveTab("history")}
            className={`flex items-center gap-2 py-1.5 px-3 rounded-lg text-xs font-semibold transition cursor-pointer ${
              activeTab === "history"
                ? "bg-brand-50 text-brand-900 border border-brand-200"
                : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
            }`}
          >
            <History className="h-4 w-4" />
            <span>Import History</span>
          </button>
        </div>

        {/* Content */}
        <div className="space-y-4">
          {activeTab === "upload" && (
            <div className="space-y-4">
              {submitSuccess && (
                <div className="rounded-xl border border-border-default bg-surface-subtle p-3.5 flex items-start gap-3">
                  <CheckCircle2 className="h-5 w-5 text-brand-primary shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-text-primary">{submitSuccess}</p>
                </div>
              )}

              {parseError && (
                <div className="rounded-xl border border-danger-border bg-danger-surface p-3.5 flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-danger-text shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-danger-text">{parseError}</p>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  onClick={downloadMikaImportTemplate}
                  className="h-9 inline-flex items-center justify-center gap-2 rounded-xl border border-border-default bg-surface-primary hover:bg-surface-hover text-text-primary text-xs font-semibold px-4 transition cursor-pointer"
                >
                  <Download className="h-4 w-4 text-brand-primary" />
                  <span>Download MIKA Template</span>
                </button>
              </div>

              {/* Dropzone */}
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-border-default hover:border-brand-primary bg-surface-subtle hover:bg-surface-hover rounded-2xl p-8 flex flex-col items-center justify-center cursor-pointer transition text-center"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <div className="h-12 w-12 rounded-xl bg-surface-primary border border-border-default flex items-center justify-center text-text-primary mb-3">
                  <UploadCloud className="h-6 w-6 text-brand-primary" />
                </div>
                <p className="text-sm font-semibold text-text-primary">
                  {file ? file.name : "Click or drag & drop MIKA Attendance XLSX or CSV file here"}
                </p>
                <p className="text-xs text-text-muted mt-1">
                  Automatic cross-check against active Plantilla slots flags potential ghost employees.
                </p>
                {(isParsing || isCrossChecking) && (
                  <div className="flex items-center gap-2 mt-3 text-xs text-brand-primary font-medium">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>{isParsing ? "Reading spreadsheet..." : "Cross-checking against active Plantilla..."}</span>
                  </div>
                )}
              </div>

              {/* Staged Summary Badges */}
              {stagedRows.length > 0 && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-xl border border-border-default bg-surface-primary p-3 text-center">
                      <p className="text-xs font-bold text-text-muted">Total Rows</p>
                      <p className="text-lg font-bold text-text-primary">{stagedRows.length}</p>
                    </div>
                    <div className="rounded-xl border border-border-default bg-surface-subtle p-3 text-center">
                      <p className="text-xs font-bold text-text-secondary">Matched Clean</p>
                      <p className="text-lg font-bold text-text-primary">{matchedCount}</p>
                    </div>
                    <div className="rounded-xl border border-border-default bg-surface-subtle p-3 text-center">
                      <p className="text-xs font-bold text-text-secondary">Possible Ghost</p>
                      <p className="text-lg font-bold text-text-primary">{ghostCount}</p>
                    </div>
                    <div className="rounded-xl border border-danger-border bg-danger-surface p-3 text-center">
                      <p className="text-xs font-bold text-danger-text">Blocked (Mismatch)</p>
                      <p className="text-lg font-bold text-danger-text">{blockedCount}</p>
                    </div>
                  </div>

                  <div ref={previewScrollRef} className="rounded-xl border border-border-default overflow-auto max-h-[360px]">
                    <table className="w-full text-left text-sm">
                      <thead className="bg-surface-subtle border-b border-border-default sticky top-0 z-10 text-xs text-text-muted font-bold">
                        <tr>
                          <th className="py-2.5 px-3">#</th>
                          <th className="py-2.5 px-3">Flag</th>
                          <th className="py-2.5 px-3">Emp No</th>
                          <th className="py-2.5 px-3">Fullname</th>
                          <th className="py-2.5 px-3">Account</th>
                          <th className="py-2.5 px-3">Reason / Details</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border-subtle bg-surface-primary">
                        {previewVirtualizer.getVirtualItems().length > 0 && (
                          <tr style={{ height: previewVirtualizer.getVirtualItems()[0].start }}>
                            <td colSpan={6} />
                          </tr>
                        )}
                        {previewVirtualizer.getVirtualItems().map((virtualRow) => {
                          const idx = virtualRow.index;
                          const row = stagedRows[idx];
                          if (!row) return null;
                          return (
                          <tr key={idx} className="hover:bg-surface-hover/50">
                            <td className="py-2.5 px-3 text-text-muted">{idx + 1}</td>
                            <td className="py-2.5 px-3">
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-semibold  ${
                                  row.flagType === "matched"
                                    ? "bg-surface-subtle text-text-primary border border-border-default"
                                    : row.flagType === "ghost"
                                    ? "bg-surface-subtle text-text-secondary border border-border-default"
                                    : "bg-danger-surface text-danger-text border border-danger-border"
                                }`}
                              >
                                {row.flagType}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-text-primary font-semibold">{row.employeeNo}</td>
                            <td className="py-2.5 px-3 font-medium text-text-primary">
                              {[row.lastName, row.firstName, row.middleName].filter(Boolean).join(", ")}
                            </td>
                            <td className="py-2.5 px-3 text-sm text-text-secondary">{row.account}</td>
                            <td className="py-2.5 px-3 text-sm text-text-secondary">{row.flagReason || "Verified match"}</td>
                          </tr>
                          );
                        })}
                        {previewVirtualizer.getVirtualItems().length > 0 && (
                          <tr
                            style={{
                              height:
                                previewVirtualizer.getTotalSize() -
                                previewVirtualizer.getVirtualItems()[previewVirtualizer.getVirtualItems().length - 1].end,
                            }}
                          >
                            <td colSpan={6} />
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex justify-end pt-2 border-t border-border-default">
                    <button
                      onClick={handleSubmit}
                      disabled={isSubmitting}
                      className="inline-flex items-center gap-2 rounded-xl bg-brand-primary hover:bg-brand-primary-hover text-surface-primary font-semibold text-xs px-5 py-2.5 transition cursor-pointer disabled:opacity-50"
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Submitting MIKA Import...</span>
                        </>
                      ) : (
                        <>
                          <Send className="h-4 w-4" />
                          <span>Submit Import Log for Approval</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === "review" && (
            <div className="space-y-4">
              {actionError && (
                <div className="rounded-xl border border-danger-border bg-danger-surface p-3.5 flex items-start gap-3">
                  <AlertCircle className="h-5 w-5 text-danger-text shrink-0 mt-0.5" />
                  <p className="text-xs font-medium text-danger-text">{actionError}</p>
                </div>
              )}
              <div className="flex items-center justify-between border-b border-border-default pb-3">
                <p className="text-xs text-text-secondary">
                  Pending MIKA attendance batches awaiting administrative sign-off.
                </p>
                <button
                  onClick={() => refetchPending()}
                  className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text-primary transition cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Refresh</span>
                </button>
              </div>

              {isLoadingPending ? (
                <div className="flex justify-center p-8 text-xs text-text-muted">
                  <Loader2 className="h-5 w-5 animate-spin mr-2 text-brand-primary" /> Loading pending logs...
                </div>
              ) : pendingLogs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border-default p-8 text-center text-xs text-text-muted">
                  No pending MIKA imports waiting for review.
                </div>
              ) : (
                <div className="space-y-3">
                  {pendingLogs.map((log) => (
                    <div
                      key={log.id}
                      className="rounded-2xl border border-border-default bg-surface-primary p-4 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-2xs"
                    >
                      <div className="space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-sm text-text-primary">{log.fileName}</span>
                          <span className="rounded-full bg-surface-subtle text-text-secondary border border-border-default text-xs font-semibold px-2 py-0.5">
                            Pending
                          </span>
                        </div>
                        <div className="text-xs text-text-muted flex flex-wrap gap-x-3 gap-y-1">
                          <span>Log #{log.id.slice(0, 8)}</span>
                          <span>Uploaded by: {log.uploadedBy}</span>
                          <span>Total: {log.totalRows}</span>
                          <span className="text-text-primary font-semibold">Matched: {log.matchedCount}</span>
                          {log.ghostCount > 0 && (
                            <span className="text-text-secondary font-semibold">Ghost: {log.ghostCount}</span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => setSelectedLogId(selectedLogId === log.id ? null : log.id)}
                          className="h-8 px-3 rounded-xl border border-border-default text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer"
                        >
                          {selectedLogId === log.id ? "Hide Rows" : "Inspect Rows"}
                        </button>

                        {canApprove && (
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => handleApproveLog(log.id, log.cleanRows)}
                              disabled={isActionPending}
                              className="h-8 px-3.5 rounded-xl bg-brand-primary hover:bg-brand-primary-hover text-surface-primary text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                            >
                              Approve
                            </button>
                            <button
                              onClick={() => handleRejectLog(log.id)}
                              disabled={isActionPending}
                              className="h-8 px-3.5 rounded-xl bg-danger-surface hover:bg-danger-border/30 text-danger-text border border-danger-border text-xs font-semibold transition cursor-pointer disabled:opacity-50"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ))}

                  {/* Rows Drawer */}
                  {selectedLogId && (
                    <div className="rounded-2xl border border-border-default bg-surface-subtle p-4 space-y-3">
                      <div className="flex items-center justify-between">
                        <h4 className="text-xs font-bold text-text-primary">
                          Inspect MIKA Import Rows (#{selectedLogId.slice(0, 8)})
                        </h4>
                        <span className="text-xs text-text-muted">{inspectRows.length} rows</span>
                      </div>

                      {isLoadingInspectRows ? (
                        <div className="flex justify-center p-6 text-xs text-text-muted">
                          <Loader2 className="h-4 w-4 animate-spin mr-2 text-brand-primary" /> Loading rows...
                        </div>
                      ) : (
                        <div className="rounded-xl border border-border-default bg-surface-primary overflow-x-auto">
                          <table className="w-full text-left text-sm">
                            <thead className="bg-surface-subtle border-b border-border-default sticky top-0 text-xs text-text-muted font-bold">
                              <tr>
                                <th className="py-2.5 px-3">Emp No</th>
                                <th className="py-2.5 px-3">Name</th>
                                <th className="py-2.5 px-3">Account</th>
                                <th className="py-2.5 px-3">Status</th>
                                <th className="py-2.5 px-3">Remarks</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-border-subtle bg-surface-primary">
                              {inspectRows.map((r, i) => (
                                <tr key={i} className="hover:bg-surface-hover/50">
                                  <td className="py-2 px-3 font-semibold text-text-primary">{r.employeeNo}</td>
                                  <td className="py-2 px-3 font-medium text-text-primary">{[r.lastName, r.firstName].filter(Boolean).join(", ")}</td>
                                  <td className="py-2 px-3 text-sm text-text-secondary">{r.account}</td>
                                  <td className="py-2 px-3">
                                    <span className="rounded-full bg-surface-subtle text-text-secondary border border-border-default text-xs font-semibold px-2 py-0.5">
                                      {r.flagType}
                                    </span>
                                  </td>
                                  <td className="py-2 px-3 text-sm text-text-muted">{r.flagReason || "—"}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === "history" && (
            <div className="space-y-3">
              {isLoadingHistory ? (
                <div className="flex justify-center p-8 text-xs text-text-muted">
                  <Loader2 className="h-5 w-5 animate-spin mr-2 text-brand-primary" /> Loading history...
                </div>
              ) : historyLogs.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-border-default p-8 text-center text-xs text-text-muted">
                  No historical MIKA import logs recorded.
                </div>
              ) : (
                <div className="rounded-xl border border-border-default bg-surface-primary overflow-hidden">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-surface-subtle border-b border-border-default text-xs text-text-muted font-bold">
                      <tr>
                        <th className="py-2.5 px-4">File Name</th>
                        <th className="py-2.5 px-4">Uploaded Rows</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Uploaded By</th>
                        <th className="py-2.5 px-4">Approved By</th>
                        <th className="py-2.5 px-4">Date</th>
                        {canApprove && <th className="py-2.5 px-4 text-right">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle bg-surface-primary">
                      {paginatedHistoryLogs.map((l) => {
                        const isApproved = l.status.toLowerCase() === "approved";
                        const isRolledBack = l.status.toLowerCase() === "rolled back";
                        const isWithin72Hours = currentTimestamp - new Date(l.submittedAt).getTime() < 72 * 3600 * 1000;

                        return (
                          <tr
                            key={l.id}
                            onClick={() => setViewingHistoryLog(l)}
                            className="hover:bg-surface-hover/70 transition-colors cursor-pointer group"
                          >
                            <td className="py-2.5 px-4 font-semibold text-text-primary group-hover:text-brand-primary transition-colors">
                              {l.fileName}
                            </td>
                            <td className="py-2.5 px-4 text-xs font-semibold text-text-primary">
                              {l.totalRows} {l.totalRows === 1 ? "row" : "rows"}
                            </td>
                            <td className="py-2.5 px-4">
                              <span
                                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                                  l.status.toLowerCase() === "rejected"
                                    ? "bg-danger-surface text-danger-text border border-danger-border"
                                    : isRolledBack
                                    ? "bg-surface-muted text-text-muted border border-border-default"
                                    : "bg-surface-subtle text-text-primary border border-border-default"
                                }`}
                              >
                                {l.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 text-sm text-text-secondary">{l.uploadedBy}</td>
                            <td className="py-2.5 px-4 text-sm text-text-secondary">{l.approvedBy || "—"}</td>
                            <td className="py-2.5 px-4 text-sm text-text-muted">
                              {new Date(l.submittedAt).toLocaleDateString()}
                            </td>
                            {canApprove && (
                              <td className="py-2.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                                {isApproved && isWithin72Hours ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRollingBackLog(l);
                                      setRollbackReason("");
                                      setRollbackError(null);
                                    }}
                                    className="rounded-lg border border-danger-border bg-danger-surface px-2.5 py-1 text-xs font-semibold text-danger-text hover:bg-danger-surface/80 transition cursor-pointer"
                                  >
                                    Rollback
                                  </button>
                                ) : isRolledBack ? (
                                  <span className="text-[11px] text-text-muted italic">Rolled back</span>
                                ) : (
                                  <span className="text-[11px] text-text-muted">—</span>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <TablePagination
                    page={safeHistoryPage}
                    pageSize={HISTORY_PAGE_SIZE}
                    totalCount={historyLogs.length}
                    onPageChange={setHistoryPage}
                  />
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Historical Batch Rows Preview Modal */}
      {viewingHistoryLog && (
        <Modal
          isOpen={!!viewingHistoryLog}
          onClose={() => setViewingHistoryLog(null)}
          title={
            <div className="flex items-center gap-2.5">
              <span className="truncate">{viewingHistoryLog.fileName}</span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  viewingHistoryLog.status.toLowerCase() === "rejected"
                    ? "bg-danger-surface text-danger-text border border-danger-border"
                    : "bg-surface-subtle text-text-primary border border-border-default"
                }`}
              >
                {viewingHistoryLog.status}
              </span>
            </div>
          }
          subtitle={`Log #${viewingHistoryLog.id.slice(0, 8)} • Uploaded by ${viewingHistoryLog.uploadedBy} on ${new Date(viewingHistoryLog.submittedAt).toLocaleDateString()}`}
          icon={FileSpreadsheet}
          maxWidthClass="max-w-4xl"
          footer={
            <div className="flex justify-between items-center w-full">
              <span className="text-xs text-text-muted">
                Showing {historyRows.length} uploaded {historyRows.length === 1 ? "record" : "records"}
              </span>
              <button
                type="button"
                onClick={() => setViewingHistoryLog(null)}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-primary hover:bg-surface-hover transition cursor-pointer"
              >
                Close
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Quick Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="p-3 rounded-xl bg-surface-muted/50 border border-border-subtle">
                <span className="text-xs text-text-secondary block">Total Uploaded</span>
                <span className="text-lg font-bold text-text-primary">{viewingHistoryLog.totalRows}</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-muted/50 border border-border-subtle">
                <span className="text-xs text-text-secondary block">Matched Clean</span>
                <span className="text-lg font-bold text-text-primary">{viewingHistoryLog.matchedCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-muted/50 border border-border-subtle">
                <span className="text-xs text-text-secondary block">Possible Ghost</span>
                <span className="text-lg font-bold text-text-primary">{viewingHistoryLog.ghostCount}</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-muted/50 border border-border-subtle">
                <span className="text-xs text-text-secondary block">Blocked Mismatch</span>
                <span className="text-lg font-bold text-text-primary">{viewingHistoryLog.blockedCount}</span>
              </div>
            </div>

            {/* Rows Table */}
            {isLoadingHistoryRows ? (
              <div className="flex justify-center items-center p-12 text-xs text-text-muted">
                <Loader2 className="h-5 w-5 animate-spin mr-2 text-brand-primary" /> Loading batch rows...
              </div>
            ) : historyRows.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border-default p-8 text-center text-xs text-text-muted">
                No individual row records found for this batch.
              </div>
            ) : (
              <div className="rounded-xl border border-border-default bg-surface-primary overflow-hidden max-h-[420px] overflow-y-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-surface-subtle border-b border-border-default sticky top-0 text-xs text-text-muted font-bold z-10">
                    <tr>
                      <th className="py-2 px-3">Emp No</th>
                      <th className="py-2 px-3">Name</th>
                      <th className="py-2 px-3">Account</th>
                      <th className="py-2 px-3">Position</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3">Remarks / Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle bg-surface-primary text-xs">
                    {historyRows.map((r, i) => (
                      <tr key={i} className="hover:bg-surface-hover/50">
                        <td className="py-2 px-3 font-semibold text-text-primary">{r.employeeNo}</td>
                        <td className="py-2 px-3 font-medium text-text-primary">
                          {[r.lastName, r.firstName, r.middleName].filter(Boolean).join(", ")}
                        </td>
                        <td className="py-2 px-3 text-text-secondary">{r.account}</td>
                        <td className="py-2 px-3 text-text-secondary">{r.position || "—"}</td>
                        <td className="py-2 px-3">
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                              r.flagType === "matched"
                                ? "bg-surface-subtle text-text-primary border border-border-default"
                                : r.flagType === "ghost"
                                ? "bg-surface-subtle text-text-secondary border border-border-default"
                                : "bg-danger-surface text-danger-text border border-danger-border"
                            }`}
                          >
                            {r.flagType}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-text-muted">{r.flagReason || "Verified match"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Rollback Confirmation Modal */}
      {rollingBackLog && (
        <Modal
          isOpen={!!rollingBackLog}
          onClose={() => setRollingBackLog(null)}
          title={
            <div className="flex items-center gap-2 text-danger-text">
              <AlertCircle className="h-5 w-5" />
              <span>Rollback MIKA Import Batch</span>
            </div>
          }
          subtitle={`Batch #${rollingBackLog.id.slice(0, 8)} • ${rollingBackLog.fileName}`}
          maxWidthClass="max-w-md"
          footer={
            <div className="flex items-center justify-between w-full">
              <button
                type="button"
                onClick={() => setRollingBackLog(null)}
                disabled={isRollingBack}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteRollback}
                disabled={isRollingBack || !rollbackReason.trim()}
                className="rounded-xl bg-danger-primary text-white px-4 py-2 text-xs font-semibold hover:bg-danger-hover transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isRollingBack && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Confirm Rollback
              </button>
            </div>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="rounded-xl bg-danger-surface/50 border border-danger-border p-3.5 text-danger-text space-y-1.5">
              <span className="font-bold block">⚠️ Irreversible Batch Rollback</span>
              <p>
                Rolling back this approved batch will set its status to <strong>Rolled Back</strong> and immediately neutralize/clear all active ghost employee detection cases created from this batch.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="font-semibold text-text-primary block">
                Mandatory Operational Reason
              </label>
              <textarea
                rows={3}
                value={rollbackReason}
                onChange={(e) => setRollbackReason(e.target.value)}
                placeholder="e.g. Wrong monthly file uploaded by encoder, contains outdated attendance data..."
                className="w-full rounded-xl border border-border-default bg-surface-primary p-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-danger-primary"
              />
            </div>

            {rollbackError && (
              <div className="rounded-xl bg-danger-surface p-3 text-danger-text border border-danger-border">
                {rollbackError}
              </div>
            )}
          </div>
        </Modal>
      )}
    </BatchImportPageShell>
  );
}
