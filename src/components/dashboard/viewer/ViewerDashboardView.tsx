"use client";

import { useMemo } from "react";
import Link from "next/link";
import {
  Activity,
  Briefcase,
  Building2,
  Eye,
  HeartPulse,
  Route,
  Table2,
  Target,
  TrendingDown,
  Users,
  Verified,
} from "lucide-react";

import { ScopeDropdown } from "@/components/shared/ScopeDropdown";
import { PercentageBar } from "@/components/shared/PercentageBar";
import { StatusBadge } from "@/components/ui/StatusBadge";
import {
  useDashboardAccountMfrBreakdown,
  useDashboardAgingVacancies,
  useDashboardApplicantFunnel,
  useDashboardWorkforceDynamics,
} from "@/lib/queries/dashboard";
import type {
  DataTeamSharedProps,
  GroupSlaStatus,
} from "@/components/dashboard/data_team/types";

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

function getSlaBarMeta(pct: number): {
  variant: "success" | "info" | "warning" | "danger";
  barClass: string;
} {
  if (pct >= 95) {
    return { variant: "success", barClass: "bg-pct-good-bar" };
  }
  if (pct >= 85) {
    return { variant: "info", barClass: "bg-brand-500" };
  }
  if (pct >= 70) {
    return { variant: "warning", barClass: "bg-pct-warn-bar" };
  }
  return { variant: "danger", barClass: "bg-pct-bad-bar" };
}

