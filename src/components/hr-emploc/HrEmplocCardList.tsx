// components/hr-emploc/HrEmplocCardList.tsx
"use client";

import { useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  Calendar,
  CheckCircle2,
  Edit3,
  Eye,
  LockKeyhole,
  MapPin,
  RotateCcw,
  Upload,
  UserCheck,
} from "lucide-react";
import { DataState } from "@/components/shared/DataState";
import { TablePagination } from "@/components/shared/TablePagination";
import {
  formatAccountName,
  formatDisplayText,
  formatPersonName,
  formatPosition,
} from "@/lib/utils/displayText";
import type {
  HrEmplocDataErrorKind,
  HrEmplocListItem,
  HrEmplocQueue,
} from "@/lib/queries/hr_emploc";
import {
  InheritedHrcoBadge,
  useInheritedHrcoMap,
} from "@/components/hr-emploc/useInheritedHrco";

type HrEmplocCardListProps = {
  queue: HrEmplocQueue;
  rows: HrEmplocListItem[];
  selectedId: string | null;
  totalCount: number;
  page: number;
  pageSize: number;
  isLoading: boolean;
  errorKind: HrEmplocDataErrorKind | null;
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

function getInitials(name?: string | null): string {
  if (!name) return "--";
  const parts = name
    .replace(/,/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "--";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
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
    return "border border-red-200 bg-red-50 font-semibold text-red-700";
  }
  if (days === 2) {
    return "border border-amber-200 bg-amber-50 font-medium text-amber-700";
  }
  return "border border-emerald-200 bg-emerald-50 font-medium text-emerald-700";
}

function getQueueAccentClass(queue: HrEmplocQueue, isPendingDeletion: boolean): string {
  if (isPendingDeletion) return "border-l-red-500";
  switch (queue) {
    case "pending":
      return "border-l-blue-500";
    case "for_emploc":
      return "border-l-indigo-500";
    case "correction":
      return "border-l-amber-500";
    case "review":
      return "border-l-violet-500";
    case "deployed":
    case "ready":
      return "border-l-emerald-600";
    default:
      return "border-l-border-strong";
  }
}

export function HrEmplocCardList({
  queue,
  rows,
  selectedId,
  totalCount,
  page,
  pageSize,
  isLoading,
  errorKind,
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
}: HrEmplocCardListProps) {
  const { getHrcosForRecord } = useInheritedHrcoMap();
  const [nowMs] = useState(() => Date.now());

  const errorTitle =
    errorKind === "access_denied"
      ? "HR Emploc Access Blocked"
      : "Compliance Queue Data Unavailable";

  const errorDescription =
    errorKind === "access_denied"
      ? "Access denied due to active security boundary checks. Partial or unscoped listings are blocked."
      : "The compliance request failed on the server. You can retry the query directly.";

  if (isLoading) {
    return (
      <div className="space-y-4">
        <div
          aria-label="Loading HR Emploc cards"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3"
        >
          {Array.from({ length: Math.min(pageSize, 12) }).map((_, idx) => (
            <div
              key={idx}
              className="h-[196px] rounded-xl border border-border-default bg-surface-base p-4 shadow-xs animate-pulse flex flex-col justify-between"
            >
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-full bg-surface-muted shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-3/4 rounded bg-surface-muted" />
                  <div className="h-3 w-1/2 rounded bg-surface-muted" />
                </div>
                <div className="h-5 w-10 rounded-md bg-surface-muted shrink-0" />
              </div>
              <div className="space-y-2 mt-3">
                <div className="h-3 w-5/6 rounded bg-surface-muted" />
                <div className="h-3 w-2/3 rounded bg-surface-muted" />
              </div>
              <div className="pt-2.5 border-t border-border-subtle flex items-center justify-between">
                <div className="h-4 w-20 rounded bg-surface-muted" />
                <div className="h-7 w-24 rounded-md bg-surface-muted" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (errorKind) {
    return (
      <section className="rounded-xl border border-border-subtle bg-surface p-10 shadow-2xs">
        <DataState
          kind="error"
          title={errorTitle}
          description={errorDescription}
          onRetry={onRetry}
        />
      </section>
    );
  }

  if (rows.length === 0) {
    return (
      <section className="rounded-xl border border-border-subtle bg-surface p-10 shadow-2xs">
        <DataState
          kind="empty"
          title="No recruits found"
          description="No employee allocation records found matching active queue or filter criteria."
        />
      </section>
    );
  }

  const isDeployedQueue = queue === "deployed" || queue === "ready";
  const isDeficiencyQueue = queue === "correction" || queue === "review";

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
        {rows.map((row) => {
          const isPendingDeletion =
            row.isPendingDeletion ||
            row.hrStatus.toLowerCase().trim() === "pending deletion" ||
            row.hrStatus.toLowerCase().trim() === "pending_deletion";

          const caps = row.rowCapabilities;
          const displayName = row.applicantName
            ? formatPersonName(row.applicantName)
            : "--";
          const initials = getInitials(displayName);
          const isSelected = selectedId === row.id;

          const deployedAt = row.hiredDate ? new Date(row.hiredDate).getTime() : 0;
          const isWithin3Days =
            !deployedAt || nowMs - deployedAt <= 3 * 24 * 60 * 60 * 1000;

          const hasCardActions = (() => {
            if (queue === "pending") {
              return (
                (caps.can_upload_docs && Boolean(onUploadDocs)) ||
                (caps.can_assign_employee_no && Boolean(onAddEmploc))
              );
            }
            if (queue === "for_emploc") {
              return (
                (caps.can_assign_employee_no && Boolean(onAddEmploc)) ||
                (caps.can_tag_deficiency && Boolean(onForCorrection))
              );
            }
            if (queue === "correction") {
              return (
                (caps.can_upload_docs || caps.can_submit_correction) &&
                Boolean(onUploadDocs)
              );
            }
            if (queue === "review") {
              return (
                (caps.can_review_approve && Boolean(onApproveReview)) ||
                (caps.can_review_return && Boolean(onRevertReview)) ||
                (row.docCount > 0 && Boolean(onViewDocs))
              );
            }
            if (isDeployedQueue) {
              return (
                (caps.can_edit_emploc_no && Boolean(onEditEmploc)) ||
                (caps.can_revert_to_pending && Boolean(onRevertToPending))
              );
            }
            return false;
          })();

          return (
            <div
              key={row.id}
              role={caps.canViewDetail ? "button" : undefined}
              tabIndex={caps.canViewDetail ? 0 : undefined}
              onClick={() => {
                if (caps.canViewDetail) {
                  onSelect(row);
                }
              }}
              onKeyDown={(e) => {
                if (caps.canViewDetail && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  onSelect(row);
                }
              }}
              className={`group relative flex flex-col justify-between overflow-hidden rounded-xl border border-l-4 p-4 text-left shadow-xs transition-all duration-200 focus:outline-none focus:ring-2 focus:ring-brand-primary ${getQueueAccentClass(
                queue,
                isPendingDeletion
              )} ${
                caps.canViewDetail
                  ? "cursor-pointer hover:-translate-y-0.5 hover:border-brand-primary hover:shadow-md"
                  : "cursor-not-allowed"
              } ${
                isSelected
                  ? "border-brand-primary bg-table-row-selected ring-1 ring-brand-primary/30"
                  : isPendingDeletion
                  ? "border-border-default bg-table-row-danger hover:bg-table-row-danger-hover"
                  : "border-border-default bg-surface-base"
              }`}
            >
              {/* Top Header: Avatar + Name + VCode/EmpNo + SLA/Date Badge */}
              <div className="space-y-3">
                <div className="flex items-start gap-2.5">
                  <div className="h-9 w-9 shrink-0 rounded-full bg-surface-muted border border-border-default text-brand-primary font-bold text-xs flex items-center justify-center shadow-2xs">
                    {initials}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {isPendingDeletion && (
                        <span className="inline-flex items-center gap-1 rounded bg-[var(--danger-bg)] text-[var(--danger-text)] border border-[var(--danger-border)] px-1.5 py-0.5 text-3xs font-bold">
                          <AlertTriangle className="h-3 w-3 shrink-0" />
                          <span>For Deletion</span>
                        </span>
                      )}
                      <h4
                        className={`text-sm font-bold truncate group-hover:text-brand-primary transition-colors ${
                          isPendingDeletion
                            ? "text-text-muted line-through"
                            : "text-text-primary"
                        }`}
                        title={displayName}
                      >
                        {displayName}
                      </h4>
                    </div>

                    <div className="mt-0.5 flex items-center gap-1.5 text-2xs text-text-muted truncate">
                      {isDeployedQueue && row.employeeNo ? (
                        <span className="font-mono font-bold text-text-primary">
                          {row.employeeNo}
                        </span>
                      ) : row.vcode ? (
                        <span className="font-mono text-text-secondary">
                          {row.vcode}
                        </span>
                      ) : null}
                      {(isDeployedQueue ? row.employeeNo : row.vcode) &&
                        row.positionTitle && (
                          <span className="text-text-muted/40">•</span>
                        )}
                      <span
                        className="font-semibold text-brand-primary truncate"
                        title={row.positionTitle || undefined}
                      >
                        {row.positionTitle ? formatPosition(row.positionTitle) : "--"}
                      </span>
                    </div>
                  </div>

                  {/* Top-Right Indicator: SLA Badge (active queues) or Deployed Date (deployed queue) */}
                  <div className="shrink-0 flex items-center gap-1">
                    {isPendingDeletion && (
                      <span title="Record Locked: Pending Deletion">
                        <LockKeyhole className="h-3.5 w-3.5 text-status-danger" />
                      </span>
                    )}
                    {isDeployedQueue ? (
                      <span className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-muted px-2 py-0.5 text-3xs font-medium text-text-secondary whitespace-nowrap">
                        <Calendar className="h-3 w-3 text-text-muted" />
                        <span>{formatDeployedDate(row.hiredDate)}</span>
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center rounded-md px-2 py-0.5 text-2xs whitespace-nowrap ${getSlaBadgeClass(
                          row.slaElapsedDays,
                          row.slaBreached
                        )}`}
                        title={
                          row.slaBreached
                            ? `SLA Breached (${row.slaElapsedDays} days elapsed)`
                            : `${row.slaElapsedDays} day(s) in queue`
                        }
                      >
                        {row.slaElapsedDays}d
                      </span>
                    )}
                  </div>
                </div>

                {/* Metadata Block: Account / Group / Store / HRCO */}
                <div className="space-y-1.5 text-xs text-text-secondary">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Building2 className="h-3.5 w-3.5 text-text-muted shrink-0" />
                    <span className="truncate font-medium text-text-primary">
                      {row.accountName ? formatAccountName(row.accountName) : "--"}
                    </span>
                    {row.groupName && (
                      <span className="shrink-0 rounded bg-surface-muted border border-border-subtle px-1.5 py-0.2 text-3xs font-medium text-text-muted truncate max-w-[100px]">
                        {formatDisplayText(row.groupName)}
                      </span>
                    )}
                  </div>

                  {row.storeName && (
                    <div className="flex items-center gap-1.5 min-w-0">
                      <MapPin className="h-3.5 w-3.5 text-text-muted shrink-0" />
                      <span className="truncate text-text-secondary" title={row.storeName}>
                        {row.storeName}
                      </span>
                    </div>
                  )}

                  {!isDeficiencyQueue && (
                    <div className="flex items-center gap-1.5 min-w-0 text-2xs">
                      <span className="text-text-muted shrink-0">HRCO:</span>
                      <div className="min-w-0 truncate">
                        <InheritedHrcoBadge
                          hrcos={getHrcosForRecord({
                            accountId: row.accountId,
                            groupId: row.groupId,
                          })}
                          fallbackName={row.hrcoName}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Deficiency Reasons & Remarks (Correction & Review queues) */}
                {isDeficiencyQueue && (
                  <div className="space-y-1.5 rounded-lg border border-border-subtle bg-surface-muted/60 p-2.5">
                    <div className="flex flex-wrap items-center gap-1">
                      {row.deficiencyIssues && row.deficiencyIssues.length > 0 ? (
                        row.deficiencyIssues.map((issue) => (
                          <span
                            key={issue.code}
                            className="rounded border border-status-warning/40 bg-status-warning/10 px-1.5 py-0.5 text-3xs font-medium text-status-warning whitespace-nowrap"
                            title={issue.comment || issue.label}
                          >
                            {issue.label || issue.code}
                          </span>
                        ))
                      ) : row.deficiencySummary ? (
                        <span className="rounded border border-status-warning/40 bg-status-warning/10 px-1.5 py-0.5 text-3xs font-medium text-status-warning">
                          {row.deficiencySummary}
                        </span>
                      ) : (
                        <span className="text-3xs text-text-muted">No deficiency tags</span>
                      )}
                    </div>

                    {row.remarks && (
                      <p
                        className="text-2xs text-text-secondary italic line-clamp-2"
                        title={row.remarks}
                      >
                        &ldquo;{row.remarks}&rdquo;
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Footer Actions (Strictly Capability-Driven) */}
              {hasCardActions && (
                <div className="mt-3.5 pt-2.5 border-t border-border-subtle flex flex-wrap items-center justify-end gap-1.5">
                  {/* Pending Tab Actions */}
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

                  {/* For Emploc Tab Actions */}
                  {queue === "for_emploc" && (
                    <>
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
                    </>
                  )}

                  {/* Correction Tab Actions */}
                  {queue === "correction" &&
                    (caps.can_upload_docs || caps.can_submit_correction) &&
                    onUploadDocs && (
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

                  {/* Review Tab Actions + Attachment Preview */}
                  {queue === "review" && (
                    <>
                      {row.docCount > 0 && onViewDocs && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onViewDocs(row);
                          }}
                          className="mr-auto inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-subtle px-2 py-1 text-2xs font-medium text-text-primary hover:bg-surface-hover hover:border-brand-primary cursor-pointer transition"
                          title="Preview submitted correction attachments"
                        >
                          <Eye className="h-3 w-3 text-brand-primary" />
                          <span>
                            {row.docCount > 1 ? `Docs (${row.docCount})` : "Docs"}
                          </span>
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
                    </>
                  )}

                  {/* Deployed Tab Actions */}
                  {isDeployedQueue && (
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

                      {caps.can_revert_to_pending && onRevertToPending && (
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
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Pagination Footer */}
      <TablePagination
        page={page}
        pageSize={pageSize}
        totalCount={totalCount}
        pageSizeOptions={[12, 24, 48]}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        isLoading={isLoading}
      />
    </div>
  );
}
