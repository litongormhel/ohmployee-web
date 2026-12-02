"use client";

import { useState, useMemo } from "react";
import Link from "next/link";
import { Building2, Clock, ContactRound, Users } from "lucide-react";

import { ScopeDropdown } from "@/components/shared/ScopeDropdown";
import { SegmentedTabs, type TabItem } from "@/components/shared/SegmentedTabs";
import { Modal } from "@/components/shared/Modal";
import { PercentageBar } from "@/components/shared/PercentageBar";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import {
  useDashboardAccountMfrBreakdown,
  useDashboardAgingVacancies,
  useDashboardApplicantFunnel,
  useDashboardHrcoBreakdown,
  useDashboardHrEmplocSummary,
  useDashboardStoreAging,
  useDashboardWorkforceDynamics,
  type DashboardHrcoBreakdownItem,
} from "@/lib/queries/dashboard";
import { AppRole, canViewCencom, canViewHrEmploc, normalizeRole } from "@/lib/rbac";
import type { DataTeamSharedProps } from "@/components/dashboard/data_team/types";
import { OperationsTriageDeck } from "./OperationsTriageDeck";
import { OperationsHeroCard } from "./OperationsHeroCard";
import { OperationsHrcoMatrixTab, type HrcoFilterKey } from "./OperationsHrcoMatrixTab";
import { OperationsSlaAgingTab } from "./OperationsSlaAgingTab";
import { OperationsTrendTab } from "./OperationsTrendTab";

type OpsTabKey = "hrco" | "aging" | "trend";

function getRoleBadgeMeta(role: AppRole | null): { label: string; isHrco: boolean } {
  switch (role) {
    case AppRole.OM:
      return { label: "OPS MANAGER", isHrco: false };
    case AppRole.TL:
      return { label: "TEAM LEAD", isHrco: false };
    case AppRole.ATL:
      return { label: "ASST TEAM LEAD", isHrco: false };
    case AppRole.HRCO:
      return { label: "HR COORDINATOR", isHrco: true };
    default:
      return { label: "OPERATIONS", isHrco: false };
  }
}

