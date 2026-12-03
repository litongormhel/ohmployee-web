"use client";

import Link from "next/link";
import { CheckCircle2, AlertTriangle, Clock, UserMinus, Users } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";

export interface ExecutiveHeroCardProps {
  totalActivePlantilla: number;
  totalHrEmplocPending: number;
  totalOpenVacancies: number;
  totalScopedDemand: number;
  avgFillRatePct: number;
  isStandby: boolean;
  aging90PlusCount: number;
  attritionRatePct: number;
  onLeaveCount: number;
  forDeactivationCount: number;
  isLoading?: boolean;
}

export function ExecutiveHeroCard({
  totalActivePlantilla,
  totalHrEmplocPending,
  totalOpenVacancies,
  totalScopedDemand,
  avgFillRatePct,
  isStandby,
  aging90PlusCount,
  attritionRatePct,
  onLeaveCount,
  forDeactivationCount,
  isLoading = false,
}: ExecutiveHeroCardProps) {
  const coveredCount = totalActivePlantilla + totalHrEmplocPending;

  const activePct =
    !isStandby && totalScopedDemand > 0
      ? Math.min(100, (totalActivePlantilla / totalScopedDemand) * 100)
      : 0;
  const pipelinePct =
    !isStandby && totalScopedDemand > 0
      ? Math.min(100 - activePct, (totalHrEmplocPending / totalScopedDemand) * 100)
      : 0;
  const vacancyPct =
    !isStandby && totalScopedDemand > 0
      ? Math.min(100 - activePct - pipelinePct, (totalOpenVacancies / totalScopedDemand) * 100)
      : 0;

  let statusLabel = "Standby / No Active Quota";
  let statusVariant: "success" | "warning" | "danger" | "neutral" = "neutral";

  if (!isStandby) {
    if (avgFillRatePct >= 100) {
      statusLabel = "Healthy";
      statusVariant = "success";
    } else if (avgFillRatePct >= 95) {
      statusLabel = "At Risk";
      statusVariant = "warning";
    } else {
      statusLabel = "Critical";
      statusVariant = "danger";
    }
  }

  return (
    <section
      aria-label="Manpower Fulfillment Rate overview"
      className="rounded-2xl border border-border-default bg-surface-card p-5 sm:p-6 text-text-primary shadow-2xs"
    >
      {/* Top Row: MFR Headline & Coverage Ratio */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            Manpower Fulfillment Rate (MFR)
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-3xl sm:text-4xl font-bold tracking-tight tabular-nums text-text-primary">
              {isLoading ? "—" : isStandby ? "N/A" : `${avgFillRatePct.toFixed(1)}%`}
            </span>
            <StatusBadge variant={statusVariant} text={statusLabel} />
          </div>
        </div>

        <div className="text-left sm:text-right tabular-nums">
          <div className="text-sm font-semibold text-text-primary">
            {coveredCount.toLocaleString()} / {totalScopedDemand.toLocaleString()} active + pipeline
          </div>
          <div className="mt-0.5 text-xs text-text-muted">
            Target Quota: {totalScopedDemand.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Multi-Segment Progress Bar */}
      <div className="mt-4">
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
          role="img"
          aria-label={
            isStandby
              ? "No active headcount quota"
              : `Active ${totalActivePlantilla}, Pipeline ${totalHrEmplocPending}, Vacant ${totalOpenVacancies}`
          }
        >
          {!isStandby && (
            <>
              <div
                style={{ width: `${activePct.toFixed(1)}%` }}
                className="bg-emerald-500 transition-all duration-300"
                title={`Active Plantilla: ${totalActivePlantilla}`}
              />
              <div
                style={{ width: `${pipelinePct.toFixed(1)}%` }}
                className="bg-sky-500 transition-all duration-300"
                title={`HR Pipeline: ${totalHrEmplocPending}`}
              />
              <div
                style={{ width: `${vacancyPct.toFixed(1)}%` }}
                className="bg-rose-500 transition-all duration-300"
                title={`Open Vacancies: ${totalOpenVacancies}`}
              />
            </>
          )}
        </div>
      </div>

      {/* 4-Pillar Metric Strip */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Link
          href="/plantilla"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
            Active Plantilla
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
            {totalActivePlantilla.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/hr-emploc"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <span className="h-2 w-2 rounded-full bg-sky-500" aria-hidden="true" />
            HR Pipeline
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
            {totalHrEmplocPending.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/vacancy"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
            Open Vacancies
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
            {totalOpenVacancies.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/cencom"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <Users className="h-3 w-3 text-text-muted" aria-hidden="true" />
            Required Quota
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
            {totalScopedDemand.toLocaleString()}
          </div>
        </Link>
      </div>

      {/* Compressed Workforce Pressure Strip */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3 text-xs tabular-nums">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            aging90PlusCount > 0
              ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          }`}
        >
          {aging90PlusCount > 0 ? (
            <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          90+d SLA Risk: <strong>{aging90PlusCount}</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            attritionRatePct > 5
              ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          }`}
        >
          <UserMinus className="h-3 w-3" aria-hidden="true" />
          Attrition: <strong>{attritionRatePct.toFixed(1)}%</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            onLeaveCount > 5
              ? "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300"
              : "border-border-subtle bg-surface-muted text-text-secondary"
          }`}
        >
          <Clock className="h-3 w-3" aria-hidden="true" />
          On Leave: <strong>{onLeaveCount}</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            forDeactivationCount > 0
              ? "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300"
          }`}
        >
          {forDeactivationCount > 0 ? (
            <AlertTriangle className="h-3 w-3 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          For Deac: <strong>{forDeactivationCount}</strong>
        </span>
      </div>
    </section>
  );
}
