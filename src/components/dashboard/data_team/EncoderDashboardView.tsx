"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileSpreadsheet,
  FolderKanban,
  Layers,
  ShieldAlert,
  SlidersHorizontal,
  Users,
} from "lucide-react";

import { KpiCard } from "@/components/shared/KpiCard";
import { ScopeDropdown } from "@/components/shared/ScopeDropdown";
import { SegmentedTabs, type TabItem } from "@/components/shared/SegmentedTabs";
import { NeutralChip } from "@/components/shared/NeutralChip";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import { useDashboardAgingVacancies } from "@/lib/queries/dashboard";
import type { DataTeamSharedProps } from "./types";

type EncoderWatchTabKey = "aging" | "stores";

function agingBadgeVariant(daysOpen: number): "danger" | "warning" | "info" {
  if (daysOpen >= 90) return "danger";
  if (daysOpen >= 60) return "warning";
  return "info";
}

export function EncoderDashboardView({
  currentUser,
  selectedGroupScope,
  scopeOptions,
  onScopeChange,
  activeActivityScope,
  selectedGroupAccountNames,
  metrics,
  analytics,
  requestCounts,
  understaffedStoresData,
  isUnderstaffedStoresLoading,
}: DataTeamSharedProps) {
  const router = useRouter();
  const [watchTab, setWatchTab] = useState<EncoderWatchTabKey>("aging");

  const { data: agingVacanciesData, isLoading: isAgingLoading } =
    useDashboardAgingVacancies(selectedGroupAccountNames);

  const totalActivePlantilla = metrics?.totalActivePlantilla ?? 0;
  const totalOpenVacancies = metrics?.totalOpenVacancies ?? 0;
  const unassignedVacancies = metrics?.unassignedVacancies ?? 0;
  const totalHrEmplocPending = metrics?.totalHrEmplocPending ?? 0;
  const ghostEmployeeCount = metrics?.ghostEmployeeCount ?? 0;
  const understaffedStoresCount = metrics?.understaffedStores ?? 0;

  const avgFillRateNum = analytics?.avgFillRate ?? 0;
  const totalScopedDemand =
    totalActivePlantilla + totalHrEmplocPending + totalOpenVacancies;
  const isStandby =
    totalScopedDemand === 0 &&
    totalActivePlantilla === 0 &&
    totalOpenVacancies === 0;
  const avgFillRatePct =
    totalScopedDemand > 0
      ? (totalActivePlantilla / totalScopedDemand) * 100
      : avgFillRateNum > 1
      ? avgFillRateNum
      : avgFillRateNum * 100;

  const agingItems = useMemo(() => agingVacanciesData ?? [], [agingVacanciesData]);
  const aging30to59 = useMemo(
    () => agingItems.filter((v) => v.daysOpen >= 30 && v.daysOpen < 60).length,
    [agingItems]
  );
  const aging60to89 = useMemo(
    () => agingItems.filter((v) => v.daysOpen >= 60 && v.daysOpen < 90).length,
    [agingItems]
  );
  const aging90PlusCount = useMemo(
    () => agingItems.filter((v) => v.daysOpen >= 90).length,
    [agingItems]
  );

  const newStoresPending = requestCounts?.new_stores ?? 0;
  const masterDataPending =
    (requestCounts?.position_requests ?? 0) + (requestCounts?.headcount ?? 0);

  const assignedAccountCount = currentUser?.accountScope?.ids?.length ?? 0;
  const scopeSubtitle =
    currentUser?.accountScope?.mode === "scoped" && assignedAccountCount > 0
      ? `Assigned Scope • ${assignedAccountCount} ${
          assignedAccountCount === 1 ? "Account" : "Accounts"
        }`
      : "Plantilla Processing Scope";

  const watchTabs: TabItem<EncoderWatchTabKey>[] = useMemo(
    () => [
      { key: "aging", label: "Aging Vacancies (30+d)", count: agingItems.length },
      { key: "stores", label: "Under-Staffed Stores", count: understaffedStoresCount },
    ],
    [agingItems.length, understaffedStoresCount]
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Data Operations"}</span>
            <span>•</span>
            <span className="text-brand-500">{scopeSubtitle}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              Data Operations
            </h1>
            <StatusBadge variant="info" text="DATA ENCODER" />
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <ScopeDropdown
            label="Scope:"
            value={selectedGroupScope}
            options={scopeOptions}
            onChange={onScopeChange}
          />
        </div>
      </header>

      {/* Top 4 KPI Cards */}
      <section
        aria-label="Encoder Data Operations KPIs"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <KpiCard
          title="Active Plantilla"
          value={totalActivePlantilla}
          subtitle="Deployed active plantilla slots"
          badge={<StatusBadge variant="success" text="Master Roster" />}
          icon={Users}
          onClick={() => router.push("/plantilla")}
          footer={
            <div className="flex items-center justify-end text-xs pt-2 border-t border-border-subtle">
              <span className="text-brand-500 font-medium inline-flex items-center gap-0.5">
                Plantilla Directory <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </span>
            </div>
          }
        />

        <KpiCard
          title="Open Vacancies"
          value={totalOpenVacancies}
          subtitle="Unfilled store & roving slots"
          badge={<NeutralChip label={`${unassignedVacancies} unassigned to HRCO`} />}
          icon={Briefcase}
          onClick={() => router.push("/vacancy")}
          footer={
            <div className="flex items-center justify-end text-xs pt-2 border-t border-border-subtle">
              <span className="text-brand-500 font-medium inline-flex items-center gap-0.5">
                Vacancy Hub <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </span>
            </div>
          }
        />

        <KpiCard
          title="Headcount Quota"
          value={totalScopedDemand}
          subtitle="Total authorized slot baseline"
          badge={
            <StatusBadge
              variant={isStandby ? "neutral" : avgFillRatePct >= 95 ? "success" : "warning"}
              text={isStandby ? "Standby" : `${avgFillRatePct.toFixed(1)}% filled`}
            />
          }
          icon={Layers}
          onClick={() => router.push("/plantilla")}
          footer={
            <div className="flex items-center justify-end text-xs pt-2 border-t border-border-subtle">
              <span className="text-brand-500 font-medium inline-flex items-center gap-0.5">
                Inspect Quota <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </span>
            </div>
          }
        />

        <KpiCard
          title="90+d Aging Vacancies"
          value={aging90PlusCount}
          subtitle="Open requisitions past 90-day SLA"
          badge={
            <StatusBadge
              variant={aging90PlusCount > 0 ? "danger" : "success"}
              text={aging90PlusCount > 0 ? "SLA Risk" : "On Track"}
            />
          }
          icon={AlertTriangle}
          onClick={() => router.push("/vacancy")}
          footer={
            <div className="flex items-center justify-end text-xs pt-2 border-t border-border-subtle">
              <span className="text-brand-500 font-medium inline-flex items-center gap-0.5">
                Vacancy SLA Watch <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </span>
            </div>
          }
        />
      </section>

      {/* Main 12-Col Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 8 Columns: Data Team Workload + Vacancy SLA Watch */}
        <div className="space-y-6 lg:col-span-8">
          {/* Data Team Workload Cards */}
          <section aria-label="Data Team Workload">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <Link
                href="/approvals?tab=new_stores"
                className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <FolderKanban className="h-4 w-4 text-brand-500" aria-hidden="true" />
                    <StatusBadge
                      variant={newStoresPending > 0 ? "warning" : "success"}
                      text={`${newStoresPending} pending`}
                      className="tabular-nums"
                    />
                  </div>
                  <h2 className="mt-3 text-sm font-semibold text-text-primary">
                    VCODE Minting &amp; New Stores
                  </h2>
                  <p className="mt-1 text-xs text-text-muted">
                    Approved store openings &amp; VCode provisioning queue
                  </p>
                </div>
                <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
                  <span>Open New Stores</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </div>
              </Link>

              <Link
                href="/plantilla"
                className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <Database className="h-4 w-4 text-brand-500" aria-hidden="true" />
                    <StatusBadge variant="neutral" text="Slots" />
                  </div>
                  <h2 className="mt-3 text-sm font-semibold text-text-primary">
                    Plantilla Slot Management
                  </h2>
                  <p className="mt-1 text-xs text-text-muted tabular-nums">
                    {totalActivePlantilla} active · {totalOpenVacancies} open slots
                  </p>
                </div>
                <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
                  <span>Manage Plantilla</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </div>
              </Link>

              <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <ClipboardCheck className="h-4 w-4 text-brand-500" aria-hidden="true" />
                    <StatusBadge
                      variant={masterDataPending > 0 ? "info" : "success"}
                      text={`${masterDataPending} pending`}
                      className="tabular-nums"
                    />
                  </div>
                  <h2 className="mt-3 text-sm font-semibold text-text-primary">
                    Master-Data &amp; Positions
                  </h2>
                  <p className="mt-1 text-xs text-text-muted">
                    Standardize requested positions &amp; quota requests
                  </p>
                </div>
                <div className="mt-3 pt-2.5 border-t border-border-subtle flex items-center justify-between gap-2 text-xs font-semibold">
                  <Link
                    href="/approvals?tab=position_requests"
                    className="text-brand-500 hover:underline inline-flex items-center gap-1"
                  >
                    <span>Requests</span>
                    <ArrowRight className="h-3 w-3" aria-hidden="true" />
                  </Link>
                  <Link
                    href="/more?tab=data_control&subtab=operations&tool=account_positions"
                    className="text-text-secondary hover:text-text-primary"
                  >
                    Catalog →
                  </Link>
                </div>
              </div>
            </div>
          </section>

          {/* Vacancy Fulfillment SLA & Aging Watch */}
          <section
            aria-label="Vacancy Fulfillment SLA and Aging Watch"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4 sm:p-5">
              <div className="mb-3">
                <h2 className="text-base font-semibold text-text-primary">
                  Vacancy Fulfillment SLA &amp; Aging Watch
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Open requisitions aging 30+ days (Rule 4 &amp; Rule 5 DB-ordered) and under-staffed stores
                </p>
              </div>
              <SegmentedTabs
                tabs={watchTabs}
                activeKey={watchTab}
                onChange={setWatchTab}
                ariaLabel="Vacancy SLA watch views"
              />
            </div>

            {watchTab === "aging" ? (
              <div className="overflow-x-auto">
                {isAgingLoading ? (
                  <div className="p-8 text-center text-sm text-text-muted">
                    Loading aging vacancies...
                  </div>
                ) : agingItems.length === 0 ? (
                  <div className="flex flex-col items-center justify-center p-8 text-center">
                    <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
                    <p className="text-sm font-semibold text-text-primary">
                      Zero 30+d aging vacancies
                    </p>
                    <p className="text-xs text-text-muted mt-0.5">
                      All open vacancies in scope are under 30 days old
                    </p>
                  </div>
                ) : (
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-table-rule-section bg-table-header text-xs font-semibold uppercase tracking-wide text-text-secondary">
                        <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">VCode</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">Account</th>
                        <th className="py-2.5 px-3 whitespace-nowrap">HRCO</th>
                        <th className="py-2.5 px-3 text-center whitespace-nowrap">Days Open</th>
                        <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border-subtle">
                      {agingItems.slice(0, 20).map((item) => {
                        const isUnassigned = item.hrcoName === "Unassigned";
                        return (
                          <tr
                            key={`${item.vcode}-${item.accountName}`}
                            className="hover:bg-surface-hover transition-colors"
                          >
                            <td className="py-2.5 px-4 sm:px-5">
                              <span className="inline-flex items-center rounded-md border border-mono-pill-ring bg-mono-pill-surface px-2 py-0.5 font-mono text-xs font-semibold text-mono-pill-ink">
                                {item.vcode || "—"}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 font-medium text-text-primary text-xs sm:text-sm">
                              {item.accountName}
                            </td>
                            <td className="py-2.5 px-3 text-xs">
                              {isUnassigned ? (
                                <StatusBadge variant="warning" text="Unassigned" />
                              ) : (
                                <span className="text-text-secondary font-medium">
                                  {item.hrcoName}
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-center">
                              <StatusBadge
                                variant={agingBadgeVariant(item.daysOpen)}
                                text={`${item.daysOpen}d`}
                                className="tabular-nums"
                              />
                            </td>
                            <td className="py-2.5 px-4 sm:px-5 text-right">
                              <Link
                                href={`/vacancy?search=${encodeURIComponent(item.vcode)}`}
                                className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-card px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors"
                              >
                                Inspect →
                              </Link>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            ) : (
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
                    {understaffedStoresData.slice(0, 12).map((s) => (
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
                          Inspect →
                        </Link>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        </div>

        {/* Right 4 Columns: Data Hygiene & Batch Ingestion + Summary */}
        <div className="space-y-6 lg:col-span-4">
          <section
            aria-label="Data Hygiene and Batch Ingestion"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4">
              <h2 className="text-sm font-semibold text-text-primary">
                Data Hygiene &amp; Batch Ingestion
              </h2>
              <p className="text-xs text-text-muted">
                Spreadsheet imports, master-data tools, and anomaly resolution
              </p>
            </div>

            <div className="space-y-2.5 p-3 sm:p-4">
              <Link
                href="/more?tab=data_control&subtab=operations&tool=ghost_detection"
                className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <ShieldAlert
                    className={`h-4 w-4 shrink-0 mt-0.5 ${
                      ghostEmployeeCount > 0 ? "text-amber-500" : "text-emerald-500"
                    }`}
                    aria-hidden="true"
                  />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-text-primary tabular-nums truncate">
                      {ghostEmployeeCount} Ghost Employee Cases
                    </div>
                    <p className="text-xs text-text-muted truncate">
                      Reconcile MIKA &amp; Plantilla anomalies
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
              </Link>

              <Link
                href="/more?tab=data_control&subtab=batch_imports"
                className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <FileSpreadsheet className="h-4 w-4 shrink-0 mt-0.5 text-brand-500" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-text-primary truncate">
                      Batch Imports Hub
                    </div>
                    <p className="text-xs text-text-muted truncate">
                      Plantilla, Vacancy, HR Emploc &amp; MIKA XLSX
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
              </Link>

              <Link
                href="/more?tab=data_control&subtab=operations"
                className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted/50 p-3 transition-colors hover:bg-surface-hover"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  <SlidersHorizontal className="h-4 w-4 shrink-0 mt-0.5 text-brand-500" aria-hidden="true" />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-text-primary truncate">
                      Data Control Tools
                    </div>
                    <p className="text-xs text-text-muted truncate">
                      Account Positions, DOLE Wage &amp; Penalty Rates
                    </p>
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-text-muted" aria-hidden="true" />
              </Link>
            </div>
          </section>

          <section
            aria-label="Data Hygiene Summary"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4">
              <h2 className="text-sm font-semibold text-text-primary">
                Data Hygiene Summary
              </h2>
              <p className="text-xs text-text-muted">
                Active plantilla &amp; vacancy aging breakdown
              </p>
            </div>
            <div className="divide-y divide-border-subtle px-4 text-xs tabular-nums">
              <div className="flex items-center justify-between py-2.5">
                <span className="text-text-secondary">Active Records</span>
                <strong className="text-text-primary">{totalActivePlantilla}</strong>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-text-secondary">Unfilled Deficit</span>
                <strong className="text-rose-600 dark:text-rose-400">{totalOpenVacancies}</strong>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-text-secondary">Aging 30–59d</span>
                <strong className="text-text-primary">{aging30to59}</strong>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-text-secondary">Aging 60–89d</span>
                <strong className="text-amber-600 dark:text-amber-400">{aging60to89}</strong>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-text-secondary">Aging 90+d</span>
                <strong className="text-rose-600 dark:text-rose-400">{aging90PlusCount}</strong>
              </div>
            </div>
          </section>
        </div>
      </div>

      {/* Full-Width Scoped Recent Activity Feed */}
      <RecentActivityFeed
        groupId={activeActivityScope.groupId}
        accountId={activeActivityScope.accountId}
        isSuperAdmin={false}
      />
    </div>
  );
}
