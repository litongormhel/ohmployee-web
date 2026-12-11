// components/hr-emploc/HrEmplocTable.tsx
"use client";

import { useMemo } from "react";
import {
  LockKeyhole,
  AlertTriangle,
  UserCheck,
  AlertCircle,
  Upload,
  CheckCircle2,
  RotateCcw,
  Edit3,
  Eye,
} from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import { DataState } from "@/components/shared/DataState";
import { TablePagination } from "@/components/shared/TablePagination";
import {
  formatPersonName,
  formatPosition,
  formatAccountName,
  formatDisplayText,
} from "@/lib/utils/displayText";
import {
  type HrEmplocDataErrorKind,
  type HrEmplocListItem,
  type HrEmplocQueue,
} from "@/lib/queries/hr_emploc";
import {
  useInheritedHrcoMap,
  InheritedHrcoBadge,
} from "@/components/hr-emploc/useInheritedHrco";

export type { HrEmplocQueue } from "@/lib/queries/hr_emploc";

type HrEmplocTableProps = {
  queue: HrEmplocQueue;
  queueLabel?: string;
  rows: HrEmplocListItem[];
  selectedId: string | null;
  totalCount: number;
  page: number;
  pageSize: number;
  isLoading: boolean;
  errorKind: HrEmplocDataErrorKind | null;
  hideActions?: boolean;
  onSelect: (row: HrEmplocListItem) => void;
  onRetry: () => void;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  onAddEmploc?: (row: HrEmplocListItem) => void;
  onForCorrection?: (row: HrEmplocListItem) => void;
  onUploadDocs?: (row: HrEmplocListItem) => void;
  onApproveReview?: (row: HrEmplocListItem) => void;
  onRevertReview?: (row: HrEmplocListItem) => void;
  onRevertToPending?: (row: HrEmplocListItem) => void;
  onViewDocs?: (row: HrEmplocListItem) => void;
  onEditEmploc?: (row: HrEmplocListItem) => void;
};

function isSuperAdminRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  const raw = role.toLowerCase().replace(/[^a-z0-9]/g, "");
  return n === "super_admin" || raw === "superadmin";
}

function isHeadAdminRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  const raw = role.toLowerCase().replace(/[^a-z0-9]/g, "");
  return n === "head_admin" || raw === "headadmin";
}

function isEncoderRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  return n === "encoder" || n === "data_team" || n.includes("encoder");
}

function isHrPersonnelRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  return (
    n === "hr_personnel" ||
    n === "hr" ||
    n === "hr_dept" ||
    n === "hr_staff" ||
    n === "hr_admin"
  );
}

function isOpsRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  return (
    n === "hrco" ||
    n === "om" ||
    n === "operations_manager" ||
    n === "operations" ||
    n === "tl" ||
    n === "atl" ||
    n === "atl_tl" ||
    n === "team_lead" ||
    n === "assistant_team_lead"
  );
}

function isRecruitmentRole(role?: string | null): boolean {
  if (!role) return false;
  const n = role.toLowerCase().replace(/[^a-z0-9]/g, "_");
  return (
    n === "recruitment" ||
    n === "recruitment_team" ||
    n === "recruiter" ||
    n.includes("recruitment")
  );
}

