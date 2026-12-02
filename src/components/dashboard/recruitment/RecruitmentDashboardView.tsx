"use client";

import { useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  ClipboardList,
  Clock,
  TrendingUp,
  UserCheck,
  UserPlus,
  UserX,
  Users,
} from "lucide-react";

import { KpiCard } from "@/components/shared/KpiCard";
import { NeutralChip } from "@/components/shared/NeutralChip";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import {
  useDashboardAgingVacancies,
  useDashboardApplicantFunnel,
} from "@/lib/queries/dashboard";
import type { DataTeamSharedProps } from "@/components/dashboard/data_team/types";

function getSlaBadgeMeta(pct: number): {
  variant: "success" | "info" | "warning" | "danger";
  label: string;
  barClass: string;
} {
  if (pct >= 95) {
    return { variant: "success", label: "On Track", barClass: "bg-pct-good-bar" };
  }
  if (pct >= 85) {
    return { variant: "info", label: "In Progress", barClass: "bg-brand-500" };
  }
  if (pct >= 70) {
    return { variant: "warning", label: "At Risk", barClass: "bg-pct-warn-bar" };
  }
  return { variant: "danger", label: "Breached", barClass: "bg-pct-bad-bar" };
}

function agingBadgeVariant(daysOpen: number): "danger" | "warning" | "info" {
  if (daysOpen >= 90) return "danger";
  if (daysOpen >= 60) return "warning";
  return "info";
}

