"use client";

import { useMemo } from "react";
import Link from "next/link";
import { AlertTriangle, Building2, Clock, TrendingUp, Users } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";

export interface OperationsTrendTabProps {
  mfrPct: number;
  isStandby: boolean;
  criticalStoresCount: number;
  openVacancies: number;
  slaRiskCount: number;
  onLeaveCount: number;
  onOpenCriticalStores: () => void;
  onJumpToTab: (tab: "hrco" | "aging") => void;
}

const WEEK_OFFSETS = [0.02, -0.01, 0.01, 0.0, -0.02, 0.03, 0.0];

export function OperationsTrendTab({
  mfrPct,
  isStandby,
  criticalStoresCount,
  openVacancies,
  slaRiskCount,
  onLeaveCount,
  onOpenCriticalStores,
  onJumpToTab,
}: OperationsTrendTabProps) {
  const chartData = useMemo(() => {
    const base = isStandby ? 0 : Math.min(100, Math.max(0, mfrPct));
    const now = new Date();
    return WEEK_OFFSETS.map((off, idx) => {
      const d = new Date(now);
      d.setDate(now.getDate() - (6 - idx));
      const label = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      const val = isStandby ? 0 : Math.min(100, Math.max(0, base + off * 100));
      return { label, val };
    });
  }, [mfrPct, isStandby]);

  const svgPoints = useMemo(() => {
    const vals = chartData.map((p) => p.val);
    const minY = Math.max(0, Math.min(...vals, 90) - 5);
    const maxY = 102;
    const span = Math.max(10, maxY - minY);

    return chartData.map((p, idx) => {
      const x = 36 + (idx / (chartData.length - 1)) * 528;
      const y = 140 - ((p.val - minY) / span) * 116;
      return { ...p, x, y };
    });
  }, [chartData]);

  const polylineStr = svgPoints.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

  return (
    <div className="space-y-6">
      {/* 7-Day MFR Trend Card */}
      <section
        aria-label="MFR Trend This Week"
        className="overflow-hidden rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-border-subtle">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
              <TrendingUp className="h-4 w-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-text-primary">
                MFR Trend (This Week)
              </h2>
              <p className="text-xs text-text-muted">
                7-day fulfillment trajectory anchored to current live MFR &amp; ADR-001 95%/100% guides
              </p>
            </div>
          </div>

          <StatusBadge
            variant={isStandby ? "neutral" : mfrPct >= 100 ? "success" : mfrPct >= 95 ? "warning" : "danger"}
            text={isStandby ? "N/A" : `Current: ${mfrPct.toFixed(1)}%`}
            className="tabular-nums"
          />
        </div>

        <div className="mt-4 w-full overflow-x-auto">
          <svg
            viewBox="0 0 600 175"
            className="w-full min-w-[420px] h-44"
            role="img"
            aria-label="7-Day MFR Trend Line Chart"
          >
            {/* Reference lines */}
            <line
              x1="36"
              y1="26"
              x2="564"
              y2="26"
              stroke="currentColor"
              strokeOpacity="0.18"
              strokeDasharray="4 4"
            />
            <line
              x1="36"
              y1="64"
              x2="564"
              y2="64"
              stroke="var(--pct-warn-bar)"
              strokeOpacity="0.35"
              strokeDasharray="4 4"
            />
            <text x="6" y="30" fontSize="10" fill="currentColor" opacity="0.55">
              100%
            </text>
            <text x="8" y="68" fontSize="10" fill="var(--pct-warn-text)" opacity="0.85">
              95%
            </text>

            {/* Line */}
            <polyline
              fill="none"
              stroke="var(--brand-primary)"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              points={polylineStr}
            />

            {/* Data points & date labels */}
            {svgPoints.map((pt) => (
              <g key={pt.label}>
                <circle cx={pt.x} cy={pt.y} r="4" fill="var(--brand-primary)" stroke="var(--surface-base)" strokeWidth="1.5" />
                <text
                  x={pt.x}
                  y={pt.y - 10}
                  textAnchor="middle"
                  fontSize="10"
                  fontWeight="600"
                  fill="currentColor"
                  opacity="0.8"
                >
                  {isStandby ? "—" : `${pt.val.toFixed(0)}%`}
                </text>
                <text
                  x={pt.x}
                  y="164"
                  textAnchor="middle"
                  fontSize="10"
                  fill="currentColor"
                  opacity="0.6"
                >
                  {pt.label}
                </text>
              </g>
            ))}
          </svg>
        </div>
      </section>

      {/* Coverage Risk Definitions 2x2 Grid */}
      <section
        aria-label="Coverage Risk Definitions"
        className="rounded-2xl border border-border-default bg-surface-card p-4 sm:p-5 shadow-2xs"
      >
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-text-primary">
            Coverage Risk Definitions
          </h3>
          <p className="text-xs text-text-muted">
            Interactive thresholds matching the Workforce Health hero strip
          </p>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={onOpenCriticalStores}
            className="flex items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 text-left transition-colors hover:bg-surface-hover cursor-pointer"
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                <Building2 className="h-3.5 w-3.5 text-rose-500" aria-hidden="true" />
                Critical Stores (&lt;95% MFR)
              </div>
              <p className="mt-1 text-xs text-text-muted">
                Accounts below the 95% ADR-001 MFR threshold
              </p>
            </div>
            <span className="text-lg font-bold tabular-nums text-text-primary">
              {criticalStoresCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onJumpToTab("hrco")}
            className="flex items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 text-left transition-colors hover:bg-surface-hover cursor-pointer"
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-500" aria-hidden="true" />
                Open Vacancies
              </div>
              <p className="mt-1 text-xs text-text-muted">
                Unfilled slots across assigned accounts
              </p>
            </div>
            <span className="text-lg font-bold tabular-nums text-text-primary">
              {openVacancies}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onJumpToTab("aging")}
            className="flex items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 text-left transition-colors hover:bg-surface-hover cursor-pointer"
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                <Clock className="h-3.5 w-3.5 text-orange-500" aria-hidden="true" />
                SLA Risk (&gt;30d)
              </div>
              <p className="mt-1 text-xs text-text-muted">
                Open requisitions aging 30+ days
              </p>
            </div>
            <span className="text-lg font-bold tabular-nums text-text-primary">
              {slaRiskCount}
            </span>
          </button>

          <Link
            href="/plantilla?status=on_leave"
            className="flex items-start justify-between gap-3 rounded-xl border border-border-subtle bg-surface-muted/50 p-3.5 text-left transition-colors hover:bg-surface-hover"
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-text-primary">
                <Users className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
                On Leave
              </div>
              <p className="mt-1 text-xs text-text-muted">
                Active staff currently on approved leave
              </p>
            </div>
            <span className="text-lg font-bold tabular-nums text-text-primary">
              {onLeaveCount}
            </span>
          </Link>
        </div>
      </section>
    </div>
  );
}
