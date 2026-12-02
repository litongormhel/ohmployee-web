"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ScopeDropdown } from "@/components/shared/ScopeDropdown";
import { SegmentedTabs, type TabItem } from "@/components/shared/SegmentedTabs";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import {
  useDashboardAgingVacancies,
  useDashboardStoreAging,
  useDashboardWorkforceDynamics,
} from "@/lib/queries/dashboard";
import { ExecutiveTriageDeck } from "./ExecutiveTriageDeck";
import { ExecutiveHeroCard } from "./ExecutiveHeroCard";
import { ExecutiveOverviewTab, type OverviewSubTabKey } from "./ExecutiveOverviewTab";
import { ExecutiveGovernanceTab } from "./ExecutiveGovernanceTab";
import type { DataTeamSharedProps } from "./types";

type ExecutiveMainTab = "overview" | "governance";

export interface DataTeamExecutiveDashboardProps extends DataTeamSharedProps {
  variant: "super_admin" | "head_admin";
}

export function DataTeamExecutiveDashboard({
  variant,
  currentUser,
  selectedGroupScope,
  scopeOptions,
  onScopeChange,
  activeActivityScope,
  selectedGroupAccountNames,
  metrics,
  analytics,
  isMetricsLoading,
  displayedGroupRows,
  isGroupKpiLoading,
  requestCounts,
  totalReconciledApprovals,
  slaBreachesData,
  isSlaBreachesLoading,
  understaffedStoresData,
  isUnderstaffedStoresLoading,
}: DataTeamExecutiveDashboardProps) {
  const isSuperAdmin = variant === "super_admin";
  const [activeMainTab, setActiveMainTab] = useState<ExecutiveMainTab>("overview");
  const [activeOverviewSubTab, setActiveOverviewSubTab] =
    useState<OverviewSubTabKey>("matrix");

  const { data: storeAgingData, isLoading: isStoreAgingLoading } =
    useDashboardStoreAging(selectedGroupAccountNames, 5);
  const { data: agingVacanciesData } =
    useDashboardAgingVacancies(selectedGroupAccountNames);
  const { data: workforceDynamics } =
    useDashboardWorkforceDynamics(selectedGroupAccountNames);

  const activeSlaBreaches = metrics?.activeSlaBreaches ?? 0;
  const understaffedStoresCount = metrics?.understaffedStores ?? 0;
  const totalOpenVacancies = metrics?.totalOpenVacancies ?? 0;
  const totalHrEmplocPending = metrics?.totalHrEmplocPending ?? 0;
  const totalActivePlantilla = metrics?.totalActivePlantilla ?? 0;
  const ghostEmployeeCount = metrics?.ghostEmployeeCount ?? 0;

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

  const aging90PlusCount = useMemo(
    () => (agingVacanciesData ?? []).filter((v) => v.daysOpen >= 90).length,
    [agingVacanciesData]
  );

  const mainTabs: TabItem<ExecutiveMainTab>[] = useMemo(
    () => [
      { key: "overview", label: "Enterprise Overview" },
      {
        key: "governance",
        label: isSuperAdmin ? "Governance & Security" : "Executive Approvals",
        count: totalReconciledApprovals + ghostEmployeeCount,
      },
    ],
    [isSuperAdmin, totalReconciledApprovals, ghostEmployeeCount]
  );

  const handleInspectSla = () => {
    setActiveMainTab("overview");
    setActiveOverviewSubTab("breaches");
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Executive Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Executive Workspace"}</span>
            <span>•</span>
            <span className="text-brand-500">
              {isSuperAdmin ? "Global Access" : "Data Team Governance"}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              Command Center
            </h1>
            <StatusBadge
              variant={isSuperAdmin ? "info" : "neutral"}
              text={isSuperAdmin ? "SUPER ADMIN" : "HEAD ADMIN"}
            />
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

      {/* Priority Triage Deck */}
      <ExecutiveTriageDeck
        ghostEmployeeCount={ghostEmployeeCount}
        totalReconciledApprovals={totalReconciledApprovals}
        accountRequestCount={requestCounts?.account_requests ?? 0}
        activeSlaBreaches={activeSlaBreaches}
        aging90PlusCount={aging90PlusCount}
        onJumpToTab={setActiveMainTab}
        onInspectSla={handleInspectSla}
      />

      {/* Unified MFR Hero Card */}
      <ExecutiveHeroCard
        totalActivePlantilla={totalActivePlantilla}
        totalHrEmplocPending={totalHrEmplocPending}
        totalOpenVacancies={totalOpenVacancies}
        totalScopedDemand={totalScopedDemand}
        avgFillRatePct={avgFillRatePct}
        isStandby={isStandby}
        aging90PlusCount={aging90PlusCount}
        attritionRatePct={workforceDynamics?.attritionRatePct ?? 0}
        onLeaveCount={workforceDynamics?.onLeaveCount ?? 0}
        forDeactivationCount={workforceDynamics?.forDeactivationCount ?? 0}
        isLoading={isMetricsLoading}
      />

      {/* 2-Tab Executive Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          tabs={mainTabs}
          activeKey={activeMainTab}
          onChange={setActiveMainTab}
          ariaLabel="Executive dashboard sections"
        />
      </div>

      {/* Active Tab Body */}
      {activeMainTab === "overview" ? (
        <ExecutiveOverviewTab
          activeSubTab={activeOverviewSubTab}
          onSubTabChange={setActiveOverviewSubTab}
          displayedGroupRows={displayedGroupRows}
          isGroupKpiLoading={isGroupKpiLoading}
          activeSlaBreaches={activeSlaBreaches}
          understaffedStoresCount={understaffedStoresCount}
          slaBreachesData={slaBreachesData}
          isSlaBreachesLoading={isSlaBreachesLoading}
          understaffedStoresData={understaffedStoresData}
          isUnderstaffedStoresLoading={isUnderstaffedStoresLoading}
          storeAgingData={storeAgingData}
          isStoreAgingLoading={isStoreAgingLoading}
          workforceDynamics={workforceDynamics}
          aging90PlusCount={aging90PlusCount}
        />
      ) : (
        <ExecutiveGovernanceTab
          variant={variant}
          ghostEmployeeCount={ghostEmployeeCount}
          totalReconciledApprovals={totalReconciledApprovals}
          requestCounts={requestCounts}
          securityEventCount={metrics?.securityEventCount ?? 0}
        />
      )}

      {/* Full-Width Scoped Recent Activity Feed */}
      <RecentActivityFeed
        groupId={activeActivityScope.groupId}
        accountId={activeActivityScope.accountId}
        isSuperAdmin={isSuperAdmin}
      />

      {/* Security & Audit Telemetry Footer */}
      <footer className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-subtle bg-surface-muted/50 px-4 py-2.5 text-xs text-text-muted">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-emerald-500" />
          <span className="font-medium text-text-primary">System healthy</span>
          <span>•</span>
          <span className="tabular-nums">
            <strong className="text-text-primary">{metrics?.securityEventCount ?? 0}</strong> access events today
          </span>
        </div>
        {isSuperAdmin && (
          <Link
            href="/more?tab=audit&open=audit_logs"
            className="font-medium text-brand-500 hover:underline inline-flex items-center gap-1"
          >
            <span>Audit logs</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        )}
      </footer>
    </div>
  );
}
