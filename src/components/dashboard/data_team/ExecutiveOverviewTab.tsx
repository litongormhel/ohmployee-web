"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import {
  Activity,
  Building2,
  CheckCircle2,
  ExternalLink,
} from "lucide-react";
import { SegmentedTabs, type TabItem } from "@/components/shared/SegmentedTabs";
import { PercentageBar } from "@/components/shared/PercentageBar";
import { NeutralChip } from "@/components/shared/NeutralChip";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type {
  DashboardSlaBreachItem,
  DashboardStoreAgingItem,
  DashboardUnderstaffedStoreItem,
  DashboardWorkforceDynamics,
} from "@/lib/queries/dashboard";
import type { GroupSlaStatus, GroupWorkforceRow } from "./types";

export type OverviewSubTabKey = "matrix" | "breaches" | "stores";

export interface ExecutiveOverviewTabProps {
  activeSubTab: OverviewSubTabKey;
  onSubTabChange: (tab: OverviewSubTabKey) => void;
  displayedGroupRows: GroupWorkforceRow[];
  isGroupKpiLoading: boolean;
  activeSlaBreaches: number;
  understaffedStoresCount: number;
  slaBreachesData: DashboardSlaBreachItem[] | undefined;
  isSlaBreachesLoading: boolean;
  understaffedStoresData: DashboardUnderstaffedStoreItem[] | undefined;
  isUnderstaffedStoresLoading: boolean;
  storeAgingData: DashboardStoreAgingItem[] | undefined;
  isStoreAgingLoading: boolean;
  workforceDynamics: DashboardWorkforceDynamics | undefined;
  aging90PlusCount: number;
}

function statusBadgeVariant(status: GroupSlaStatus) {
  switch (status) {
    case "Healthy":
      return "success";
    case "At Risk":
      return "warning";
    case "Critical":
      return "danger";
    default:
      return "neutral";
  }
}

function storeAgingBadge(daysOpen: number): {
  variant: "danger" | "warning" | "success";
  label: string;
} {
  if (daysOpen >= 60) {
    return { variant: "danger", label: `Critical (${daysOpen}d)` };
  }
  if (daysOpen >= 30) {
    return { variant: "warning", label: `At Risk (${daysOpen}d)` };
  }
  return { variant: "success", label: `${daysOpen}d open` };
}

