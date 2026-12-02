"use client";

import Link from "next/link";
import {
  ArrowRight,
  CheckSquare,
  DatabaseZap,
  FileSpreadsheet,
  KeyRound,
  Lock,
  ShieldAlert,
  Users,
} from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { RequestCategoryKey } from "@/lib/queries/requests";

export interface ExecutiveGovernanceTabProps {
  variant: "super_admin" | "head_admin";
  ghostEmployeeCount: number;
  totalReconciledApprovals: number;
  requestCounts: Record<RequestCategoryKey, number> | undefined;
  securityEventCount: number | null;
}

const APPROVAL_PILLS: Array<{
  key: RequestCategoryKey;
  label: string;
  saOnly?: boolean;
}> = [
  { key: "new_stores", label: "New Stores" },
  { key: "headcount", label: "Headcount" },
  { key: "position_requests", label: "Positions" },
  { key: "coverage", label: "Coverage" },
  { key: "rollbacks", label: "Rollbacks" },
  { key: "account_archives", label: "Account Archives", saOnly: true },
];

export function ExecutiveGovernanceTab({
  variant,
  ghostEmployeeCount,
  totalReconciledApprovals,
  requestCounts,
  securityEventCount,
}: ExecutiveGovernanceTabProps) {
  const isSuperAdmin = variant === "super_admin";
  const accountRequestCount = requestCounts?.account_requests ?? 0;

  const visiblePills = APPROVAL_PILLS.filter(
    (p) => (!p.saOnly || isSuperAdmin) && (requestCounts?.[p.key] ?? 0) > 0
  );

  return (
    <section
      aria-label={isSuperAdmin ? "Governance and Security Controls" : "Executive Approvals"}
      className="grid grid-cols-1 gap-4 md:grid-cols-2"
    >
      {/* 1. MIKA Masterfile Synchronization — Strictly Super Admin only */}
      {isSuperAdmin && (
        <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-5 shadow-2xs">
          <div>
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-50 text-brand-600 dark:bg-brand-950/40 dark:text-brand-400">
                  <FileSpreadsheet className="h-5 w-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-text-primary">
                    MIKA Masterfile Synchronization
                  </h3>
                  <p className="mt-0.5 text-xs text-text-muted">
                    Upload weekly MIKA biometric sheets and cross-check active Plantilla
                  </p>
                </div>
              </div>
              <StatusBadge variant="info" text="SA ONLY" />
            </div>
          </div>

          <div className="mt-5 flex items-center justify-between border-t border-border-subtle pt-3.5">
            <span className="text-xs text-text-muted">
              Biometric ingestion &amp; Plantilla parity
            </span>
            <Link
              href="/more?tab=data_control&subtab=batch_imports&import=mika"
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-xs font-semibold text-white shadow-2xs transition-colors hover:bg-brand-700 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span>Sync MIKA</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}

      {/* 2. Executive Request Center (SA & HA) */}
      <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-5 shadow-2xs">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted text-brand-500">
                <CheckSquare className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-primary">
                  Executive Request Center
                </h3>
                <p className="mt-0.5 text-xs text-text-muted">
                  Review new store openings, headcount quotas, coverage, and position requests
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge variant="neutral" text="AUTHORITY" />
              <StatusBadge
                variant={totalReconciledApprovals > 0 ? "warning" : "success"}
                text={`${totalReconciledApprovals} Pending`}
                className="tabular-nums"
              />
            </div>
          </div>

          {visiblePills.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5">
              {visiblePills.map((pill) => (
                <Link
                  key={pill.key}
                  href={`/approvals?tab=${pill.key}`}
                  className="inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-muted/60 px-2.5 py-1 text-[11px] font-semibold text-text-secondary hover:bg-surface-hover hover:text-text-primary transition-colors tabular-nums"
                >
                  <span>{pill.label}</span>
                  <span className="text-text-primary">{requestCounts?.[pill.key] ?? 0}</span>
                </Link>
              ))}
            </div>
          )}
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-border-subtle pt-3.5">
          <span className="text-xs text-text-muted">
            12 functional approval queues
          </span>
          <Link
            href="/approvals"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/50 px-3.5 py-2 text-xs font-semibold text-text-primary shadow-2xs transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <span>Open Request Center</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* 3. Account Access Approvals (SA & HA) */}
      <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-5 shadow-2xs">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted text-brand-500">
                <Users className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-primary">
                  Account Access Approvals
                </h3>
                <p className="mt-0.5 text-xs text-text-muted">
                  Approve pending user sign-up requests and manage account scope assignments
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <StatusBadge variant="info" text="ACCESS" />
              <StatusBadge
                variant={accountRequestCount > 0 ? "warning" : "success"}
                text={`${accountRequestCount} Pending`}
                className="tabular-nums"
              />
            </div>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3.5">
          <Link
            href="/users"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-xs font-semibold text-text-secondary transition-colors hover:bg-surface-hover hover:text-text-primary"
          >
            User Management
          </Link>
          <Link
            href="/approvals?tab=account_requests"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/50 px-3.5 py-2 text-xs font-semibold text-text-primary shadow-2xs transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <span>Review User Signups</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* 4. Ghost Employee Hygiene (SA & HA) */}
      <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-5 shadow-2xs">
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted text-amber-600 dark:text-amber-400">
                <ShieldAlert className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-primary">
                  Ghost Employee Hygiene
                </h3>
                <p className="mt-0.5 text-xs text-text-muted">
                  Resolve Type A unregistered &amp; Type B inactive anomalies within 7-day SLA
                </p>
              </div>
            </div>
            <StatusBadge
              variant={ghostEmployeeCount > 0 ? "danger" : "success"}
              text={`${ghostEmployeeCount} CASES`}
              className="tabular-nums shrink-0"
            />
          </div>
        </div>

        <div className="mt-5 flex items-center justify-between border-t border-border-subtle pt-3.5">
          <span className="text-xs text-text-muted">
            MIKA &amp; Plantilla anomaly resolution
          </span>
          <Link
            href="/more?tab=data_control&subtab=operations&tool=ghost_detection"
            className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/50 px-3.5 py-2 text-xs font-semibold text-text-primary shadow-2xs transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <span>Investigate Ghost Cases</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {/* 5. Security & Audit Center — Strictly Super Admin only */}
      {isSuperAdmin && (
        <div className="flex flex-col justify-between rounded-2xl border border-border-default bg-surface-card p-5 shadow-2xs md:col-span-2">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-muted text-brand-500">
                <Lock className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <h3 className="text-sm font-semibold text-text-primary">
                  Security &amp; Audit Center
                </h3>
                <p className="mt-0.5 text-xs text-text-muted tabular-nums">
                  {securityEventCount ?? 0} access events recorded today · Inspect audit trail &amp; RBAC permission overrides
                </p>
              </div>
            </div>
            <StatusBadge variant="info" text="SA GOVERNANCE" />
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2.5 border-t border-border-subtle pt-3.5">
            <Link
              href="/rbac"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-card px-3.5 py-2 text-xs font-semibold text-text-primary shadow-2xs transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <KeyRound className="h-3.5 w-3.5 text-text-muted" aria-hidden="true" />
              <span>RBAC Matrix</span>
            </Link>
            <Link
              href="/more?tab=audit&open=audit_logs"
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/50 px-3.5 py-2 text-xs font-semibold text-text-primary shadow-2xs transition-colors hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <DatabaseZap className="h-3.5 w-3.5 text-brand-500" aria-hidden="true" />
              <span>Audit Logs</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