function roleHasActionsOnQueue(
  role: string | null | undefined,
  queue: HrEmplocQueue,
  rows: HrEmplocListItem[]
): boolean {
  // When rows are present, capability-driven evaluation is authoritative
  // (also prevents hiding the Actions column while useCurrentUser() is still hydrating)
  if (rows.length > 0) {
    const anyRowHasAction = rows.some((r) => {
      const c = r.rowCapabilities;
      switch (queue) {
        case "pending":
          return c.can_upload_docs || c.can_assign_employee_no;
        case "for_emploc":
          return c.can_assign_employee_no || c.can_tag_deficiency;
        case "correction":
          return c.can_upload_docs || c.can_submit_correction;
        case "review":
          return c.can_review_approve || c.can_review_return;
        case "deployed":
        case "ready":
          return c.can_edit_emploc_no || c.can_revert_to_pending;
        default:
          return false;
      }
    });
    if (anyRowHasAction) return true;
  }

  if (!role) return false;
  if (isRecruitmentRole(role)) return false;

  if (isSuperAdminRole(role)) {
    return rows.length === 0;
  }

  let roleAllowed = false;
  switch (queue) {
    case "pending":
      // Upload Docs is for Ops (+SA); Add Emploc is for HR Personnel, Head Admin, Encoder (+SA)
      roleAllowed =
        isOpsRole(role) ||
        isHrPersonnelRole(role) ||
        isHeadAdminRole(role) ||
        isEncoderRole(role);
      break;

    case "for_emploc":
      // Add Emploc is for HR Personnel, Head Admin, Encoder (+SA); Tag Deficiency is for HR Personnel (+SA)
      roleAllowed = isHrPersonnelRole(role) || isHeadAdminRole(role) || isEncoderRole(role);
      break;

    case "correction":
      // Upload Docs is for Ops (+SA)
      roleAllowed = isOpsRole(role);
      break;

    case "review":
      // Review Approve/Revert is for HR Personnel (+SA)
      roleAllowed = isHrPersonnelRole(role);
      break;

    case "deployed":
    case "ready":
      // Edit Emploc # and Revert to Pending are for Head Admin and Encoder (+SA)
      roleAllowed = isHeadAdminRole(role) || isEncoderRole(role);
      break;

    default:
      roleAllowed = false;
      break;
  }

  if (!roleAllowed) return false;

  return rows.length === 0;
}

function getTableColumns(queue: HrEmplocQueue, hideActions: boolean = false): string[] {
  let cols: string[];
  switch (queue) {
    case "pending":
      cols = [
        "Applicant",
        "Account / Store",
        "Position",
        "HRCO",
        "SLA",
        "Actions",
      ];
      break;
    case "for_emploc":
      cols = [
        "Group",
        "Account",
        "Applicant",
        "Position",
        "HRCO",
        "SLA",
        "Actions",
      ];
      break;
    case "correction":
      cols = [
        "Group",
        "Account",
        "Applicant",
        "SLA",
        "Reason",
        "Remarks",
        "Actions",
      ];
      break;
    case "review":
      cols = [
        "Group",
        "Account",
        "Applicant",
        "SLA",
        "Reason",
        "Remarks",
        "Attachment",
        "Actions",
      ];
      break;
    case "deployed":
    case "ready":
      cols = [
        "Account",
        "Employee #",
        "Applicant",
        "Store / Position",
        "HRCO",
        "Deployed Date",
        "Actions",
      ];
      break;
    default:
      cols = [
        "Group",
        "Account",
        "Applicant",
        "Position",
        "HRCO",
        "SLA",
        "Actions",
      ];
      break;
  }
  return hideActions ? cols.filter((c) => c !== "Actions") : cols;
}

