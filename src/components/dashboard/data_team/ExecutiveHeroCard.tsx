"use client";

import Link from "next/link";
import { CheckCircle2, AlertTriangle, Clock, UserMinus, Users } from "lucide-react";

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
  let statusPillClass = "border-slate-400/30 bg-slate-500/25 text-slate-200";

  if (!isStandby) {
    if (avgFillRatePct >= 100) {
      statusLabel = "Healthy";
      statusPillClass = "border-emerald-400/30 bg-emerald-500/20 text-emerald-200";
    } else if (avgFillRatePct >= 95) {
      statusLabel = "At Risk";
      statusPillClass = "border-amber-400/30 bg-amber-500/20 text-amber-200";
    } else {
      statusLabel = "Critical";
      statusPillClass = "border-rose-400/30 bg-rose-500/20 text-rose-200";
    }
  }

  return (
    <section
      aria-label="Manpower Fulfillment Rate overview"
      className="rounded-2xl border border-white/10 bg-gradient-to-br from-[#0E2C5C] to-[#0A2349] p-5 sm:p-6 text-white shadow-xs"
    >
      {/* Top Row: MFR Headline & Coverage Ratio */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Manpower Fulfillment Rate (MFR)
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-3xl sm:text-4xl font-bold tracking-tight tabular-nums text-white">
              {isLoading ? "—" : isStandby ? "N/A" : `${avgFillRatePct.toFixed(1)}%`}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusPillClass}`}
            >
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="text-left sm:text-right tabular-nums">
          <div className="text-sm font-semibold text-white">
            {coveredCount.toLocaleString()} / {totalScopedDemand.toLocaleString()} active + pipeline
          </div>
          <div className="mt-0.5 text-xs text-slate-300">
            Target Quota: {totalScopedDemand.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Multi-Segment Progress Bar */}
      <div className="mt-4">
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/15"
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
                className="bg-emerald-400 transition-all duration-300"
                title={`Active Plantilla: ${totalActivePlantilla}`}
              />
              <div
                style={{ width: `${pipelinePct.toFixed(1)}%` }}
                className="bg-sky-400 transition-all duration-300"
                title={`HR Pipeline: ${totalHrEmplocPending}`}
              />
              <div
                style={{ width: `${vacancyPct.toFixed(1)}%` }}
                className="bg-rose-400 transition-all duration-300"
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
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
            Active Plantilla
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-white">
            {totalActivePlantilla.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/hr-emploc"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <span className="h-2 w-2 rounded-full bg-sky-400" aria-hidden="true" />
            HR Pipeline
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-white">
            {totalHrEmplocPending.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/vacancy"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <span className="h-2 w-2 rounded-full bg-rose-400" aria-hidden="true" />
            Open Vacancies
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-white">
            {totalOpenVacancies.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/cencom"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <Users className="h-3 w-3 text-slate-300" aria-hidden="true" />
            Required Quota
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-white">
            {totalScopedDemand.toLocaleString()}
          </div>
        </Link>
      </div>

      {/* Compressed Workforce Pressure Strip */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3 text-xs tabular-nums">
        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            aging90PlusCount > 0
              ? "border-rose-400/30 bg-rose-500/20 text-rose-100"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100"
          }`}
        >
          {aging90PlusCount > 0 ? (
            <AlertTriangle className="h-3 w-3 text-rose-300" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-emerald-300" aria-hidden="true" />
          )}
          90+d SLA Risk: <strong>{aging90PlusCount}</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            attritionRatePct > 5
              ? "border-amber-400/30 bg-amber-500/20 text-amber-100"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100"
          }`}
        >
          <UserMinus className="h-3 w-3" aria-hidden="true" />
          Attrition: <strong>{attritionRatePct.toFixed(1)}%</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            onLeaveCount > 5
              ? "border-amber-400/30 bg-amber-500/20 text-amber-100"
              : "border-white/15 bg-white/10 text-slate-200"
          }`}
        >
          <Clock className="h-3 w-3" aria-hidden="true" />
          On Leave: <strong>{onLeaveCount}</strong>
        </span>

        <span
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-medium ${
            forDeactivationCount > 0
              ? "border-rose-400/30 bg-rose-500/20 text-rose-100"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100"
          }`}
        >
          {forDeactivationCount > 0 ? (
            <AlertTriangle className="h-3 w-3 text-rose-300" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3 w-3 text-emerald-300" aria-hidden="true" />
          )}
          For Deac: <strong>{forDeactivationCount}</strong>
        </span>
      </div>
    </section>
  );
}
