"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Clock,
  FileCheck2,
  FolderArchive,
  Gauge,
  PieChart,
  TrendingDown,
  UserMinus,
  UserX,
  Users,
} from "lucide-react";

import { KpiCard } from "@/components/shared/KpiCard";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import { useDashboardWorkforceDynamics } from "@/lib/queries/dashboard";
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

export function BackofficeDashboardView({
  currentUser,
  activeActivityScope,
  selectedGroupAccountNames,
  metrics,
  requestCounts,
}: DataTeamSharedProps) {
  const router = useRouter();
  const { data: workforceDynamics } = useDashboardWorkforceDynamics(
    selectedGroupAccountNames
  );

  const pendingDeactivation = requestCounts?.deactivations ?? 0;
  const forDeacCount = workforceDynamics?.forDeactivationCount ?? 0;
  const resignedCount = workforceDynamics?.resignedCount ?? 0;
  const onLeaveCount = workforceDynamics?.onLeaveCount ?? 0;
  const attritionRatePct = workforceDynamics?.attritionRatePct ?? 0;
  const activePlantilla = metrics?.totalActivePlantilla ?? 0;

  const deacDenom = activePlantilla + pendingDeactivation;
  const deacPressurePct =
    deacDenom > 0 ? (pendingDeactivation / deacDenom) * 100 : 0;

  const slaDenom = activePlantilla + resignedCount + forDeacCount;
  const offboardingSlaPct =
    slaDenom > 0 ? (activePlantilla / slaDenom) * 100 : 100;
  const slaMeta = getSlaBadgeMeta(offboardingSlaPct);

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "Backoffice"}</span>
            <span>•</span>
            <span className="text-brand-500">Backoffice Separation Scope</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              Separation &amp; Offboarding
            </h1>
            <StatusBadge variant="neutral" text="BACKOFFICE PERSONNEL" />
          </div>
        </div>

        <Link
          href="/approvals?tab=deactivations"
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span>Open Deactivation Queue</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </header>

      {/* Deactivation Queue Action Strip (3 Cards) */}
      <section aria-label="Deactivation Queue Actions">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
            Deactivation Queue
          </h2>
          <span className="text-xs text-text-muted">
            Separation processing and offboarding authorization
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Link
            href="/approvals?tab=deactivations"
            className="group flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <UserX className="h-4 w-4 text-rose-500" aria-hidden="true" />
              <StatusBadge
                variant={
                  pendingDeactivation >= 5
                    ? "danger"
                    : pendingDeactivation > 0
                    ? "warning"
                    : "success"
                }
                text={pendingDeactivation > 0 ? "Needs Sign-Off" : "Cleared"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {pendingDeactivation} Pending Deactivations
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                Employee separation requests awaiting sign-off
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Separation authorization</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>

          <Link
            href="/approvals?tab=deactivations"
            className="group flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <FileCheck2 className="h-4 w-4 text-amber-500" aria-hidden="true" />
              <StatusBadge
                variant={forDeacCount > 0 ? "warning" : "success"}
                text={forDeacCount > 0 ? "In Clearance" : "Clear"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {forDeacCount} Tagged for Deactivation
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                Released plantilla records awaiting clearance
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Plantilla slot release</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>

          <Link
            href="/approvals?tab=deactivations"
            className="group flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <FolderArchive className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <StatusBadge variant="info" text="Queue Workspace" />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary">
                Batch Separation Operations
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                Bulk status reconciliation and deactivation processing
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Open Deactivations</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>
        </div>
      </section>

      {/* Top 4 KPI Cards */}
      <section
        aria-label="Backoffice Separation KPIs"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <KpiCard
          title="Pending Deac"
          value={pendingDeactivation}
          subtitle="Separations in queue"
          badge={
            <StatusBadge
              variant={pendingDeactivation > 0 ? "warning" : "success"}
              text={pendingDeactivation > 0 ? "Queued" : "Clear"}
            />
          }
          icon={UserMinus}
          onClick={() => router.push("/approvals?tab=deactivations")}
        />
        <KpiCard
          title="For Deac"
          value={forDeacCount}
          subtitle="Tagged plantilla slots"
          badge={
            <StatusBadge
              variant={forDeacCount > 0 ? "info" : "success"}
              text={forDeacCount > 0 ? "Clearance" : "Clear"}
            />
          }
          icon={Clock}
          onClick={() => router.push("/approvals?tab=deactivations")}
        />
        <KpiCard
          title="Resigned"
          value={resignedCount}
          subtitle="Total processed separations"
          badge={<StatusBadge variant="neutral" text="Processed" />}
          icon={FileCheck2}
        />
        <KpiCard
          title="Attrition Rate"
          value={attritionRatePct}
          decimals={1}
          suffix="%"
          subtitle="Workforce turnover signal"
          icon={TrendingDown}
        />
      </section>

      {/* Main 12-Col Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 8 Cols: Separation & Turnover Health + Recent Activity */}
        <div className="space-y-6 lg:col-span-8">
          <section
            aria-label="Separation and Turnover Health"
            className="rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-border-subtle">
              <PieChart className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  Separation &amp; Turnover Health
                </h2>
                <p className="text-xs text-text-muted">
                  Active separation metrics and retention indicators
                </p>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 tabular-nums">
              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <Users className="h-3.5 w-3.5 text-emerald-500" aria-hidden="true" />
                  <span>Active Plantilla</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {activePlantilla.toLocaleString()}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Active deployed workforce
                </p>
              </div>

              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <Clock className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
                  <span>On Leave</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {onLeaveCount.toLocaleString()}
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Temporary inactive status
                </p>
              </div>

              <div className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted">
                  <Gauge className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                  <span>Deac Pressure</span>
                </div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {deacPressurePct.toFixed(1)}%
                </div>
                <p className="mt-0.5 text-xs text-text-muted">
                  Separation vs active ratio
                </p>
              </div>
            </div>
          </section>

          <RecentActivityFeed
            groupId={activeActivityScope.groupId}
            accountId={activeActivityScope.accountId}
            isSuperAdmin={false}
          />
        </div>

        {/* Right 4 Cols: Offboarding SLA */}
        <div className="space-y-6 lg:col-span-4">
          <section
            aria-label="Offboarding SLA"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="border-b border-border-subtle p-4">
              <h2 className="text-sm font-semibold text-text-primary">
                Offboarding SLA
              </h2>
              <p className="text-xs text-text-muted">
                Separation turnaround and offboarding timeliness
              </p>
            </div>

            <div className="space-y-4 p-4 tabular-nums">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Deactivation Processing SLA
                  </span>
                  <StatusBadge
                    variant={slaMeta.variant}
                    text={`${offboardingSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, offboardingSlaPct))}%` }}
                    className={`h-full rounded-full ${slaMeta.barClass}`}
                  />
                </div>
                <p className="mt-1.5 text-xs text-text-muted">
                  {pendingDeactivation} requests currently pending
                </p>
              </div>

              <div className="pt-3 border-t border-border-subtle flex justify-end">
                <Link
                  href="/approvals?tab=deactivations"
                  className="inline-flex items-center gap-1 text-xs font-semibold text-brand-500 hover:underline"
                >
                  <span>Process Queue</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