export function RecruitmentDashboardView({
  currentUser,
  activeActivityScope,
  selectedGroupAccountNames,
  metrics,
}: DataTeamSharedProps) {
  const router = useRouter();

  // Strictly scoped to recruitment funnel & vacancy aging (zero Plantilla/HR Emploc/CENCOM calls)
  const { data: funnelData } = useDashboardApplicantFunnel(true);
  const { data: agingVacanciesData, isLoading: isAgingLoading } =
    useDashboardAgingVacancies(selectedGroupAccountNames);

  const newApplicants = funnelData?.newApplicants ?? 0;
  const forInterview = funnelData?.forInterview ?? 0;
  const endorsedToOps = funnelData?.endorsedToOps ?? 0;
  const confirmedOnboard = funnelData?.confirmedOnboard ?? 0;
  const backoutApplicants = funnelData?.backoutApplicants ?? 0;

  const totalOpenVacancies = metrics?.totalOpenVacancies ?? 0;
  const unassignedVacancies = metrics?.unassignedVacancies ?? 0;

  const activePipeline = newApplicants + forInterview + endorsedToOps;
  const conversionRatePct =
    activePipeline > 0 ? (confirmedOnboard / activePipeline) * 100 : null;

  const totalFunnel =
    newApplicants +
    forInterview +
    endorsedToOps +
    confirmedOnboard +
    backoutApplicants;

  const sourceToInterviewSlaPct =
    totalFunnel > 0
      ? ((forInterview + endorsedToOps + confirmedOnboard) / totalFunnel) * 100
      : 100;
  const interviewToEndorseSlaPct =
    activePipeline > 0 ? (endorsedToOps / activePipeline) * 100 : 0;
  const backoutDenom = confirmedOnboard + backoutApplicants;
  const backoutControlPct =
    backoutDenom > 0 ? (1 - backoutApplicants / backoutDenom) * 100 : 100;

  const sourceSlaMeta = getSlaBadgeMeta(sourceToInterviewSlaPct);
  const endorseSlaMeta = getSlaBadgeMeta(interviewToEndorseSlaPct);
  const backoutSlaMeta = getSlaBadgeMeta(backoutControlPct);

  const agingItems = useMemo(() => agingVacanciesData ?? [], [agingVacanciesData]);

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Recruitment"}</span>
            <span>•</span>
            <span className="text-brand-500">Recruitment Scope</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              Recruitment Cockpit
            </h1>
            <StatusBadge variant="info" text="RECRUITMENT TEAM" />
          </div>
        </div>

        <Link
          href="/vacancy?tab=open"
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span>Open Vacancy Hub</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </header>

      {/* Recruitment Pipeline Cockpit (4 Stage Cards) */}
      <section aria-label="Recruitment Pipeline Cockpit">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
            Recruitment Pipeline Cockpit
          </h2>
          <span className="text-xs text-text-muted">
            Active candidate throughput across evaluation stages
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Link
            href="/vacancy?tab=pipeline"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <UserPlus className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <StatusBadge
                variant={
                  newApplicants === 0
                    ? "success"
                    : newApplicants >= 5
                    ? "danger"
                    : "warning"
                }
                text={newApplicants === 0 ? "Cleared" : "Screening"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {newApplicants} New Applicants to Screen
              </div>
              <p className="mt-0.5 text-xs text-text-muted">Screening intake queue</p>
            </div>
          </Link>

          <Link
            href="/vacancy?tab=pipeline"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <Clock className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <StatusBadge variant="info" text="Interview Queue" />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {forInterview} Scheduled for Interview
              </div>
              <p className="mt-0.5 text-xs text-text-muted">Active candidate interviews</p>
            </div>
          </Link>

          <Link
            href="/vacancy?tab=pipeline"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <UserCheck className="h-4 w-4 text-emerald-500" aria-hidden="true" />
              <StatusBadge variant="success" text="Ready for Ops" />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {endorsedToOps} Endorsed to Operations
              </div>
              <p className="mt-0.5 text-xs text-text-muted">Endorsement delivery</p>
            </div>
          </Link>

          <Link
            href="/vacancy?tab=failed_backout"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <UserX
                className={`h-4 w-4 ${
                  backoutApplicants > 0 ? "text-red-500" : "text-emerald-500"
                }`}
                aria-hidden="true"
              />
              <StatusBadge
                variant={backoutApplicants > 0 ? "danger" : "success"}
                text={backoutApplicants > 0 ? "Retention Alert" : "Zero Dropouts"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {backoutApplicants} Retention Dropouts
              </div>
              <p className="mt-0.5 text-xs text-text-muted">Backout tracking</p>
            </div>
          </Link>
        </div>
      </section>

      {/* Top 4 Recruitment KPI Cards */}
      <section
        aria-label="Recruitment KPI Strip"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <KpiCard
          title="Active Pipeline"
          value={activePipeline}
          subtitle="New, interview & endorsed"
          icon={Users}
          onClick={() => router.push("/vacancy?tab=pipeline")}
        />
        <KpiCard
          title="Interviews"
          value={forInterview}
          subtitle="Awaiting evaluation"
          icon={ClipboardList}
          onClick={() => router.push("/vacancy?tab=pipeline")}
        />
        <KpiCard
          title="Endorsed"
          value={endorsedToOps}
          subtitle="Ready for operations"
          icon={UserCheck}
          onClick={() => router.push("/vacancy?tab=pipeline")}
        />
        <KpiCard
          title="Backouts"
          value={backoutApplicants}
          subtitle="Candidate retention risk"
          badge={
            <StatusBadge
              variant={backoutApplicants > 0 ? "danger" : "success"}
              text={backoutApplicants > 0 ? "Alert" : "Healthy"}
            />
          }
          icon={AlertTriangle}
          onClick={() => router.push("/vacancy?tab=failed_backout")}
        />
      </section>

      {/* Main 12-Col Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 8 Cols: Funnel Velocity + Aging Sourcing Watch */}
        <div className="space-y-6 lg:col-span-8">
          <section
            aria-label="Funnel Velocity and Sourcing Health"
            className="rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-border-subtle">
              <TrendingUp className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <h2 className="text-base font-semibold text-text-primary">
                Funnel Velocity &amp; Sourcing Health
              </h2>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="text-xs font-medium text-text-muted">Conversion Rate</div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {conversionRatePct !== null ? `${conversionRatePct.toFixed(1)}%` : "N/A"}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Pipeline-to-hire conversion
                </p>
              </div>

              <Link
                href="/vacancy?tab=open"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-text-muted">
                    Open Store Demand
                  </span>
                  <NeutralChip label={`${unassignedVacancies} unassigned`} size="sm" />
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {totalOpenVacancies}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Authorized openings awaiting talent
                </p>
              </Link>

              <Link
                href="/vacancy?tab=hired"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="text-xs font-medium text-text-muted">Confirmed Hires</div>
                <div className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                  {confirmedOnboard}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Confirmed placement in operations
                </p>
              </Link>
            </div>
          </section>

          <section
            aria-label="Open Sourcing Demand and Aging Watch"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle p-4 sm:p-5">
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  Open Sourcing Demand &amp; 30+d Aging Watch
                </h2>
                <p className="mt-0.5 text-xs text-text-muted">
                  Oldest open requisitions needing immediate sourcing coverage
                </p>
              </div>
              <Link
                href="/vacancy?tab=open"
                className="text-xs font-semibold text-brand-500 hover:underline"
              >
                View all open →
              </Link>
            </div>

            <div className="overflow-x-auto">
              {isAgingLoading ? (
                <div className="p-8 text-center text-sm text-text-muted">
                  Loading aging requisitions...
                </div>
              ) : agingItems.length === 0 ? (
                <div className="flex flex-col items-center justify-center p-8 text-center">
                  <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
                  <p className="text-sm font-semibold text-text-primary">
                    Zero 30+d aging requisitions
                  </p>
                  <p className="mt-0.5 text-xs text-text-muted">
                    All open vacancies are within 30-day SLA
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
                    {agingItems.slice(0, 15).map((item) => (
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
                        <td className="py-2.5 px-3 text-xs text-text-secondary">
                          {item.hrcoName === "Unassigned" ? (
                            <StatusBadge variant="warning" text="Unassigned" />
                          ) : (
                            item.hrcoName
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
                            href={`/vacancy?tab=open&search=${encodeURIComponent(item.vcode)}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-card px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors"
                          >
                            Source →
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </section>
        </div>

        {/* Right 4 Cols: Recruitment SLA Health + Quick Vacancy Links */}
        <div className="space-y-6 lg:col-span-4">
          <section
            aria-label="Recruitment SLA Health"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4">
              <h2 className="text-sm font-semibold text-text-primary">
                Recruitment SLA Health
              </h2>
              <p className="text-xs text-text-muted">
                Pipeline conversion and dropout control benchmarks
              </p>
            </div>

            <div className="space-y-4 p-4 tabular-nums">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Source to Interview SLA
                  </span>
                  <StatusBadge
                    variant={sourceSlaMeta.variant}
                    text={`${sourceToInterviewSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, sourceToInterviewSlaPct))}%` }}
                    className={`h-full rounded-full ${sourceSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {forInterview} applicants active in queue
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Interview to Endorsement SLA
                  </span>
                  <StatusBadge
                    variant={endorseSlaMeta.variant}
                    text={`${interviewToEndorseSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, interviewToEndorseSlaPct))}%` }}
                    className={`h-full rounded-full ${endorseSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {endorsedToOps} endorsements delivered
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Backout Control
                  </span>
                  <StatusBadge
                    variant={backoutSlaMeta.variant}
                    text={`${backoutControlPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, backoutControlPct))}%` }}
                    className={`h-full rounded-full ${backoutSlaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {backoutApplicants} candidate dropouts recorded
                </p>
              </div>
            </div>
          </section>

          <section
            aria-label="Sourcing Quick Actions"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4">
              <h2 className="text-sm font-semibold text-text-primary">
                Vacancy Queues
              </h2>
              <p className="text-xs text-text-muted">Direct shortcuts into Vacancy Hub</p>
            </div>
            <div className="space-y-2 p-3 sm:p-4 text-xs font-semibold">
              <Link
                href="/vacancy?tab=open"
                className="flex items-center justify-between rounded-xl border border-border-subtle bg-surface-muted/50 px-3 py-2.5 text-text-primary hover:bg-surface-hover transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Briefcase className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
                  Open Vacancies
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              </Link>
              <Link
                href="/vacancy?tab=pipeline"
                className="flex items-center justify-between rounded-xl border border-border-subtle bg-surface-muted/50 px-3 py-2.5 text-text-primary hover:bg-surface-hover transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <Users className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
                  Candidate Pipeline
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              </Link>
              <Link
                href="/vacancy?tab=hired"
                className="flex items-center justify-between rounded-xl border border-border-subtle bg-surface-muted/50 px-3 py-2.5 text-text-primary hover:bg-surface-hover transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <UserCheck className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  Confirmed Hired
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              </Link>
              <Link
                href="/vacancy?tab=failed_backout"
                className="flex items-center justify-between rounded-xl border border-border-subtle bg-surface-muted/50 px-3 py-2.5 text-text-primary hover:bg-surface-hover transition-colors"
              >
                <span className="inline-flex items-center gap-2">
                  <UserX className="h-3.5 w-3.5 text-rose-500" aria-hidden="true" />
                  Failed / Backout Log
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              </Link>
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