export function ExecutiveOverviewTab({
  activeSubTab,
  onSubTabChange,
  displayedGroupRows,
  isGroupKpiLoading,
  activeSlaBreaches,
  understaffedStoresCount,
  slaBreachesData,
  isSlaBreachesLoading,
  understaffedStoresData,
  isUnderstaffedStoresLoading,
  storeAgingData,
  isStoreAgingLoading,
  workforceDynamics,
  aging90PlusCount,
}: ExecutiveOverviewTabProps) {
  const [showAllGroups, setShowAllGroups] = useState(true);

  const matrixTabs: TabItem<OverviewSubTabKey>[] = useMemo(
    () => [
      { key: "matrix", label: "Group matrix" },
      { key: "breaches", label: "SLA breaches", count: activeSlaBreaches },
      { key: "stores", label: "Under-staffed stores", count: understaffedStoresCount },
    ],
    [activeSlaBreaches, understaffedStoresCount]
  );

  const visibleGroupRows = useMemo(() => {
    if (showAllGroups) return displayedGroupRows;
    return displayedGroupRows.filter((row) => row.isActiveGroup);
  }, [displayedGroupRows, showAllGroups]);

  const attritionRatePct = workforceDynamics?.attritionRatePct ?? 0;
  const onLeaveCount = workforceDynamics?.onLeaveCount ?? 0;
  const forDeactivationCount = workforceDynamics?.forDeactivationCount ?? 0;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
      {/* Left 8 Columns: Operations Summary & Gap Drilldown */}
      <div className="lg:col-span-8">
        <section
          aria-label="Operations Summary and Group Matrix"
          className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
        >
          <div className="border-b border-border-subtle p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  Operations Summary
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Group allocation matrix (ADR-001 MFR thresholds), aging SLA breaches, and under-staffed stores
                </p>
              </div>

              {activeSubTab === "matrix" && (
                <div
                  role="group"
                  aria-label="Group filter mode"
                  className="inline-flex items-center rounded-lg border border-border-default bg-surface-muted p-0.5 text-xs"
                >
                  <button
                    type="button"
                    onClick={() => setShowAllGroups(false)}
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors cursor-pointer ${
                      !showAllGroups
                        ? "bg-surface-card text-text-primary shadow-2xs"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    Active Groups
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowAllGroups(true)}
                    className={`rounded-md px-2.5 py-1 font-semibold transition-colors tabular-nums cursor-pointer ${
                      showAllGroups
                        ? "bg-surface-card text-text-primary shadow-2xs"
                        : "text-text-secondary hover:text-text-primary"
                    }`}
                  >
                    All ({displayedGroupRows.length})
                  </button>
                </div>
              )}
            </div>

            <SegmentedTabs
              tabs={matrixTabs}
              activeKey={activeSubTab}
              onChange={onSubTabChange}
              ariaLabel="Enterprise overview sub-views"
            />
          </div>

          {activeSubTab === "matrix" && (
            <div className="overflow-x-auto">
              {isGroupKpiLoading ? (
                <div className="p-8 text-center text-sm text-text-muted">
                  Loading workforce groups...
                </div>
              ) : visibleGroupRows.length === 0 ? (
                <div className="p-8 text-center text-sm text-text-secondary">
                  No organizational groups found in this filter.
                </div>
              ) : (
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-table-rule-section bg-table-header text-xs font-semibold uppercase tracking-wide text-text-secondary">
                      <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Group</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">REQ</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">ACT</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">VAC</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">PIP</th>
                      <th className="py-2.5 px-3 text-center whitespace-nowrap">HR</th>
                      <th className="py-2.5 px-4 text-center whitespace-nowrap">Fill rate (MFR)</th>
                      <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border-subtle">
                    {visibleGroupRows.map((row) => {
                      const isCritical = row.slaStatus === "Critical";
                      const vacNum = typeof row.vacancy === "number" ? row.vacancy : 0;

                      return (
                        <tr
                          key={row.groupName}
                          className={`transition-colors ${
                            isCritical
                              ? "bg-red-500/10 hover:bg-red-500/15 border-l-4 border-l-red-500"
                              : "hover:bg-surface-hover"
                          }`}
                        >
                          <td className="py-2.5 px-4 sm:px-5">
                            <div className="font-semibold text-text-primary text-sm">
                              {row.groupName}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-center font-medium tabular-nums text-sm text-text-secondary">
                            {row.required}
                          </td>
                          <td className="py-2.5 px-3 text-center font-medium tabular-nums text-sm text-text-primary">
                            {row.plantilla}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-center font-semibold tabular-nums text-sm ${
                              vacNum > 0 ? "text-rose-600 dark:text-rose-400" : "text-text-secondary"
                            }`}
                          >
                            {row.vacancy}
                          </td>
                          <td className="py-2.5 px-3 text-center font-medium tabular-nums text-text-secondary text-sm">
                            {row.pip}
                          </td>
                          <td className="py-2.5 px-3 text-center font-medium tabular-nums text-text-secondary text-sm">
                            {row.hr}
                          </td>
                          <td className="py-2.5 px-4 text-center">
                            {row.fillRatePct !== null ? (
                              <div className="flex items-center justify-center gap-2">
                                <div className="w-16">
                                  <PercentageBar
                                    percent={row.fillRatePct}
                                    scale="mfr"
                                    heightClass="h-1.5"
                                  />
                                </div>
                                <span className="font-semibold tabular-nums text-sm">
                                  {row.fillRatePct.toFixed(1)}%
                                </span>
                              </div>
                            ) : (
                              <div className="flex items-center justify-center gap-2">
                                <div className="w-16 h-1.5 rounded-full bg-surface-muted" />
                                <span className="font-semibold tabular-nums text-sm text-text-muted">
                                  —
                                </span>
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 sm:px-5 text-right">
                            <StatusBadge
                              variant={statusBadgeVariant(row.slaStatus)}
                              text={row.slaStatus}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {activeSubTab === "breaches" && (
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-muted/60 px-4 py-2.5 sm:px-5 text-xs">
                <div className="flex items-center gap-3">
                  <span className="font-semibold text-text-primary">
                    Live SLA Breach Records:
                  </span>
                  <span className="text-text-secondary tabular-nums">
                    • {activeSlaBreaches} Logged Breaches
                  </span>
                </div>
                {activeSlaBreaches > 0 && (
                  <Link
                    href="/cencom"
                    className="font-semibold text-brand-500 hover:underline cursor-pointer"
                  >
                    Open CENCOM Triage Console →
                  </Link>
                )}
              </div>
              <div className="overflow-x-auto">
                {isSlaBreachesLoading ? (
                  <div className="p-8 text-center text-sm text-text-muted">
                    Loading SLA breach records...
                  </div>
                ) : !slaBreachesData || slaBreachesData.length === 0 ? (
                  <div className="flex flex-col items-center justify-center p-8 text-center">
                    <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
                    <p className="text-sm font-semibold text-text-primary">
                      No active SLA breaches
                    </p>
                    <p className="text-xs text-text-muted mt-0.5">
                      All stores and movements comply with target SLAs
                    </p>
                  </div>
                ) : (
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-table-rule-section bg-table-header text-xs font-semibold uppercase tracking-wide text-text-secondary">
                        <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Breach lane / account</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Category</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Scope owner</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">Aging</th>
                        <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {slaBreachesData.map((b) => (
                        <tr key={b.id} className="hover:bg-surface-hover transition-colors">
                          <td className="py-2.5 px-4 sm:px-5">
                            <div className="font-semibold text-text-primary text-sm">
                              {b.storeName}
                            </div>
                            <div className="text-xs text-text-muted">{b.group}</div>
                          </td>
                          <td className="py-2.5 px-3">
                            <NeutralChip label={b.category} />
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="text-xs font-medium text-text-secondary">
                              {b.owner}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 text-center font-semibold tabular-nums text-sm">
                            {b.aging}
                          </td>
                          <td className="py-2.5 px-4 sm:px-5 text-right">
                            <Link
                              href={b.actionHref}
                              className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-card px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors"
                            >
                              <span>{b.actionLabel}</span>
                              <ExternalLink className="h-3 w-3 text-text-muted" aria-hidden="true" />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {activeSubTab === "stores" && (
            <div className="p-4 sm:p-5">
              {isUnderstaffedStoresLoading ? (
                <div className="p-8 text-center text-sm text-text-muted">
                  Loading understaffed stores...
                </div>
              ) : !understaffedStoresData || understaffedStoresData.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 text-center">
                  <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
                  <p className="text-sm font-semibold text-text-primary">
                    All stores adequately staffed
                  </p>
                  <p className="text-xs text-text-muted mt-0.5">
                    Zero open vacancies across all active store units
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
                  {understaffedStoresData.map((s) => (
                    <div
                      key={s.id}
                      className="flex items-center justify-between rounded-xl border border-border-default bg-surface-muted/40 p-3.5 hover:border-border-strong transition-colors"
                    >
                      <div className="min-w-0 pr-2">
                        <div className="font-semibold text-text-primary text-sm truncate">
                          {s.storeName}
                        </div>
                        <div className="mt-0.5 text-xs text-text-secondary tabular-nums">
                          {s.group} • Open Vacancies:{" "}
                          <strong className="text-text-primary">{s.openVacancies}</strong>
                        </div>
                        <div className="mt-1 text-xs text-text-muted truncate">
                          HRCO: {s.assignedHrco}
                        </div>
                      </div>
                      <Link
                        href="/vacancy"
                        className="shrink-0 rounded-lg border border-border-default bg-surface-card px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors"
                      >
                        Fill Slot →
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      </div>

      {/* Right 4 Columns: Critical Store Deficits & Workforce Dynamics */}
      <div className="space-y-6 lg:col-span-4">
        {/* Card A: Critical Store Deficits (Top 5) */}
        <section
          aria-label="Critical Store Deficits"
          className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
        >
          <div className="flex items-center justify-between border-b border-border-subtle p-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
                <Building2 className="h-4 w-4" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-primary leading-tight">
                  Critical Store Deficits
                </h3>
                <p className="text-xs text-text-muted">Oldest open store vacancies (v_dashboard_store_aging)</p>
              </div>
            </div>
            {storeAgingData && storeAgingData.length > 0 && (
              <NeutralChip label={`Top ${storeAgingData.length}`} size="sm" />
            )}
          </div>

          <div className="p-3 sm:p-4">
            {isStoreAgingLoading ? (
              <div className="py-6 text-center text-xs text-text-muted animate-pulse">
                Loading store aging deficits...
              </div>
            ) : !storeAgingData || storeAgingData.length === 0 ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-status-success-border bg-status-success-bg p-3 text-xs font-semibold text-status-success-text">
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>Zero aging store deficits in current scope</span>
              </div>
            ) : (
              <ul className="space-y-2">
                {storeAgingData.map((item) => {
                  const badge = storeAgingBadge(item.daysOpen);
                  return (
                    <li
                      key={item.store}
                      className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted/50 px-3 py-2.5"
                    >
                      <span className="truncate text-xs sm:text-sm font-semibold text-text-primary">
                        {item.store}
                      </span>
                      <StatusBadge
                        variant={badge.variant}
                        text={badge.label}
                        className="shrink-0 tabular-nums"
                      />
                    </li>
                  );
                })}
              </ul>
            )}

            <div className="mt-3 pt-3 border-t border-border-subtle flex justify-end">
              <Link
                href="/vacancy"
                className="text-xs font-semibold text-brand-500 hover:underline"
              >
                View all vacancies →
              </Link>
            </div>
          </div>
        </section>

        {/* Card B: Workforce Dynamics & Pressure */}
        <section
          aria-label="Workforce Dynamics and Pressure"
          className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
        >
          <div className="flex items-center gap-2.5 border-b border-border-subtle p-4">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-text-primary leading-tight">
                Workforce Dynamics &amp; Pressure
              </h3>
              <p className="text-xs text-text-muted">Turnover, leaves, pending deactivations, and 90+d aging</p>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 p-4">
            <Link
              href="/reports"
              className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="text-[11px] font-medium text-text-muted">Attrition %</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  attritionRatePct > 5 ? "text-amber-600 dark:text-amber-400" : "text-text-primary"
                }`}
              >
                {attritionRatePct.toFixed(1)}%
              </div>
            </Link>

            <Link
              href="/plantilla?status=On-Leave"
              className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="text-[11px] font-medium text-text-muted">On Leave</div>
              <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
                {onLeaveCount}
              </div>
            </Link>

            <Link
              href="/plantilla?tab=deactivation"
              className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="text-[11px] font-medium text-text-muted">For Deac</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  forDeactivationCount > 0 ? "text-rose-600 dark:text-rose-400" : "text-text-primary"
                }`}
              >
                {forDeactivationCount}
              </div>
            </Link>

            <Link
              href="/vacancy"
              className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="text-[11px] font-medium text-text-muted">90+d Vacant</div>
              <div
                className={`mt-1 text-xl font-bold tabular-nums ${
                  aging90PlusCount > 0 ? "text-rose-600 dark:text-rose-400" : "text-text-primary"
                }`}
              >
                {aging90PlusCount}
              </div>
            </Link>
          </div>
        </section>
      </div>
    </div>
  );
}
