"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CheckSquare,
  ShieldAlert,
} from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";

export interface ExecutiveTriageDeckProps {
  ghostEmployeeCount: number;
  totalReconciledApprovals: number;
  accountRequestCount: number;
  activeSlaBreaches: number;
  aging90PlusCount: number;
  onJumpToTab: (tab: "overview" | "governance") => void;
  onInspectSla: () => void;
}

export function ExecutiveTriageDeck({
  ghostEmployeeCount,
  totalReconciledApprovals,
  accountRequestCount,
  activeSlaBreaches,
  aging90PlusCount,
  onJumpToTab,
  onInspectSla,
}: ExecutiveTriageDeckProps) {
  const hasGhost = ghostEmployeeCount > 0;
  const hasApprovals = totalReconciledApprovals > 0;
  const hasSlaBreach = activeSlaBreaches > 0 || aging90PlusCount > 0;

  if (!hasGhost && !hasApprovals && !hasSlaBreach) {
    return (
      <section
        aria-label="Operational health triage"
        className="flex items-center justify-between gap-3 rounded-xl border border-status-success-border bg-status-success-bg px-4 py-3 text-status-success-text"
      >
        <div className="flex items-center gap-2.5 text-xs sm:text-sm font-semibold">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>All operational lanes healthy — 0 active breaches</span>
        </div>
        <StatusBadge variant="success" text="Healthy" />
      </section>
    );
  }

  const slaDisplayCount = activeSlaBreaches > 0 ? activeSlaBreaches : aging90PlusCount;

  return (
    <section
      aria-label="Priority executive triage alerts"
      className="grid grid-cols-1 gap-3 md:grid-cols-3"
    >
      {hasGhost && (
        <Link
          href="/more?tab=data_control&subtab=operations&tool=ghost_detection"
          className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-red-500 bg-surface-card px-4 py-3 shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <ShieldAlert className="h-4 w-4 shrink-0 text-red-500" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-text-primary tabular-nums">
                  {ghostEmployeeCount} ghost employee {ghostEmployeeCount === 1 ? "case" : "cases"}
                </span>
                <StatusBadge variant="danger" text="Breached" />
              </div>
              <p className="mt-0.5 truncate text-xs text-text-muted">
                Unmatched biometric/legacy records pending hygiene
              </p>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
            aria-hidden="true"
          />
        </Link>
      )}

      {hasApprovals && (
        <div className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-brand-500 bg-surface-card px-4 py-3 shadow-2xs transition-colors duration-200 hover:bg-surface-hover">
          <button
            type="button"
            onClick={() => onJumpToTab("governance")}
            className="flex flex-1 items-center gap-2.5 min-w-0 text-left cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 rounded-md"
          >
            <CheckSquare className="h-4 w-4 shrink-0 text-brand-500" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-text-primary tabular-nums">
                  {totalReconciledApprovals} pending {totalReconciledApprovals === 1 ? "approval" : "approvals"}
                </span>
                <StatusBadge variant="info" text="Queued" />
              </div>
              <p className="mt-0.5 truncate text-xs text-text-muted tabular-nums">
                {accountRequestCount > 0
                  ? `Includes ${accountRequestCount} account sign-up ${accountRequestCount === 1 ? "request" : "requests"}`
                  : "Executive review queues awaiting action"}
              </p>
            </div>
          </button>
          <Link
            href="/approvals"
            className="shrink-0 rounded-lg border border-border-default bg-surface-muted/60 px-2.5 py-1 text-xs font-semibold text-text-primary hover:bg-surface-hover transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            Review
          </Link>
        </div>
      )}

      {hasSlaBreach && (
        <button
          type="button"
          onClick={onInspectSla}
          className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-amber-500 bg-surface-card px-4 py-3 text-left shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-text-primary tabular-nums">
                  {slaDisplayCount} active SLA {slaDisplayCount === 1 ? "breach" : "breaches"}
                </span>
                <StatusBadge variant="danger" text="Action Required" />
              </div>
              <p className="mt-0.5 truncate text-xs text-text-muted tabular-nums">
                {aging90PlusCount > 0
                  ? `${aging90PlusCount} vacancies aging 90+ days`
                  : "Pending movements or vacancy SLA breaches"}
              </p>
            </div>
          </div>
          <ArrowRight
            className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
            aria-hidden="true"
          />
        </button>
      )}
    </section>
  );
}