export function ViewerDashboardView({
  currentUser,
  selectedGroupScope,
  scopeOptions,
  onScopeChange,
  selectedGroupAccountNames,
  metrics,
  displayedGroupRows,
  isGroupKpiLoading,
}: DataTeamSharedProps) {
  const { data: workforceDynamics } = useDashboardWorkforceDynamics(
    selectedGroupAccountNames
  );
  const { data: accountMfrData } = useDashboardAccountMfrBreakdown(
    selectedGroupAccountNames,
    true
  );
  const { data: agingVacanciesData } = useDashboardAgingVacancies(
    selectedGroupAccountNames
  );
  const { data: funnelData } = useDashboardApplicantFunnel(true);

  const activePlantilla = metrics?.totalActivePlantilla ?? 0;
  const pipeline = metrics?.totalHrEmplocPending ?? 0;
  const openVacancies = metrics?.totalOpenVacancies ?? 0;
  const required = activePlantilla + pipeline + openVacancies;
  const isStandby = required === 0 && activePlantilla === 0;
  const globalMfrPct = required > 0 ? (activePlantilla / required) * 100 : 0;

  const globalMfrStatus: GroupSlaStatus = isStandby
    ? "Standby"
    : globalMfrPct >= 100
    ? "Healthy"
    : globalMfrPct >= 95
    ? "At Risk"
    : "Critical";

  const aging90PlusCount = useMemo(
    () => (agingVacanciesData ?? []).filter((v) => v.daysOpen >= 90).length,
    [agingVacanciesData]
  );

  const accountMfrRows = useMemo(() => accountMfrData ?? [], [accountMfrData]);

  const vacancySlaDenom = activePlantilla + openVacancies;
  const vacancySlaPct =
    vacancySlaDenom > 0 ? (activePlantilla / vacancySlaDenom) * 100 : 100;

  const newApps = funnelData?.newApplicants ?? 0;
  const interviewApps = funnelData?.forInterview ?? 0;
  const endorsedApps = funnelData?.endorsedToOps ?? 0;
  const onboardApps = funnelData?.confirmedOnboard ?? 0;
  const backoutApps = funnelData?.backoutApplicants ?? 0;
  const totalFunnel =
    newApps + interviewApps + endorsedApps + onboardApps + backoutApps;
  const applicantSlaPct =
    totalFunnel > 0
      ? ((interviewApps + endorsedApps + onboardApps) / totalFunnel) * 100
      : 100;

  const resignedCount = workforceDynamics?.resignedCount ?? 0;
  const forDeacCount = workforceDynamics?.forDeactivationCount ?? 0;
  const attritionRatePct = workforceDynamics?.attritionRatePct ?? 0;
  const plantillaDenom = activePlantilla + resignedCount + forDeacCount;
  const plantillaSlaPct =
    plantillaDenom > 0 ? (activePlantilla / plantillaDenom) * 100 : 100;

  const vacSlaMeta = getSlaBarMeta(vacancySlaPct);
  const appSlaMeta = getSlaBarMeta(applicantSlaPct);
  const planSlaMeta = getSlaBarMeta(plantillaSlaPct);

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar (Pure Read-Only) */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Executive"}</span>
            <span>•</span>
            <span className="text-brand-500">Executive Read-Only Scope</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              Executive Observation Deck
            </h1>
            <StatusBadge variant="neutral" text="EXECUTIVE VIEWER" />
            <StatusBadge variant="info" text="READ-ONLY" />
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

      {/* Top 4 Read-Only Executive KPI Cards (Zero click/write actions) */}
      <section
        aria-label="Executive Read-Only KPIs"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <div className="flex flex-col justify-between rounded-xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-secondary">Global MFR</span>
            <div className="flex items-center gap-1.5">
              <StatusBadge
                variant={statusBadgeVariant(globalMfrStatus)}
                text={globalMfrStatus}
              />
              <Target className="h-4 w-4 text-text-muted" aria-hidden="true" />
            </div>
          </div>
          <div className="mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-text-primary tabular-nums">
            {isStandby ? "Standby (N/A)" : `${globalMfrPct.toFixed(1)}%`}
          </div>
          <p className="mt-1 text-xs text-text-muted">
            {isStandby ? "No active quota baseline" : "Executive manpower fulfillment"}
          </p>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-secondary">
              Active Workforce
            </span>
            <Users className="h-4 w-4 text-text-muted" aria-hidden="true" />
          </div>
          <div className="mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-text-primary tabular-nums">
            {activePlantilla.toLocaleString()}
          </div>
          <p className="mt-1 text-xs text-text-muted">Deployed plantilla coverage</p>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-secondary">
              Open Staffing
            </span>
            <Briefcase className="h-4 w-4 text-text-muted" aria-hidden="true" />
          </div>
          <div className="mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-text-primary tabular-nums">
            {openVacancies.toLocaleString()}
          </div>
          <p className="mt-1 text-xs text-text-muted">Open store vacancy demand</p>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-secondary">Pipeline</span>
            <Route className="h-4 w-4 text-text-muted" aria-hidden="true" />
          </div>
          <div className="mt-2 text-3xl sm:text-4xl font-semibold tracking-tight text-text-primary tabular-nums">
            {pipeline.toLocaleString()}
          </div>
          <p className="mt-1 text-xs text-text-muted">Candidates in hiring pipeline</p>
        </div>
      </section>

      {/* Group 1 - 5 Operations Matrix & MFR Table (Pure Read-Only) */}
      <section
        aria-label="Group 1 to 5 Operations Matrix"
        className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle p-4 sm:p-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
              <Table2 className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                Group 1 - 5 Operations Matrix
              </h2>
              <p className="text-xs text-text-muted">
                Read-only group workforce distribution &amp; ADR-001 MFR status
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1 text-xs font-medium text-text-muted">
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            Observation only
          </span>
        </div>

        <div className="overflow-x-auto">
          {isGroupKpiLoading ? (
            <div className="p-8 text-center text-sm text-text-muted">
              Loading group matrix...
            </div>
          ) : displayedGroupRows.length === 0 ? (
            <div className="p-8 text-center text-sm text-text-muted">
              No group workforce records found.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-table-rule-section bg-table-header text-xs font-semibold uppercase tracking-wide text-text-secondary">
                  <th className="py-2.5 px-4 sm:px-5 whitespace-nowrap">Group</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">ACT</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">VAC</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">HR</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">REQ</th>
                  <th className="py-2.5 px-4 text-center whitespace-nowrap">MFR</th>
                  <th className="py-2.5 px-4 sm:px-5 text-right whitespace-nowrap">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {displayedGroupRows.map((row) => {
                  const isCritical = row.slaStatus === "Critical";
                  const vacNum = typeof row.vacancy === "number" ? row.vacancy : 0;

                  return (
                    <tr
                      key={row.groupName}
                      className={
                        isCritical
                          ? "bg-red-500/10 border-l-4 border-l-red-500"
                          : "hover:bg-surface-hover/50"
                      }
                    >
                      <td className="py-2.5 px-4 sm:px-5 font-semibold text-text-primary text-sm">
                        {row.groupName}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium tabular-nums">
                        {row.plantilla}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-semibold tabular-nums ${
                          vacNum > 0 ? "text-rose-600 dark:text-rose-400" : "text-text-secondary"
                        }`}
                      >
                        {row.vacancy}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium tabular-nums text-text-secondary">
                        {row.pipeline}
                      </td>
                      <td className="py-2.5 px-3 text-right font-medium tabular-nums text-text-secondary">
                        {row.isMosesHq ? "—" : row.required}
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
                          <span className="font-semibold tabular-nums text-sm text-text-muted">
                            N/A
                          </span>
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
      </section>

      {/* Bottom 12-Col Deck: Workforce Stability & Operational SLA Summary */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <div className="lg:col-span-8">
          <section
            aria-label="Workforce Stability"
            className="rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border-subtle">
              <div className="flex items-center gap-2">
                <HeartPulse className="h-4 w-4 text-brand-500" aria-hidden="true" />
                <div>
                  <h2 className="text-base font-semibold text-text-primary">
                    Workforce Stability
                  </h2>
                  <p className="text-xs text-text-muted">
                    Read-only executive separation and attrition signals
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 text-xs font-semibold">
                <Link href="/cencom" className="text-brand-500 hover:underline">
                  View CENCOM →
                </Link>
                <Link href="/reports" className="text-brand-500 hover:underline">
                  Analytics Reports →
                </Link>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <TrendingDown className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  <span>Attrition Rate</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {attritionRatePct.toFixed(1)}%
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Workforce turnover ratio
                </p>
              </div>

              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <Building2 className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
                  <span>Visible Accounts</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {accountMfrRows.length}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Monitored account distribution
                </p>
              </div>

              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <Verified className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  <span>Coverage</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {activePlantilla} / {required > 0 ? required : activePlantilla}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Actual vs authorized headcount
                </p>
              </div>
            </div>
          </section>
        </div>

        <div className="lg:col-span-4">
          <section
            aria-label="Operational SLA Summary"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="flex items-center gap-2 border-b border-border-subtle p-4">
              <Activity className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-text-primary">
                  Operational SLA Summary
                </h2>
                <p className="text-xs text-text-muted">
                  Read-only SLA compliance across divisions
                </p>
              </div>
            </div>

            <div className="space-y-4 p-4 tabular-nums">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Vacancy Fulfillment SLA
                  </span>
                  <StatusBadge
                    variant={vacSlaMeta.variant}
                    text={`${vacancySlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, vacancySlaPct))}%` }}
                    className={`h-full rounded-full ${vacSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {aging90PlusCount} vacancies exceeding 90+ days
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Applicant Movement SLA
                  </span>
                  <StatusBadge
                    variant={appSlaMeta.variant}
                    text={`${applicantSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, applicantSlaPct))}%` }}
                    className={`h-full rounded-full ${appSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  Pipeline screening and evaluation velocity
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Plantilla Stability SLA
                  </span>
                  <StatusBadge
                    variant={planSlaMeta.variant}
                    text={`${plantillaSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, plantillaSlaPct))}%` }}
                    className={`h-full rounded-full ${planSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  Workforce active retention and coverage
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
