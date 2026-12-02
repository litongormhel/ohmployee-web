"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowRight,
  BadgeCheck,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileWarning,
  ListChecks,
  UserCheck,
  Users,
} from "lucide-react";

import { KpiCard } from "@/components/shared/KpiCard";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { RecentActivityFeed } from "@/components/dashboard/RecentActivityFeed";
import { useDashboardHrEmplocSummary } from "@/lib/queries/dashboard";
import type { DataTeamSharedProps } from "@/components/dashboard/data_team/types";

function getSlaBadgeMeta(pct: number): {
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

export function HrPersonnelDashboardView({
  currentUser,
  activeActivityScope,
  metrics,
}: DataTeamSharedProps) {
  const router = useRouter();
  const { data: summary } = useDashboardHrEmplocSummary(
    activeActivityScope,
    true
  );

  const pendingIntake = summary?.pending ?? metrics?.totalHrEmplocPending ?? 0;
  const forEmplocCount = summary?.forEmploc ?? 0;
  const readyCount = summary?.ready ?? 0;
  const forReviewCount = summary?.review ?? 0;
  const correctionCount = summary?.correction ?? 0;
  const deployedCount = summary?.deployed ?? 0;
  const slaBreaches = summary?.slaBreaches ?? 0;

  const readyForBaseline = forEmplocCount + readyCount;
  const activePlantilla = metrics?.totalActivePlantilla ?? 0;

  const processingDenom = pendingIntake + slaBreaches;
  const processingSlaPct =
    processingDenom > 0
      ? Math.max(0, (1 - slaBreaches / processingDenom) * 100)
      : 100;

  const handoffDenom = pendingIntake + readyForBaseline;
  const handoffRatePct =
    handoffDenom > 0 ? (readyForBaseline / handoffDenom) * 100 : 100;

  const processingMeta = getSlaBadgeMeta(processingSlaPct);
  const handoffMeta = getSlaBadgeMeta(handoffRatePct);

  return (
    <div className="flex flex-col gap-6">
      {/* Header Bar */}
      <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-text-muted">
            <span>{currentUser?.displayName ?? "HR Personnel"}</span>
            <span>•</span>
            <span className="text-brand-500">Onboarding &amp; Document Intake Scope</span>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-text-primary">
              HR Emploc Workspace
            </h1>
            <StatusBadge variant="info" text="HR PERSONNEL" />
          </div>
        </div>

        <Link
          href="/hr-emploc?queue=pending"
          className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <span>Open HR Emploc</span>
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </Link>
      </header>

      {/* HR Emploc Processing Action Strip (3 Cards) */}
      <section aria-label="HR Emploc Processing Workspace">
        <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
            HR Emploc Processing Workspace
          </h2>
          <span className="text-xs text-text-muted">
            Onboarding document assignment and handoff readiness
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <Link
            href="/hr-emploc?queue=pending"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <UserCheck className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <StatusBadge
                variant={
                  pendingIntake >= 5
                    ? "danger"
                    : pendingIntake > 0
                    ? "warning"
                    : "success"
                }
                text={pendingIntake > 0 ? "Intake Queue" : "Cleared"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {pendingIntake} Pending Assignments
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                New recruits awaiting Emploc number assignment
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Processing intake</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>

          <Link
            href="/hr-emploc?queue=for_emploc"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <ListChecks className="h-4 w-4 text-emerald-500" aria-hidden="true" />
              <StatusBadge
                variant={readyForBaseline > 0 ? "info" : "success"}
                text={readyForBaseline > 0 ? "Ready Downstream" : "Synced"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {readyForBaseline} Ready for Baseline
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                For Emploc &amp; completed records ready for downstream sync
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Handoff readiness</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>

          <Link
            href="/hr-emploc?queue=correction"
            className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-4 shadow-2xs transition-colors hover:border-border-strong hover:bg-surface-hover"
          >
            <div className="flex items-center justify-between gap-2">
              <FileWarning
                className={`h-4 w-4 ${
                  correctionCount > 0 ? "text-amber-500" : "text-emerald-500"
                }`}
                aria-hidden="true"
              />
              <StatusBadge
                variant={correctionCount > 0 ? "warning" : "success"}
                text={correctionCount > 0 ? "Correction" : "Clean"}
              />
            </div>
            <div className="mt-3">
              <div className="text-sm font-semibold text-text-primary tabular-nums">
                {correctionCount} Deficiencies Flagged
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                Records with missing or invalid documents
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-border-subtle text-xs font-semibold text-brand-500 inline-flex items-center gap-1">
              <span>Document updates</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </div>
          </Link>
        </div>
      </section>

      {/* Top 4 KPI Cards */}
      <section
        aria-label="HR Personnel Onboarding KPIs"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <KpiCard
          title="Pending"
          value={pendingIntake}
          subtitle="Awaiting assignment"
          icon={Clock}
          onClick={() => router.push("/hr-emploc?queue=pending")}
        />
        <KpiCard
          title="Ready / For Emploc"
          value={readyForBaseline}
          subtitle="Ready for baseline"
          icon={CheckCircle2}
          onClick={() => router.push("/hr-emploc?queue=for_emploc")}
        />
        <KpiCard
          title="Active Baseline"
          value={activePlantilla}
          subtitle="Deployed workforce"
          icon={Users}
        />
        <KpiCard
          title="Flagged"
          value={correctionCount}
          subtitle="Document deficiencies"
          badge={
            <StatusBadge
              variant={correctionCount > 0 ? "warning" : "success"}
              text={correctionCount > 0 ? "Review" : "Clean"}
            />
          }
          icon={AlertTriangle}
          onClick={() => router.push("/hr-emploc?queue=correction")}
        />
      </section>

      {/* Main 12-Col Workspace */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 8 Cols: Queue Throughput + Recent Activity */}
        <div className="space-y-6 lg:col-span-8">
          <section
            aria-label="Processing Throughput and Queue Breakdown"
            className="rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
          >
            <div className="flex items-center gap-2 pb-3 border-b border-border-subtle">
              <ClipboardCheck className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  Processing Throughput &amp; Queue Breakdown
                </h2>
                <p className="text-xs text-text-muted">
                  Active onboarding queues across HR Emploc workflow stages
                </p>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 tabular-nums">
              <Link
                href="/hr-emploc?queue=pending"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="text-xs font-medium text-text-muted">Pending Intake</div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {pendingIntake}
                </div>
                <div className="mt-1 text-[11px] font-semibold text-brand-500">
                  Open →
                </div>
              </Link>

              <Link
                href="/hr-emploc?queue=for_emploc"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="text-xs font-medium text-text-muted">For Emploc</div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {forEmplocCount}
                </div>
                <div className="mt-1 text-[11px] font-semibold text-brand-500">
                  Open →
                </div>
              </Link>

              <Link
                href="/hr-emploc?queue=review"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="text-xs font-medium text-text-muted">For Review</div>
                <div className="mt-1 text-2xl font-bold text-text-primary">
                  {forReviewCount}
                </div>
                <div className="mt-1 text-[11px] font-semibold text-brand-500">
                  Open →
                </div>
              </Link>

              <Link
                href="/hr-emploc?queue=deployed"
                className="rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 transition-colors hover:bg-surface-hover"
              >
                <div className="text-xs font-medium text-text-muted">Deployed</div>
                <div className="mt-1 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
                  {deployedCount}
                </div>
                <div className="mt-1 text-[11px] font-semibold text-brand-500">
                  Open →
                </div>
              </Link>
            </div>
          </section>

          <RecentActivityFeed
            groupId={activeActivityScope.groupId}
            accountId={activeActivityScope.accountId}
            isSuperAdmin={false}
          />
        </div>

        {/* Right 4 Cols: Onboarding SLA */}
        <div className="space-y-6 lg:col-span-4">
          <section
            aria-label="Onboarding SLA"
            className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
          >
            <div className="flex items-center gap-2 border-b border-border-subtle p-4">
              <BadgeCheck className="h-4 w-4 text-brand-500" aria-hidden="true" />
              <div>
                <h2 className="text-sm font-semibold text-text-primary">
                  Onboarding SLA
                </h2>
                <p className="text-xs text-text-muted">
                  Turnaround timeliness across intake and handoff stages
                </p>
              </div>
            </div>

            <div className="space-y-4 p-4 tabular-nums">
              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    HR Emploc Processing SLA
                  </span>
                  <StatusBadge
                    variant={processingMeta.variant}
                    text={`${processingSlaPct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, processingSlaPct))}%` }}
                    className={`h-full rounded-full ${processingMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {slaBreaches} SLA breaches · {pendingIntake} pending
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-text-primary">
                    Handoff Readiness Rate
                  </span>
                  <StatusBadge
                    variant={handoffMeta.variant}
                    text={`${handoffRatePct.toFixed(0)}%`}
                  />
                </div>
                <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-surface-muted">
                  <div
                    style={{ width: `${Math.min(100, Math.max(0, handoffRatePct))}%` }}
                    className={`h-full rounded-full ${handoffMeta.barClass}`}
                  />
                </div>
                <p className="mt-1 text-[11px] text-text-muted">
                  {readyForBaseline} records ready downstream
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
