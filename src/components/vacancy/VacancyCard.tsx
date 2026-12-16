import React from "react";
import { CheckCircle2, Plus, RotateCcw, TrendingUp } from "lucide-react";
import { formatAccountName, formatPersonName, formatPosition, formatStoreName } from "@/lib/utils/displayText";
import { computeAnchorHcShare } from "@/lib/utils/headcountFormatting";
import { getConsolidatedStoreBadge } from "@/lib/utils/vacancyGrouping";
import { getAgingColorClasses } from "./VacancyDetailDrawer";
import { formatOnboardDate, isOnBoardStatus } from "./VacancyTable";

export type VacancyCardRow = {
  row: import("@/lib/queries/vacancy").VacancyListItem;
  status?: string;
  onSelect: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onAddApplicant?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onAdvancePipeline?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onMarkHired?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onWithdrawClosure?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  footerBadgeText?: string;
};

export function VacancyCard({
  row,
  status,
  onSelect,
  onAddApplicant,
  onAdvancePipeline,
  onMarkHired,
  onWithdrawClosure,
  footerBadgeText,
}: VacancyCardRow) {
  const codeDisplay = row.cgCode || row.vcode || "—";
  const storeBadge = getConsolidatedStoreBadge(row);
  const cleanStoreName = formatStoreName(storeBadge.anchorName);
  const formattedStoresTooltip = storeBadge.memberStoreNames.map((n) => formatStoreName(n)).join(" • ");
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
  const groupDisplay = (row.groupName?.trim() || "").replace(/^group\s+/i, "G");
  const accountDisplay = row.accountName ? formatAccountName(row.accountName) : "";
  const groupAccountDisplay = [groupDisplay, accountDisplay].filter(Boolean).join(" - ") || "—";
  const positionDisplay = row.position_title ? formatPosition(row.position_title) : null;
  const locationDisplay = row.storeLocation ? formatStoreName(row.storeLocation) : null;
  const agingColors = getAgingColorClasses(row.agingDays);
  const agingLabel =
    row.agingDays !== null && row.agingDays !== undefined
      ? `${row.agingDays}d`
      : row.agingBucket === "advance"
        ? "Advance"
        : null;
  const rowHcTotal = row.hcTotal ?? row.headcount ?? 1;
  const assignedDetails = row.assignedStoreDetails ?? [];
  const assignedCount = assignedDetails.length || row.assignedStores?.length || 0;
  const storeIdx = assignedDetails.findIndex(
    (d) =>
      (row.vcode && d.vcode && d.vcode.toUpperCase() === row.vcode.toUpperCase()) ||
      (row.storeName && d.storeName && d.storeName.toLowerCase() === row.storeName.toLowerCase())
  );
  const rovingSlotShare =
    row.slotShare ??
    (isRoving && assignedCount > 1
      ? computeAnchorHcShare(storeIdx >= 0 ? storeIdx + 1 : 2, assignedCount)
      : null);
  const hcDisplay =
    isRoving && (storeBadge.extraStoresCount > 0 || status === "pipeline")
      ? 1
      : isRoving && rovingSlotShare != null
        ? rovingSlotShare
        : rowHcTotal;
  const rawRemarks = (
    (status === "failed_backout" ? row.dropoutReason : null) ||
    row.remarks ||
    row.opsRemarks ||
    row.recruitmentRemarks ||
    row.hrRemarks ||
    row.closureReason ||
    ""
  ).trim();
  const remarksDisplay =
    !rawRemarks || /^[-—–]+$/.test(rawRemarks) || /^(n\/a|na|none)$/i.test(rawRemarks)
      ? ""
      : rawRemarks;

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
      className="group relative flex flex-col justify-between overflow-hidden rounded-xl border border-border-default bg-surface-base p-3 text-left shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-brand-primary hover:shadow-md cursor-pointer focus:outline-none focus:ring-2 focus:ring-brand-primary border-l-4 border-l-sky-500 max-w-full"
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-text-primary">
                {codeDisplay}
              </span>
              {row.cgCode && row.vcode && row.cgCode !== row.vcode && codeDisplay !== row.vcode && (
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
            <div
              className="flex items-center gap-1.5 mt-0.5 min-w-0"
              title={storeBadge.extraStoresCount > 0 ? formattedStoresTooltip : undefined}
            >
              <h4 className="text-sm font-bold text-text-primary truncate group-hover:text-brand-primary transition-colors">
                {cleanStoreName}
              </h4>
              {storeBadge.extraStoresCount > 0 && (
                <span className="inline-flex items-center px-1.5 py-0.2 rounded-full text-[10px] font-semibold bg-surface-muted text-text-secondary border border-border-default shrink-0">
                  +{storeBadge.extraStoresCount} {storeBadge.extraStoresCount === 1 ? "store" : "stores"}
                </span>
              )}
            </div>
            {status === "open" && locationDisplay && (
              <p className="text-[11px] text-text-muted truncate" title={locationDisplay}>
                {locationDisplay}
              </p>
            )}
          </div>

          {status === "open" && onAddApplicant && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onAddApplicant(row);
              }}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-brand-200 bg-brand-50 text-brand-700 transition hover:bg-brand-100 dark:border-brand-800 dark:bg-brand-950/60 dark:text-brand-300 dark:hover:bg-brand-900"
              title={`Add applicant for ${codeDisplay}`}
              aria-label={`Add applicant for ${codeDisplay}`}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {status === "pipeline" && (onAdvancePipeline || (onMarkHired && isOnBoardStatus(row))) && (
            <div className="flex items-center gap-1 shrink-0">
              {onAdvancePipeline && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onAdvancePipeline(row);
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border-default bg-surface-muted text-text-primary transition hover:bg-surface-hover"
                  title={`Update pipeline stage for ${row.applicantName || codeDisplay}`}
                  aria-label={`Update pipeline stage for ${row.applicantName || codeDisplay}`}
                >
                  <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
              {onMarkHired && isOnBoardStatus(row) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onMarkHired(row);
                  }}
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-brand-200 bg-brand-50 text-brand-700 transition hover:bg-brand-100 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-400 dark:hover:bg-emerald-500/25"
                  title={`Approve placement / mark ${row.applicantName || codeDisplay} as hired`}
                  aria-label={`Approve placement / mark ${row.applicantName || codeDisplay} as hired`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {status === "closure" && onWithdrawClosure && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onWithdrawClosure(row);
              }}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-border-default bg-surface-muted text-text-secondary transition hover:bg-surface-hover"
              title={`Withdraw closure request for ${codeDisplay}`}
              aria-label={`Withdraw closure request for ${codeDisplay}`}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {status === "open" && (positionDisplay || agingLabel) && (
          <div className="mt-1 flex items-center justify-between gap-2">
            {positionDisplay ? (
              <p className="text-xs text-text-secondary truncate" title={positionDisplay}>
                {positionDisplay}
              </p>
            ) : (
              <span />
            )}
            {agingLabel && (
              <span
                className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-[10px] font-semibold border tabular-nums ${agingColors.badge}`}
                title="Vacancy Aging"
              >
                {agingLabel}
              </span>
            )}
          </div>
        )}

        {applicantDisplay && (
          <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-muted/50 px-2 py-1 text-xs text-text-secondary">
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
          <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-border-subtle bg-surface-muted/30 px-2 py-1 text-xs text-text-secondary" title={remarksDisplay}>
            <svg
              className="h-4 w-4 shrink-0 rotate-180 text-text-secondary"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M18 6L6 18m6-8H6" />
            </svg>
            <span className="line-clamp-2 italic font-medium leading-snug">
              &ldquo;{remarksDisplay}&rdquo;
            </span>
          </div>
        )}

        <div className="mt-2.5 pt-2 border-t border-border-subtle flex items-center justify-between gap-2 text-xs text-text-secondary">
          <span
            className="inline-flex max-w-[75%] items-center px-2 py-0.5 rounded text-[11px] font-medium bg-surface-muted text-text-secondary border border-border-default truncate"
            title={footerBadgeText || groupAccountDisplay}
          >
            {footerBadgeText || groupAccountDisplay}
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
                : `HC: ${hcDisplay}`}
          </span>
        </div>
      </div>
    </div>
  );
}