function formatDeployedDate(dateStr?: string | null): string {
  if (!dateStr) return "--";
  const parsed = new Date(dateStr.includes("T") ? dateStr : `${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString("en-US", {
    month: "short",
    day: "2-digit",
    year: "numeric",
  });
}

function getSlaBadgeClass(days: number, isBreached?: boolean): string {
  if (isBreached || days >= 3) {
    return "border border-red-200 bg-red-50 font-mono font-semibold text-red-700";
  }
  if (days === 2) {
    return "border border-amber-200 bg-amber-50 font-mono font-medium text-amber-700";
  }
  return "border border-emerald-200 bg-emerald-50 font-mono font-medium text-emerald-700";
}

export function HrEmplocTable({
  queue,
  rows,
  selectedId,
  totalCount,
  page,
  pageSize,
  isLoading,
  errorKind,
  hideActions,
  onSelect,
  onRetry,
  onPageChange,
  onPageSizeChange,
  onAddEmploc,
  onForCorrection,
  onUploadDocs,
  onApproveReview,
  onRevertReview,
  onRevertToPending,
  onViewDocs,
  onEditEmploc,
}: HrEmplocTableProps) {
  const currentUser = useCurrentUser();
  const role = currentUser?.roleKey ?? currentUser?.roleName;
  // Hide actions column for roles without actions on this queue, or when no row offers actionable capabilities
  const shouldHideActions =
    hideActions ?? !roleHasActionsOnQueue(role, queue, rows);

  const columns = useMemo(
    () => getTableColumns(queue, shouldHideActions),
    [queue, shouldHideActions]
  );
  const { getHrcosForRecord } = useInheritedHrcoMap();

  const getErrorTitle = () => {
    return errorKind === "access_denied"
      ? "HR Emploc Access Blocked"
      : "Compliance Queue Data Unavailable";
  };

  const getErrorDescription = () => {
    return errorKind === "access_denied"
      ? "Access denied due to active security boundary checks. Partial or unscoped listings are blocked."
      : "The compliance request failed on the server. You can retry the query directly.";
  };

  return (
    <section className="flex min-h-[520px] flex-col rounded-md border border-table-rule-section bg-table-row shadow-2xs">
      {/* Main Table Container with sticky header & sticky right actions column */}
      <div className="relative min-h-0 flex-1 overflow-x-auto overflow-y-auto">
        <table className="w-full min-w-[960px] border-separate border-spacing-0 text-left text-[0.875rem]">
          <thead className="sticky top-0 z-20 bg-table-header text-xs font-semibold text-text-secondary shadow-xs">
            <tr>
              {columns.map((column) => {
                const isActions = column === "Actions";
                return (
                  <th
                    key={column}
                    scope="col"
                    className={`border-b border-table-rule-section px-4 py-3 whitespace-nowrap bg-table-header ${
                      isActions
                        ? "sticky right-0 z-30 text-right"
                        : ""
                    }`}
                  >
                    {column}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {isLoading ? (
              <tr>
                <td className="px-6 py-12 text-center" colSpan={columns.length}>
                  <DataState
                    kind="loading"
                    title="Loading recruits"
                    description="Fetching compliance queue records from database..."
                  />
                </td>
              </tr>
            ) : errorKind ? (
              <tr>
                <td className="px-6 py-12 text-center" colSpan={columns.length}>
                  <DataState
                    kind="error"
                    title={getErrorTitle()}
                    description={getErrorDescription()}
                    onRetry={onRetry}
                  />
                </td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <td className="px-6 py-12 text-center" colSpan={columns.length}>
                  <DataState
                    kind="empty"
                    title="No recruits found"
                    description="No employee allocation records found matching active queue or filter criteria."
                  />
                </td>
              </tr>
            ) : (
              rows.map((row) => {
                const isPendingDeletion =
                  row.isPendingDeletion ||
                  row.hrStatus.toLowerCase().trim() === "pending deletion" ||
                  row.hrStatus.toLowerCase().trim() === "pending_deletion";

                const caps = row.rowCapabilities;

                return (
                  <tr
                    key={row.id}
                    onClick={() => {
                      if (caps.canViewDetail) {
                        onSelect(row);
                      }
                    }}
                    className={`group border-b border-table-rule transition-colors ${
                      caps.canViewDetail ? "cursor-pointer" : "cursor-not-allowed"
                    } ${
                      selectedId === row.id
                        ? "bg-table-row-selected"
                        : isPendingDeletion
                        ? "bg-table-row-danger hover:bg-table-row-danger-hover"
                        : "hover:bg-table-row-hover"
                    }`}
                  >
                    {/* ── Pending Tab Columns ────────────────────────── */}
                    {queue === "pending" && (
                      <>
                        {/* 1. Applicant */}
                        <td className="border-b border-table-rule px-4 py-2.5 font-medium text-table-text">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isPendingDeletion && (
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] px-1.5 py-0.5 text-3xs font-bold">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>For Deletion</span>
                              </span>
                            )}
                            <span className={isPendingDeletion ? "text-table-text-muted line-through" : ""}>
                              {row.applicantName ? formatPersonName(row.applicantName) : "--"}
                            </span>
                          </div>
                        </td>

                        {/* 2. Account / Store */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text max-w-[200px]">
                          <p className="truncate font-medium">{row.accountName ? formatAccountName(row.accountName) : "--"}</p>
                          <p className="truncate text-2xs text-text-muted">{row.storeName || "Unassigned Store"}</p>
                        </td>

                        {/* 3. Position */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text truncate max-w-[160px]">
                          {row.positionTitle ? formatPosition(row.positionTitle) : "--"}
                        </td>

                        {/* 4. HRCO */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text-sub truncate max-w-[140px]">
                          <InheritedHrcoBadge
                            hrcos={getHrcosForRecord({ accountId: row.accountId, groupId: row.groupId })}
                            fallbackName={row.hrcoName}
                          />
                        </td>

                        {/* 5. SLA */}
                        <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-2xs ${getSlaBadgeClass(
                              row.slaElapsedDays,
                              row.slaBreached
                            )}`}
                          >
                            {row.slaElapsedDays}d
                          </span>
                        </td>
                      </>
                    )}

                    {/* ── For Emploc Tab Columns ─────────────────────── */}
                    {queue === "for_emploc" && (
                      <>
                        {/* 1. Group */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text font-medium truncate max-w-[140px]">
                          {row.groupName ? formatDisplayText(row.groupName) : "--"}
                        </td>

                        {/* 2. Account */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text truncate max-w-[160px]">
                          {row.accountName ? formatAccountName(row.accountName) : "--"}
                        </td>

                        {/* 3. Applicant */}
                        <td className="border-b border-table-rule px-4 py-2.5 font-medium text-table-text">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isPendingDeletion && (
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] px-1.5 py-0.5 text-3xs font-bold">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>For Deletion</span>
                              </span>
                            )}
                            <span className={isPendingDeletion ? "text-table-text-muted line-through" : ""}>
                              {row.applicantName ? formatPersonName(row.applicantName) : "--"}
                            </span>
                          </div>
                        </td>

                        {/* 4. Position */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text truncate max-w-[160px]">
                          {row.positionTitle ? formatPosition(row.positionTitle) : "--"}
                        </td>

                        {/* 5. HRCO */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text-sub truncate max-w-[140px]">
                          <InheritedHrcoBadge
                            hrcos={getHrcosForRecord({ accountId: row.accountId, groupId: row.groupId })}
                            fallbackName={row.hrcoName}
                          />
                        </td>

                        {/* 6. SLA */}
                        <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-2xs ${getSlaBadgeClass(
                              row.slaElapsedDays,
                              row.slaBreached
                            )}`}
                          >
                            {row.slaElapsedDays}d
                          </span>
                        </td>
                      </>
                    )}

                    {/* ── Correction & Review Tabs Columns (No Position/HRCO) ── */}
                    {(queue === "correction" || queue === "review") && (
                      <>
                        {/* 1. Group */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text font-medium truncate max-w-[140px]">
                          {row.groupName ? formatDisplayText(row.groupName) : "--"}
                        </td>

                        {/* 2. Account */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text truncate max-w-[160px]">
                          {row.accountName ? formatAccountName(row.accountName) : "--"}
                        </td>

                        {/* 3. Applicant */}
                        <td className="border-b border-table-rule px-4 py-2.5 font-medium text-table-text">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isPendingDeletion && (
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] px-1.5 py-0.5 text-3xs font-bold">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>For Deletion</span>
                              </span>
                            )}
                            <span className={isPendingDeletion ? "text-table-text-muted line-through" : ""}>
                              {row.applicantName ? formatPersonName(row.applicantName) : "--"}
                            </span>
                          </div>
                        </td>

                        {/* 4. SLA */}
                        <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-md px-2 py-0.5 text-2xs ${getSlaBadgeClass(
                              row.slaElapsedDays,
                              row.slaBreached
                            )}`}
                          >
                            {row.slaElapsedDays}d
                          </span>
                        </td>

                        {/* 5. Reason (Badges with flex-wrap, no truncate/narrow width) */}
                        <td className="border-b border-table-rule px-4 py-2.5">
                          <div className="flex flex-wrap gap-1.5 items-center">
                            {row.deficiencyIssues && row.deficiencyIssues.length > 0 ? (
                              row.deficiencyIssues.map((issue) => (
                                <span
                                  key={issue.code}
                                  className="rounded border border-status-warning/40 bg-status-warning/10 px-2 py-0.5 text-3xs font-medium text-status-warning whitespace-nowrap"
                                  title={issue.comment || issue.label}
                                >
                                  {issue.label || issue.code}
                                </span>
                              ))
                            ) : row.deficiencySummary ? (
                              <span className="rounded border border-status-warning/40 bg-status-warning/10 px-2 py-0.5 text-3xs font-medium text-status-warning">
                                {row.deficiencySummary}
                              </span>
                            ) : (
                              <span className="text-table-text-muted text-xs">--</span>
                            )}
                          </div>
                        </td>

                        {/* 6. Remarks (Ops Remark) */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text max-w-[220px]">
                          {row.remarks ? (
                            <span className="text-2xs text-text-secondary italic line-clamp-2" title={row.remarks}>
                              &ldquo;{row.remarks}&rdquo;
                            </span>
                          ) : (
                            <span className="text-table-text-muted text-xs">--</span>
                          )}
                        </td>

                        {/* 7. Attachment (Review tab only) */}
                        {queue === "review" && (
                          <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap">
                            {row.docCount > 0 ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onViewDocs?.(row);
                                }}
                                className="inline-flex items-center gap-1 rounded border border-border-default bg-surface-subtle px-2 py-1 text-2xs font-medium text-text-primary hover:bg-surface-hover hover:border-brand-primary cursor-pointer transition"
                              >
                                <Eye className="h-3 w-3 text-brand-primary" />
                                <span>{row.docCount > 1 ? `View (${row.docCount})` : "View"}</span>
                              </button>
                            ) : (
                              <span className="text-3xs text-text-muted italic">0 docs</span>
                            )}
                          </td>
                        )}
                      </>
                    )}

                    {/* ── Deployed / Ready Tab Columns ───────────────── */}
                    {(queue === "deployed" || queue === "ready") && (
                      <>
                        {/* 1. Account */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text font-medium truncate max-w-[160px]">
                          {row.accountName ? formatAccountName(row.accountName) : "--"}
                        </td>

                        {/* 2. Employee # */}
                        <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap">
                          <span className="font-mono text-xs font-bold text-text-primary">
                            {row.employeeNo || "—"}
                          </span>
                        </td>

                        {/* 3. Applicant */}
                        <td className="border-b border-table-rule px-4 py-2.5 font-medium text-table-text">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isPendingDeletion && (
                              <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] px-1.5 py-0.5 text-3xs font-bold">
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span>For Deletion</span>
                              </span>
                            )}
                            <span className={isPendingDeletion ? "text-table-text-muted line-through" : ""}>
                              {row.applicantName ? formatPersonName(row.applicantName) : "--"}
                            </span>
                          </div>
                        </td>

                        {/* 4. Store / Position */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text max-w-[200px]">
                          <p className="truncate font-medium">{row.storeName || "Unassigned Store"}</p>
                          <p className="truncate text-3xs italic text-text-muted">
                            {row.positionTitle ? formatPosition(row.positionTitle) : "--"}
                          </p>
                        </td>

                        {/* 5. HRCO */}
                        <td className="border-b border-table-rule px-4 py-2.5 text-table-text-sub truncate max-w-[140px]">
                          <InheritedHrcoBadge
                            hrcos={getHrcosForRecord({ accountId: row.accountId, groupId: row.groupId })}
                            fallbackName={row.hrcoName}
                          />
                        </td>

                        {/* 6. Deployed Date */}
                        <td className="border-b border-table-rule px-4 py-2.5 whitespace-nowrap text-2xs text-text-secondary">
                          {formatDeployedDate(row.hiredDate)}
                        </td>
                      </>
                    )}

                    {/* ── Sticky Right Actions Column ─────────────────── */}
                    {!shouldHideActions && (
                      <td className="sticky right-0 z-10 border-b border-table-rule bg-table-row group-hover:bg-table-row-hover px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        {/* Pending Tab Primary Action: Upload Docs & Add Emploc */}
                        {queue === "pending" && (
                          <>
                            {caps.can_upload_docs && onUploadDocs && (
                              <button
                                type="button"
                                disabled={isPendingDeletion}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onUploadDocs(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-brand-button hover:bg-brand-button-hover px-2.5 py-1 text-xs font-semibold text-brand-button-text shadow-2xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Upload Requirements & Move to For Emploc"
                              >
                                <Upload className="h-3.5 w-3.5" />
                                <span>Upload Docs</span>
                              </button>
                            )}

                            {caps.can_assign_employee_no && onAddEmploc && (
                              <button
                                type="button"
                                disabled={isPendingDeletion}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAddEmploc(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white shadow-2xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Assign Emploc Number & Deploy to Plantilla"
                              >
                                <UserCheck className="h-3.5 w-3.5" />
                                <span>+ Add Emploc</span>
                              </button>
                            )}
                          </>
                        )}

                        {/* For Emploc Tab Actions: + Add Emploc & ! For Correction */}
                        {queue === "for_emploc" && (
                          <>
                            {caps.can_assign_employee_no && onAddEmploc && (
                              <button
                                type="button"
                                disabled={isPendingDeletion}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onAddEmploc(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-brand-button hover:bg-brand-button-hover px-2.5 py-1 text-xs font-semibold text-brand-button-text shadow-2xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Assign Emploc Number & Deploy to Plantilla"
                              >
                                <UserCheck className="h-3.5 w-3.5" />
                                <span>+ Add Emploc</span>
                              </button>
                            )}

                            {caps.can_tag_deficiency && onForCorrection && (
                              <button
                                type="button"
                                disabled={isPendingDeletion}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onForCorrection(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Tag deficiencies and send to For Correction"
                              >
                                <AlertCircle className="h-3.5 w-3.5 text-status-warning" />
                                <span>! For Correction</span>
                              </button>
                            )}
                          </>
                        )}

                        {/* Correction Tab Actions: Upload Docs / Submit Correction */}
                        {queue === "correction" && (
                          <>
                            {(caps.can_upload_docs || caps.can_submit_correction) && onUploadDocs && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onUploadDocs(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-brand-button hover:bg-brand-button-hover px-2.5 py-1 text-xs font-semibold text-brand-button-text shadow-2xs transition-colors cursor-pointer"
                                title="Upload correction documents and submit"
                              >
                                <Upload className="h-3.5 w-3.5" />
                                <span>Upload Docs</span>
                              </button>
                            )}
                          </>
                        )}

                        {/* Review Tab Actions: Approve & Revert */}
                        {queue === "review" && (
                          <>
                            {caps.can_review_approve && onApproveReview && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onApproveReview(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-brand-button hover:bg-brand-button-hover px-2.5 py-1 text-xs font-semibold text-brand-button-text shadow-2xs transition-colors cursor-pointer"
                                title="Approve review and deploy candidate"
                              >
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>Approve</span>
                              </button>
                            )}

                            {caps.can_review_return && onRevertReview && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onRevertReview(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-status-danger/30 bg-surface px-2.5 py-1 text-xs font-semibold text-status-danger shadow-2xs hover:bg-status-danger/10 transition-colors cursor-pointer"
                                title="Return back to Correction"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                <span>Revert</span>
                              </button>
                            )}
                          </>
                        )}

                        {/* Deployed Tab Actions: Edit Emploc # & Revert to Pending */}
                        {(queue === "deployed" || queue === "ready") && (
                          <>
                            {caps.can_edit_emploc_no && onEditEmploc && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onEditEmploc(row);
                                }}
                                className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface hover:bg-surface-hover px-2 py-1 text-xs font-semibold text-text-primary shadow-2xs transition-colors cursor-pointer"
                                title="Edit Emploc Number"
                              >
                                <Edit3 className="h-3.5 w-3.5" />
                                <span>Edit Emploc #</span>
                              </button>
                            )}

                            {caps.can_revert_to_pending && onRevertToPending && (() => {
                              const deployedAt = row.hiredDate ? new Date(row.hiredDate).getTime() : 0;
                              const isWithin3Days = !deployedAt || (Date.now() - deployedAt) <= 3 * 24 * 60 * 60 * 1000;
                              return (
                                <button
                                  type="button"
                                  disabled={!isWithin3Days}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (isWithin3Days) onRevertToPending(row);
                                  }}
                                  className={`inline-flex items-center gap-1 rounded-md border border-status-danger/30 bg-surface px-2 py-1 text-xs font-semibold text-status-danger shadow-2xs transition-colors ${
                                    isWithin3Days
                                      ? "hover:bg-status-danger/10 cursor-pointer"
                                      : "opacity-40 cursor-not-allowed"
                                  }`}
                                  title={
                                    isWithin3Days
                                      ? "Revert Deployed record to Pending (within 3-day window)"
                                      : "Revert window expired (3-day limit)"
                                  }
                                >
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  <span>Revert</span>
                                </button>
                              );
                            })()}
                          </>
                        )}

                        {/* Status indicators */}
                        {isPendingDeletion && (
                          <span title="Record Locked: Pending Deletion">
                            <LockKeyhole className="h-3.5 w-3.5 text-status-danger" />
                          </span>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <TablePagination
        page={page}
        pageSize={pageSize}
        totalCount={totalCount}
        pageSizeOptions={[10, 25, 50]}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        isLoading={isLoading}
      />
    </section>
  );
}