export function OperationsDashboardView({
  currentUser,
  selectedGroupScope,
  scopeOptions,
  onScopeChange,
  activeActivityScope,
  selectedGroupAccountNames,
  metrics,
  isMetricsLoading,
}: DataTeamSharedProps) {
  const role = normalizeRole(currentUser?.roleKey ?? currentUser?.roleName);
  const { label: roleBadgeLabel, isHrco } = getRoleBadgeMeta(role);
  const allowCencom = canViewCencom(currentUser);
  const allowHrEmploc = canViewHrEmploc(currentUser);

  const [activeTab, setActiveTab] = useState<OpsTabKey>("hrco");
  const [hrcoFilter, setHrcoFilter] = useState<HrcoFilterKey>("all");
  const [selectedHrco, setSelectedHrco] = useState<DashboardHrcoBreakdownItem | null>(null);
  const [showAllHrcoModal, setShowAllHrcoModal] = useState(false);
  const [showAllAgingModal, setShowAllAgingModal] = useState(false);
  const [showCriticalStoresModal, setShowCriticalStoresModal] = useState(false);

  const { data: hrcoData, isLoading: isHrcoLoading } = useDashboardHrcoBreakdown(true);
  const { data: accountMfrData } = useDashboardAccountMfrBreakdown(
    selectedGroupAccountNames,
    true
  );
  const { data: storeAgingData, isLoading: isStoreAgingLoading } =
    useDashboardStoreAging(selectedGroupAccountNames, 50);
  const { data: agingVacanciesData } =
    useDashboardAgingVacancies(selectedGroupAccountNames);
  const { data: workforceDynamics } =
    useDashboardWorkforceDynamics(selectedGroupAccountNames);
  const { data: applicantFunnel } = useDashboardApplicantFunnel(true);
  const { data: hrEmplocSummary } = useDashboardHrEmplocSummary(
    activeActivityScope,
    allowHrEmploc
  );

  const hrcoRows = useMemo(() => hrcoData ?? [], [hrcoData]);
  const accountMfrRows = useMemo(() => accountMfrData ?? [], [accountMfrData]);
  const storeAgingRows = useMemo(() => storeAgingData ?? [], [storeAgingData]);
  const agingVacancies = useMemo(() => agingVacanciesData ?? [], [agingVacanciesData]);

  const unassignedVacant = useMemo(
    () =>
      hrcoRows
        .filter((r) => r.hrco.toLowerCase() === "unassigned")
        .reduce((acc, r) => acc + r.vacant, 0),
    [hrcoRows]
  );

  const criticalStoresCount = useMemo(
    () => accountMfrRows.filter((a) => a.mfrPct < 95).length,
    [accountMfrRows]
  );

  const belowTargetStores = useMemo(
    () => accountMfrRows.filter((a) => a.mfrPct < 100),
    [accountMfrRows]
  );

  const actual = metrics?.totalActivePlantilla ?? 0;
  const pipeline = metrics?.totalHrEmplocPending ?? 0;
  const vacant = metrics?.totalOpenVacancies ?? 0;
  const required = actual + pipeline + vacant;
  const isStandby = actual === 0 && pipeline === 0 && vacant === 0;
  const mfrPct = required > 0 ? (actual / required) * 100 : 0;

  const slaRiskCount = agingVacancies.length;
  const onLeaveCount = workforceDynamics?.onLeaveCount ?? 0;
  const correctionCount = hrEmplocSummary?.correction ?? 0;
  const endorsedCount = applicantFunnel?.endorsedToOps ?? 0;

  const assignedCount = accountMfrRows.length || (currentUser?.accountScope?.ids?.length ?? 0);
  const scopeLabel =
    assignedCount > 0
      ? `Assigned Scope • ${assignedCount} ${assignedCount === 1 ? "Account" : "Accounts"}`
      : "Operations Scope";

  const opsTabs: TabItem<OpsTabKey>[] = useMemo(
    () => [
      { key: "hrco", label: isHrco ? "My Requisition Queue" : "HRCO Matrix" },
      { key: "aging", label: "SLA Aging", count: storeAgingRows.length },
      { key: "trend", label: "7-Day Trend" },
    ],
    [isHrco, storeAgingRows.length]
  );

  const handleJumpToHrcoUnassigned = () => {
    setActiveTab("hrco");
    setHrcoFilter("unassigned");
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Operations"}</span>
            <span>•</span>
            <span className="text-brand-500">{scopeLabel}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              {isHrco ? "HRCO Workspace" : "Operations Command Center"}
            </h1>
            {isHrco ? (
              <StatusBadge variant="info" text={roleBadgeLabel} />
            ) : (
              <span className="inline-flex items-center rounded-md border border-teal-200 bg-teal-50 px-2.5 py-0.5 text-xs font-semibold tracking-tight text-teal-700 dark:border-teal-800 dark:bg-teal-950/40 dark:text-teal-300">
                {roleBadgeLabel}
              </span>
            )}
          </div>
        </div>

        {!isHrco && allowCencom && (
          <div className="flex items-center gap-2.5">
            <ScopeDropdown
              label="Scope:"
              value={selectedGroupScope}
              options={scopeOptions}
              onChange={onScopeChange}
            />
          </div>
        )}
      </header>

      {/* Priority Triage Deck */}
      <OperationsTriageDeck
        isHrco={isHrco}
        correctionCount={correctionCount}
        endorsedCount={endorsedCount}
        unassignedVacant={unassignedVacant}
        slaRiskCount={slaRiskCount}
        onJumpToHrcoUnassigned={handleJumpToHrcoUnassigned}
        onJumpToSlaAging={() => setActiveTab("aging")}
      />

      {/* Unified Workforce Health Hero Card */}
      <OperationsHeroCard
        actual={actual}
        pipeline={pipeline}
        vacant={vacant}
        required={required}
        mfrPct={mfrPct}
        isStandby={isStandby}
        criticalStoresCount={criticalStoresCount}
        slaRiskCount={slaRiskCount}
        onLeaveCount={onLeaveCount}
        isLoading={isMetricsLoading}
        onOpenCriticalStores={() => setShowCriticalStoresModal(true)}
        onJumpToTab={setActiveTab}
      />

      {/* Scoped Operational Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs
          tabs={opsTabs}
          activeKey={activeTab}
          onChange={setActiveTab}
          ariaLabel="Operations workspace views"
        />
      </div>

      {activeTab === "hrco" && (
        <OperationsHrcoMatrixTab
          isHrco={isHrco}
          rows={hrcoRows}
          isLoading={isHrcoLoading}
          filter={hrcoFilter}
          onFilterChange={setHrcoFilter}
          onSelectHrco={setSelectedHrco}
          onViewAll={() => setShowAllHrcoModal(true)}
        />
      )}

      {activeTab === "aging" && (
        <OperationsSlaAgingTab
          storeAging={storeAgingRows}
          isLoading={isStoreAgingLoading}
          canViewCencom={allowCencom}
          onViewAll={() => setShowAllAgingModal(true)}
        />
      )}

      {activeTab === "trend" && (
        <OperationsTrendTab
          mfrPct={mfrPct}
          isStandby={isStandby}
          criticalStoresCount={criticalStoresCount}
          openVacancies={vacant}
          slaRiskCount={slaRiskCount}
          onLeaveCount={onLeaveCount}
          onOpenCriticalStores={() => setShowCriticalStoresModal(true)}
          onJumpToTab={setActiveTab}
        />
      )}

      {/* Full-Width Scoped Recent Activity Feed */}
      <RecentActivityFeed
        groupId={activeActivityScope.groupId}
        accountId={activeActivityScope.accountId}
        isSuperAdmin={false}
      />

      {/* Modal 1: Single HRCO Details */}
      <Modal
        isOpen={selectedHrco !== null}
        onClose={() => setSelectedHrco(null)}
        title={selectedHrco ? `HRCO Details: ${selectedHrco.hrco}` : "HRCO Details"}
        subtitle="Coordinator vacancy and fill rate breakdown"
        icon={ContactRound}
        maxWidthClass="max-w-md"
        footer={
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setSelectedHrco(null)}
              className="rounded-lg border border-border-default bg-surface-card px-3 py-1.5 text-xs font-semibold text-text-secondary hover:bg-surface-hover cursor-pointer"
            >
              Close
            </button>
            <Link
              href="/vacancy?tab=open"
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
            >
              Open Vacancies →
            </Link>
          </div>
        }
      >
        {selectedHrco && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 tabular-nums">
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3">
                <div className="text-xs text-text-muted">Active (Filled)</div>
                <div className="mt-1 text-xl font-bold text-text-primary">
                  {selectedHrco.active}
                </div>
              </div>
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3">
                <div className="text-xs text-text-muted">Vacant Positions</div>
                <div className="mt-1 text-xl font-bold text-rose-600 dark:text-rose-400">
                  {selectedHrco.vacant}
                </div>
              </div>
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3">
                <div className="text-xs text-text-muted">Required Headcount</div>
                <div className="mt-1 text-xl font-bold text-text-primary">
                  {selectedHrco.required}
                </div>
              </div>
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3">
                <div className="text-xs text-text-muted">Manpower Fill Rate</div>
                <div className="mt-1 text-xl font-bold text-text-primary">
                  {selectedHrco.mfrPct.toFixed(1)}%
                </div>
              </div>
            </div>
            <PercentageBar percent={selectedHrco.mfrPct} scale="mfr" showLabel />
          </div>
        )}
      </Modal>

      {/* Modal 2: All HR Coordinators */}
      <Modal
        isOpen={showAllHrcoModal}
        onClose={() => setShowAllHrcoModal(false)}
        title="HR Coordinator Breakdown"
        subtitle={`${hrcoRows.length} coordinator lanes in scope`}
        icon={Users}
        maxWidthClass="max-w-xl"
      >
        <div className="max-h-96 divide-y divide-border-subtle overflow-y-auto">
          {hrcoRows.map((row) => (
            <div
              key={row.hrco}
              className="flex items-center justify-between gap-3 py-2.5 text-sm tabular-nums"
            >
              <div className="min-w-0">
                <div className="font-semibold text-text-primary truncate">{row.hrco}</div>
                <div className="text-xs text-text-muted">
                  Active {row.active} · Required {row.required}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <StatusBadge
                  variant={row.vacant > 0 ? "neutral" : "success"}
                  text={`Vacant: ${row.vacant}`}
                />
                <StatusBadge
                  variant={row.mfrPct >= 100 ? "success" : row.mfrPct >= 95 ? "warning" : "danger"}
                  text={`${row.mfrPct.toFixed(0)}%`}
                />
              </div>
            </div>
          ))}
        </div>
      </Modal>

      {/* Modal 3: All SLA Aging Stores */}
      <Modal
        isOpen={showAllAgingModal}
        onClose={() => setShowAllAgingModal(false)}
        title="SLA Aging (All Stores)"
        subtitle="Ordered by oldest active open vacancy"
        icon={Clock}
        maxWidthClass="max-w-xl"
      >
        <div className="max-h-96 divide-y divide-border-subtle overflow-y-auto">
          {storeAgingRows.map((item, idx) => (
            <div
              key={item.store}
              className="flex items-center justify-between gap-3 py-2.5 text-sm tabular-nums"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="text-xs font-bold text-text-muted w-6">{idx + 1}.</span>
                <span className="truncate font-semibold text-text-primary">{item.store}</span>
              </div>
              <StatusBadge
                variant={item.daysOpen >= 90 ? "danger" : item.daysOpen >= 30 ? "warning" : "success"}
                text={`${item.daysOpen}d open`}
              />
            </div>
          ))}
        </div>
      </Modal>

      {/* Modal 4: Stores Below Staffing Target */}
      <Modal
        isOpen={showCriticalStoresModal}
        onClose={() => setShowCriticalStoresModal(false)}
        title="Stores Below Staffing Target"
        subtitle={`${belowTargetStores.length} account(s) below 100% MFR`}
        icon={Building2}
        maxWidthClass="max-w-xl"
        footer={
          <div className="flex justify-end">
            <Link
              href="/vacancy?tab=open"
              className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-700"
            >
              Open Vacancy Hub →
            </Link>
          </div>
        }
      >
        {belowTargetStores.length === 0 ? (
          <p className="py-6 text-center text-sm text-text-muted">
            All accounts in scope meet or exceed 100% staffing target.
          </p>
        ) : (
          <div className="max-h-96 divide-y divide-border-subtle overflow-y-auto">
            {belowTargetStores.map((acc) => (
              <div
                key={acc.account}
                className="flex items-center justify-between gap-3 py-2.5 text-sm tabular-nums"
              >
                <div className="min-w-0">
                  <div className="font-semibold text-text-primary truncate">
                    {acc.account}
                  </div>
                  <div className="text-xs text-text-muted">
                    Required: {acc.required} · Active: {acc.active} · Pipeline: {acc.pipeline}
                  </div>
                </div>
                <StatusBadge
                  variant={acc.mfrPct >= 95 ? "warning" : "danger"}
                  text={`${acc.mfrPct.toFixed(1)}% MFR`}
                />
              </div>
            ))}
          </div>
        )}
      </Modal>
    </div>
  );
}
