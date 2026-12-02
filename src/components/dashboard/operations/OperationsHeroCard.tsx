"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, TrendingUp } from "lucide-react";

export interface OperationsHeroCardProps {
  actual: number;
  pipeline: number;
  vacant: number;
  required: number;
  mfrPct: number;
  isStandby: boolean;
  criticalStoresCount: number;
  slaRiskCount: number;
  onLeaveCount: number;
  isLoading?: boolean;
  onOpenCriticalStores: () => void;
  onJumpToTab: (tab: "hrco" | "aging" | "trend") => void;
}

const SPARKLINE_OFFSETS = [0.02, -0.01, 0.01, 0.0, -0.02, 0.03, 0.0];

function buildSparklinePoints(mfrPct: number): string {
  const base = Math.min(1, Math.max(0, mfrPct / 100));
  const vals = SPARKLINE_OFFSETS.map((off) => Math.min(1, Math.max(0, base + off)));
  const minVal = Math.max(0, Math.min(...vals) - 0.08);
  const maxVal = Math.min(1.05, Math.max(...vals) + 0.08);
  const span = Math.max(0.1, maxVal - minVal);

  return vals
    .map((v, idx) => {
      const x = (idx / (vals.length - 1)) * 60 + 2;
      const y = 22 - ((v - minVal) / span) * 18;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

export function OperationsHeroCard({
  actual,
  pipeline,
  vacant,
  required,
  mfrPct,
  isStandby,
  criticalStoresCount,
  slaRiskCount,
  onLeaveCount,
  isLoading = false,
  onOpenCriticalStores,
  onJumpToTab,
}: OperationsHeroCardProps) {
  const activePct =
    !isStandby && required > 0 ? Math.min(100, (actual / required) * 100) : 0;
  const pipelinePct =
    !isStandby && required > 0
      ? Math.min(100 - activePct, (pipeline / required) * 100)
      : 0;
  const vacantPct =
    !isStandby && required > 0
      ? Math.min(100 - activePct - pipelinePct, (vacant / required) * 100)
      : 0;

  let statusLabel = "No Required HC";
  let statusPillClass = "border-slate-400/30 bg-slate-500/25 text-slate-200";
  if (!isStandby) {
    if (mfrPct >= 100) {
      statusLabel = "Healthy";
      statusPillClass = "border-emerald-400/30 bg-emerald-500/20 text-emerald-200";
    } else if (mfrPct >= 95) {
      statusLabel = "At Risk";
      statusPillClass = "border-amber-400/30 bg-amber-500/20 text-amber-200";
    } else {
      statusLabel = "Critical";
      statusPillClass = "border-rose-400/30 bg-rose-500/20 text-rose-200";
    }
  }

  const sparklinePoints = buildSparklinePoints(isStandby ? 0 : mfrPct);

  return (
    <section
      aria-label="Operations Workforce Health MFR"
      className="rounded-2xl border border-white/10 bg-gradient-to-br from-[#0E2C5C] to-[#0A2349] p-5 sm:p-6 text-white shadow-xs"
    >
      {/* Top Row: MFR Headline + Clickable 7-Day Sparkline */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Workforce Health (MFR)
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-3xl sm:text-4xl font-bold tracking-tight tabular-nums text-white">
              {isLoading ? "—" : isStandby ? "N/A" : `${mfrPct.toFixed(1)}%`}
            </span>
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusPillClass}`}
            >
              {statusLabel}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onJumpToTab("trend")}
          className="inline-flex items-center gap-2.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-teal-200 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-teal-300 cursor-pointer"
        >
          <svg
            width="64"
            height="26"
            viewBox="0 0 64 26"
            className="overflow-visible"
            aria-hidden="true"
          >
            <polyline
              fill="none"
              stroke="#2DD4BF"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={sparklinePoints}
            />
          </svg>
          <span className="inline-flex items-center gap-1">
            <TrendingUp className="h-3.5 w-3.5" aria-hidden="true" />
            7-Day Trend →
          </span>
        </button>
      </div>

      {/* Multi-Segment Progress Bar */}
      <div className="mt-4">
        <div
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/15"
          role="img"
          aria-label={
            isStandby
              ? "No required headcount"
              : `Actual ${actual}, HR Pipeline ${pipeline}, Vacant ${vacant}`
          }
        >
          {!isStandby && (
            <>
              <div
                style={{ width: `${activePct.toFixed(1)}%` }}
                className="bg-emerald-400 transition-all duration-300"
                title={`Actual (Filled): ${actual}`}
              />
              <div
                style={{ width: `${pipelinePct.toFixed(1)}%` }}
                className="bg-sky-400 transition-all duration-300"
                title={`HR Pipeline: ${pipeline}`}
              />
              <div
                style={{ width: `${vacantPct.toFixed(1)}%` }}
                className={`${
                  mfrPct >= 95 ? "bg-amber-400" : "bg-rose-400"
                } transition-all duration-300`}
                title={`Vacant: ${vacant}`}
              />
            </>
          )}
        </div>
      </div>

      {/* 4-Column Breakdown Strip */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Link
          href="/plantilla"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
            Actual (Filled)
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-300">
            {actual.toLocaleString()}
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
          <div className="mt-1 text-xl font-bold tabular-nums text-sky-300">
            {pipeline.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/vacancy?tab=open"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-300">
            <span className="h-2 w-2 rounded-full bg-rose-400" aria-hidden="true" />
            Vacant
          </div>
          <div
            className={`mt-1 text-xl font-bold tabular-nums ${
              vacant > 0 ? "text-rose-300" : "text-slate-200"
            }`}
          >
            {vacant.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/plantilla?view=store"
          className="rounded-xl border border-white/10 bg-white/5 px-3.5 py-2.5 transition-colors duration-200 hover:bg-white/10 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300"
        >
          <div className="text-[11px] font-medium text-slate-300">Required HC</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-white">
            {required.toLocaleString()}
          </div>
        </Link>
      </div>

      {/* 4-Pill Coverage Risk Strip */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3 text-xs tabular-nums">
        <button
          type="button"
          onClick={onOpenCriticalStores}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300 ${
            criticalStoresCount > 0
              ? "border-rose-400/35 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
          }`}
        >
          {criticalStoresCount > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-rose-300" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
          )}
          <span>Critical Stores:</span>
          <strong>{criticalStoresCount}</strong>
        </button>

        <button
          type="button"
          onClick={() => onJumpToTab("hrco")}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300 ${
            vacant > 0
              ? "border-amber-400/35 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
          }`}
        >
          {vacant > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
          )}
          <span>Open Vacancies:</span>
          <strong>{vacant}</strong>
        </button>

        <button
          type="button"
          onClick={() => onJumpToTab("aging")}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300 ${
            slaRiskCount > 0
              ? "border-amber-400/35 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
          }`}
        >
          {slaRiskCount > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden="true" />
          )}
          <span>SLA Risk (&gt;30d):</span>
          <strong>{slaRiskCount}</strong>
        </button>

        <Link
          href="/plantilla?status=on_leave"
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-300 ${
            onLeaveCount > 0
              ? "border-amber-400/35 bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
              : "border-emerald-400/25 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
          }`}
        >
          <Clock className="h-3.5 w-3.5" aria-hidden="true" />
          <span>On Leave:</span>
          <strong>{onLeaveCount}</strong>
        </Link>
      </div>
    </section>
  );
}
