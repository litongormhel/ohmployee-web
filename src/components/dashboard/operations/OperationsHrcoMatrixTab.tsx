"use client";

import { useMemo } from "react";
import { ArrowRight, CheckCircle2, ContactRound, UserCheck } from "lucide-react";
import { PercentageBar } from "@/components/shared/PercentageBar";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { DashboardHrcoBreakdownItem } from "@/lib/queries/dashboard";

export type HrcoFilterKey = "all" | "at_risk" | "unassigned";

export interface OperationsHrcoMatrixTabProps {
  isHrco: boolean;
  rows: DashboardHrcoBreakdownItem[];
  isLoading: boolean;
  filter: HrcoFilterKey;
  onFilterChange: (filter: HrcoFilterKey) => void;
  onSelectHrco: (item: DashboardHrcoBreakdownItem) => void;
  onViewAll: () => void;
}

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function OperationsHrcoMatrixTab({
  isHrco,
  rows,
  isLoading,
  filter,
  onFilterChange,
  onSelectHrco,
  onViewAll,
}: OperationsHrcoMatrixTabProps) {
  const atRiskCount = useMemo(
    () => rows.filter((r) => r.vacant > 0 && r.mfrPct < 95).length,
    [rows]
  );

  const unassignedCount = useMemo(
    () =>
      rows
        .filter((r) => r.hrco.toLowerCase() === "unassigned" && r.vacant > 0)
        .reduce((acc, r) => acc + r.vacant, 0),
    [rows]
  );

  const filteredRows = useMemo(() => {
    if (filter === "at_risk") {
      return rows.filter((r) => r.vacant > 0 && r.mfrPct < 95);
    }
    if (filter === "unassigned") {
      return rows.filter(
        (r) => r.hrco.toLowerCase() === "unassigned" && r.vacant > 0
      );
    }
    return rows;
  }, [rows, filter]);

  const HeaderIcon = isHrco ? UserCheck : ContactRound;

  return (
    <section
      aria-label={isHrco ? "My Requisition Queue" : "Vacancy per HR Coordinator"}
      className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
    >
      {/* Header + Filter Chips */}
      <div className="border-b border-border-subtle p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
              <HeaderIcon className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                {isHrco ? "My Requisition Queue" : "Vacancy per HR Coordinator"}
              </h2>
              <p className="text-xs text-text-muted">
                Open vacancy backlog, active coverage, and MFR per coordinator (ADR-001 Rule 7)
              </p>
            </div>
          </div>

          {rows.length > 0 && (
            <button
              type="button"
              onClick={onViewAll}
              className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-muted/50 px-3 py-1.5 text-xs font-semibold text-text-primary transition-colors hover:bg-surface-hover cursor-pointer"
            >
              <span>View All ({rows.length})</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onFilterChange("all")}
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold transition-colors tabular-nums cursor-pointer ${
              filter === "all"
                ? "border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-950/40 dark:text-brand-300"
                : "border-border-default bg-surface-muted/50 text-text-secondary hover:bg-surface-hover"
            }`}
          >
            All ({rows.length})
          </button>

          <button
            type="button"
            onClick={() => onFilterChange("at_risk")}
            className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold transition-colors tabular-nums cursor-pointer ${
              filter === "at_risk"
                ? "border-amber-500 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                : "border-border-default bg-surface-muted/50 text-text-secondary hover:bg-surface-hover"
            }`}
          >
            At Risk ({atRiskCount})
          </button>

          {(!isHrco || unassignedCount > 0) && (
            <button
              type="button"
              onClick={() => onFilterChange("unassigned")}
              className={`inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold transition-colors tabular-nums cursor-pointer ${
                filter === "unassigned"
                  ? "border-red-500 bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300"
                  : "border-border-default bg-surface-muted/50 text-text-secondary hover:bg-surface-hover"
              }`}
            >
              Unassigned ({unassignedCount})
            </button>
          )}
        </div>
      </div>

      {/* Rows */}
      <div className="divide-y divide-border-subtle">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-text-muted">
            Loading HRCO breakdown...
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center p-8 text-center">
            <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
            <p className="text-sm font-semibold text-text-primary">
              No active HRCO vacancies in this scope
            </p>
            <p className="mt-0.5 text-xs text-text-muted">
              {filter === "all"
                ? "Standby scope: 0 required HC or all vacancies staffed."
                : "No coordinators match the active filter."}
            </p>
          </div>
        ) : (
          filteredRows.slice(0, 10).map((row) => {
            const isUnassigned =
              row.hrco.toLowerCase() === "unassigned" && row.vacant > 0;

            if (isUnassigned) {
              return (
                <button
                  key={row.hrco}
                  type="button"
                  onClick={() => onSelectHrco(row)}
                  className="flex w-full items-center justify-between gap-4 border-l-4 border-l-red-500 bg-red-500/10 px-4 py-3.5 text-left transition-colors hover:bg-red-500/15 cursor-pointer sm:px-5"
                >
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-red-700 dark:text-red-300">
                      Unassigned Vacancies
                    </div>
                    <div className="mt-0.5 text-xs text-text-secondary tabular-nums">
                      {row.vacant} orphan requisition{row.vacant === 1 ? "" : "s"} without coordinator
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge
                      variant="danger"
                      text={`VACANT: ${row.vacant}`}
                      className="tabular-nums"
                    />
                    <StatusBadge variant="danger" text="0% MFR" />
                  </div>
                </button>
              );
            }

            const badgeVariant =
              row.mfrPct >= 100 ? "success" : row.mfrPct >= 95 ? "warning" : "danger";

            return (
              <button
                key={row.hrco}
                type="button"
                onClick={() => onSelectHrco(row)}
                className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left transition-colors hover:bg-surface-hover cursor-pointer sm:px-5"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-bold text-text-primary">
                    {getInitials(row.hrco)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-text-primary">
                        {row.hrco}
                      </span>
                      <span className="text-xs text-text-muted tabular-nums hidden sm:inline">
                        {row.active}/{row.required} filled
                      </span>
                    </div>
                    <div className="mt-1.5 max-w-xs">
                      <PercentageBar
                        percent={row.mfrPct}
                        scale="mfr"
                        heightClass="h-1.5"
                      />
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <StatusBadge
                    variant={row.vacant > 0 ? "neutral" : "success"}
                    text={`VACANT: ${row.vacant}`}
                    className="tabular-nums"
                  />
                  <StatusBadge
                    variant={badgeVariant}
                    text={`${row.mfrPct.toFixed(0)}%`}
                    className="tabular-nums"
                  />
                </div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
