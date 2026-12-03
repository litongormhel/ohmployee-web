"use client";

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock, TrendingUp } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";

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
  let statusVariant: "success" | "warning" | "danger" | "neutral" = "neutral";
  if (!isStandby) {
    if (mfrPct >= 100) {
      statusLabel = "Healthy";
      statusVariant = "success";
    } else if (mfrPct >= 95) {
      statusLabel = "At Risk";
      statusVariant = "warning";
    } else {
      statusLabel = "Critical";
      statusVariant = "danger";
    }
  }

  const sparklinePoints = buildSparklinePoints(isStandby ? 0 : mfrPct);

  return (
    <section
      aria-label="Operations Workforce Health MFR"
      className="rounded-2xl border border-border-default bg-surface-card p-5 sm:p-6 text-text-primary shadow-2xs"
    >
      {/* Top Row: MFR Headline + Clickable 7-Day Sparkline */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            Workforce Health (MFR)
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-3">
            <span className="text-3xl sm:text-4xl font-bold tracking-tight tabular-nums text-text-primary">
              {isLoading ? "—" : isStandby ? "N/A" : `${mfrPct.toFixed(1)}%`}
            </span>
            <StatusBadge variant={statusVariant} text={statusLabel} />
          </div>
        </div>

        <button
          type="button"
          onClick={() => onJumpToTab("trend")}
          className="inline-flex items-center gap-2.5 rounded-xl border border-border-default bg-surface-muted/60 px-3 py-2 text-xs font-semibold text-teal-700 dark:text-teal-300 transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
        >
          <svg
            width="64"
            height="26"
            viewBox="0 0 64 26"
            className="overflow-visible text-teal-600 dark:text-teal-400"
            aria-hidden="true"
          >
            <polyline
              fill="none"
              stroke="currentColor"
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
          className="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-muted"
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
                className="bg-emerald-500 transition-all duration-300"
                title={`Actual (Filled): ${actual}`}
              />
              <div
                style={{ width: `${pipelinePct.toFixed(1)}%` }}
                className="bg-sky-500 transition-all duration-300"
                title={`HR Pipeline: ${pipeline}`}
              />
              <div
                style={{ width: `${vacantPct.toFixed(1)}%` }}
                className={`${
                  mfrPct >= 95 ? "bg-amber-500" : "bg-rose-500"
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
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
            Actual (Filled)
          </div>
          <div className="mt-1 text-xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {actual.toLocaleString()}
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
          <div className="mt-1 text-xl font-bold tabular-nums text-sky-700 dark:text-sky-400">
            {pipeline.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/vacancy?tab=open"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-text-muted">
            <span className="h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
            Vacant
          </div>
          <div
            className={`mt-1 text-xl font-bold tabular-nums ${
              vacant > 0
                ? "text-rose-700 dark:text-rose-400"
                : "text-text-primary"
            }`}
          >
            {vacant.toLocaleString()}
          </div>
        </Link>

        <Link
          href="/plantilla?view=store"
          className="rounded-xl border border-border-subtle bg-surface-muted/60 px-3.5 py-2.5 transition-colors duration-200 hover:border-border-default hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <div className="text-[11px] font-medium text-text-muted">Required HC</div>
          <div className="mt-1 text-xl font-bold tabular-nums text-text-primary">
            {required.toLocaleString()}
          </div>
        </Link>
      </div>

      {/* 4-Pill Coverage Risk Strip */}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-border-subtle pt-3 text-xs tabular-nums">
        <button
          type="button"
          onClick={onOpenCriticalStores}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 ${
            criticalStoresCount > 0
              ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100 dark:border-rose-800/60 dark:bg-rose-950/40 dark:text-rose-300 dark:hover:bg-rose-950/70"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70"
          }`}
        >
          {criticalStoresCount > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>Critical Stores:</span>
          <strong>{criticalStoresCount}</strong>
        </button>

        <button
          type="button"
          onClick={() => onJumpToTab("hrco")}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 ${
            vacant > 0
              ? "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70"
          }`}
        >
          {vacant > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>Open Vacancies:</span>
          <strong>{vacant}</strong>
        </button>

        <button
          type="button"
          onClick={() => onJumpToTab("aging")}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 ${
            slaRiskCount > 0
              ? "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70"
          }`}
        >
          {slaRiskCount > 0 ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>SLA Risk (&gt;30d):</span>
          <strong>{slaRiskCount}</strong>
        </button>

        <Link
          href="/plantilla?status=on_leave"
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1.5 font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 ${
            onLeaveCount > 0
              ? "border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/70"
              : "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70"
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
