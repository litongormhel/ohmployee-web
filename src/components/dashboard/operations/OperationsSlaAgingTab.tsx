"use client";

import Link from "next/link";
import { ArrowRight, CheckCircle2, Clock } from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";
import type { DashboardStoreAgingItem } from "@/lib/queries/dashboard";

export interface OperationsSlaAgingTabProps {
  storeAging: DashboardStoreAgingItem[];
  isLoading: boolean;
  canViewCencom: boolean;
  onViewAll: () => void;
}

function agingVariant(days: number): "danger" | "warning" | "success" {
  if (days >= 90) return "danger";
  if (days >= 30) return "warning";
  return "success";
}

export function OperationsSlaAgingTab({
  storeAging,
  isLoading,
  canViewCencom,
  onViewAll,
}: OperationsSlaAgingTabProps) {
  const topFive = storeAging.slice(0, 5);

  return (
    <section
      aria-label="SLA Aging Top 5 Stores"
      className="overflow-hidden rounded-2xl border border-border-default bg-surface-card shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle p-4 sm:p-5">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-surface-muted text-brand-500">
            <Clock className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              SLA Aging (Top 5 Stores)
            </h2>
            <p className="text-xs text-text-muted">
              Oldest active vacancy aging per store (v_dashboard_store_aging)
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {canViewCencom && (
            <Link
              href="/cencom?tab=target_deployment"
              className="rounded-lg border border-border-default bg-surface-card px-3 py-1.5 text-xs font-semibold text-brand-500 hover:bg-surface-hover transition-colors"
            >
              Target Deployment →
            </Link>
          )}
          {storeAging.length > 0 && (
            <button
              type="button"
              onClick={onViewAll}
              className="inline-flex items-center gap-1 rounded-lg border border-border-default bg-surface-muted/50 px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
            >
              <span>View All ({storeAging.length})</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {isLoading ? (
        <div className="p-8 text-center text-sm text-text-muted">
          Loading store SLA aging...
        </div>
      ) : topFive.length === 0 ? (
        <div className="flex flex-col items-center justify-center p-8 text-center">
          <CheckCircle2 className="h-8 w-8 text-brand-500 mb-2" aria-hidden="true" />
          <p className="text-sm font-semibold text-text-primary">
            No active open vacancies in your store scope
          </p>
          <p className="mt-0.5 text-xs text-text-muted">
            All stores in this scope are currently staffed
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border-subtle">
          {topFive.map((item, idx) => (
            <li
              key={item.store}
              className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-surface-hover sm:px-5"
            >
              <div className="flex items-center gap-3 min-w-0">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-surface-muted text-xs font-bold text-text-secondary tabular-nums">
                  {idx + 1}
                </span>
                <span className="truncate text-sm font-semibold text-text-primary">
                  {item.store}
                </span>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <StatusBadge
                  variant={agingVariant(item.daysOpen)}
                  text={`${item.daysOpen}d open`}
                  className="tabular-nums"
                />
                <Link
                  href={`/vacancy?tab=open&search=${encodeURIComponent(item.store)}`}
                  className="rounded-lg border border-border-default bg-surface-card px-2.5 py-1 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover transition-colors"
                >
                  Inspect →
                </Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
