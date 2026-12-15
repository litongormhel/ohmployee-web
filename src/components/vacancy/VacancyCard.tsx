import React from "react";
import { ChevronRight } from "lucide-react";
import { formatAccountName, formatPersonName, formatPosition, formatStoreName } from "@/lib/utils/displayText";
import { formatOnboardDate } from "./VacancyTable";

export type VacancyCardRow = {
  row: import("@/lib/queries/vacancy").VacancyListItem;
  status?: string;
  onSelect: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
};

export function VacancyCard({
  row,
  status,
  onSelect,
}: VacancyCardRow) {
  const codeDisplay = row.vcode || row.cgCode || "—";
  const rawName = row.storeName || "Unnamed Store";
  const cleanStoreName = formatStoreName(rawName).replace(/\s*\([^)]*\)/g, "").trim();
  const isRoving = Boolean(
    row.employmentType?.toLowerCase() === "roving" ||
    row.cgCode ||
    row.vcode?.startsWith("CG-")
  );
  const hasApplicant = Boolean(
    row.applicantName && row.applicantName.trim() !== "" && row.applicantName.trim() !== "—"
  );
  const applicantDisplay = hasApplicant
    ? formatPersonName(row.applicantName)
    : null;
  const groupDisplay = row.groupName?.trim() || "";
  const accountDisplay = row.accountName ? formatAccountName(row.accountName) : "";
  const groupAccountDisplay = [groupDisplay, accountDisplay].filter(Boolean).join(" - ") || "—";
  const rowHcTotal = row.hcTotal ?? row.headcount ?? 1;
  const assignedCount = row.assignedStoreDetails?.length || row.assignedStores?.length || 0;
  const rovingSlotShare = row.slotShare ?? (isRoving && assignedCount > 1 ? Math.round((1.0 / assignedCount) * 100) / 100 : null);
  const hcDisplay = isRoving && rovingSlotShare != null ? rovingSlotShare : 1;
  const remarksDisplay = (
    (status === "failed_backout" ? row.dropoutReason : null) ||
    row.remarks ||
    row.opsRemarks ||
    row.recruitmentRemarks ||
    row.hrRemarks ||
    row.closureReason ||
    ""
  ).trim();

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={(e) => {
        e.preventDefault();
        onSelect(row);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(row);
        }
      }}
      className="group relative flex flex-col justify-between overflow-hidden rounded-xl border border-border-default bg-surface-base p-4 text-left shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-brand-primary hover:shadow-md cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-primary border-l-4 border-l-sky-500 max-w-full"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-text-primary">
                {codeDisplay}
              </span>
              {row.cgCode && row.vcode && row.cgCode !== row.vcode && (
                <span className="text-[10px] text-text-muted">
                  ({row.vcode})
                </span>
              )}
              {isRoving && (
                <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-blue-50 text-brand-700 border border-brand-200 dark:bg-brand-950 dark:text-brand-300 dark:border-brand-800">
                  Roving
                </span>
              )}
            </div>
            <h4 className="text-sm font-bold text-text-primary truncate mt-0.5 group-hover:text-brand-primary transition-colors">
              {cleanStoreName}
            </h4>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span
              title={
                isRoving && rovingSlotShare != null
                  ? `${hcDisplay} roving headcount share (${row.slotFraction || `1/${assignedCount}`}) across ${assignedCount} stores`
                  : "1 approved headcount"
              }
              className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-red-50 text-red-700 border border-red-200 dark:bg-red-950/80 dark:text-red-300 dark:border-red-800 shrink-0"
            >
              {hcDisplay}
            </span>
            <ChevronRight className="h-5 w-5 text-text-muted/60 transition-transform group-hover:translate-x-0.5" />
          </div>
        </div>

        <div className="mt-2 flex items-center justify-between text-xs text-text-muted">
          <span className="font-medium text-text-secondary truncate">
            {row.position_title ? formatPosition(row.position_title) : "Store Personnel"}
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-muted">
            <svg
              className="h-3 w-3 shrink-0"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 5v14l11-7-11-7z" />
            </svg>
            {`${row.agingDays ?? 0}d aging`}
          </span>
        </div>

        {applicantDisplay && (
          <div className="mt-2.5 flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-muted/50 px-2.5 py-1.5 text-xs text-text-secondary">
            <svg
              className="h-3.5 w-3.5 shrink-0 text-text-muted"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
              <circle cx="9" cy="7" r="4" />
            </svg>
            <span className="truncate font-medium">{applicantDisplay}</span>
          </div>
        )}

        {remarksDisplay && (
          <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-border-subtle bg-surface-muted/30 px-2.5 py-1.5 text-xs text-text-secondary" title={remarksDisplay}>
            <svg
              className="h-4 w-4 shrink-0 rotate-180 text-text-secondary"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M18 6L6 18m6-8H6" />
            </svg>
            <span className="truncate italic font-medium">
              &ldquo;{remarksDisplay}&rdquo;
            </span>
          </div>
        )}

        <div className="mt-3.5 pt-2.5 border-t border-border-subtle flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span
            className="inline-flex max-w-[75%] items-center px-2 py-0.5 rounded text-[11px] font-medium bg-surface-muted text-text-secondary border border-border-default truncate"
            title={groupAccountDisplay}
          >
            {groupAccountDisplay}
          </span>
          <span
            className={`text-[11px] shrink-0 ${
              status === "failed_backout"
                ? "font-medium text-red-600 dark:text-red-400"
                : "text-text-muted"
            }`}
          >
            {status === "hired"
              ? formatOnboardDate(row.hiredDate)
              : status === "failed_backout"
                ? formatOnboardDate(row.dropoutDate)
                : `HC: ${rowHcTotal}`}
          </span>
        </div>
      </div>
    </div>
  );
}