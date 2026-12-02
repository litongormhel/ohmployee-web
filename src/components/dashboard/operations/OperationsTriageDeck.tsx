"use client";

import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  UserCheck,
  UserX,
} from "lucide-react";
import { StatusBadge } from "@/components/ui/StatusBadge";

export interface OperationsTriageDeckProps {
  isHrco: boolean;
  correctionCount: number;
  endorsedCount: number;
  unassignedVacant: number;
  slaRiskCount: number;
  onJumpToHrcoUnassigned: () => void;
  onJumpToSlaAging: () => void;
}

export function OperationsTriageDeck({
  isHrco,
  correctionCount,
  endorsedCount,
  unassignedVacant,
  slaRiskCount,
  onJumpToHrcoUnassigned,
  onJumpToSlaAging,
}: OperationsTriageDeckProps) {
  const hasCorrections = correctionCount > 0;
  const hasEndorsements = endorsedCount > 0;
  const hasUnassigned = !isHrco && unassignedVacant > 0;
  const hasSlaRisk = slaRiskCount > 0;

  if (!hasCorrections && !hasEndorsements && !hasUnassigned && !hasSlaRisk) {
    return (
      <section
        aria-label="Operations triage status"
        className="flex items-center justify-between gap-3 rounded-xl border border-status-success-border bg-status-success-bg px-4 py-3 text-status-success-text"
      >
        <div className="flex items-center gap-2.5 text-xs sm:text-sm font-semibold">
          <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>All assigned stores and operational lanes healthy — 0 active breaches</span>
        </div>
        <StatusBadge variant="success" text="Healthy" />
      </section>
    );
  }

  return (
    <section aria-label={isHrco ? "HRCO Action Deck" : "Field Operations Triage"}>
      <div className="mb-2.5 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xs font-bold uppercase tracking-wider text-text-muted">
          {isHrco ? "HRCO Action Deck" : "Field Operations Triage"}
        </h2>
        <span className="text-xs text-text-muted">
          {isHrco
            ? "My assigned door deliverables"
            : "Immediate action deck for assigned operations"}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        {hasCorrections && (
          <Link
            href="/hr-emploc?queue=correction"
            className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-amber-500 bg-surface-card px-4 py-3 shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <ClipboardCheck
                className="h-4 w-4 shrink-0 mt-0.5 text-amber-500"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-text-primary truncate">
                    Correction Reviews
                  </span>
                  <StatusBadge
                    variant="warning"
                    text={`${correctionCount} REVIEWS`}
                    className="tabular-nums"
                  />
                </div>
                <p className="mt-0.5 text-xs text-text-muted truncate">
                  Returned HR Emploc files awaiting Ops verification
                </p>
              </div>
            </div>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
              aria-hidden="true"
            />
          </Link>
        )}

        {hasEndorsements && (
          <Link
            href="/vacancy?tab=pipeline"
            className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-brand-500 bg-surface-card px-4 py-3 shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <UserCheck
                className="h-4 w-4 shrink-0 mt-0.5 text-brand-500"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-text-primary truncate">
                    Endorsed Candidates
                  </span>
                  <StatusBadge
                    variant="info"
                    text={`${endorsedCount} READY`}
                    className="tabular-nums"
                  />
                </div>
                <p className="mt-0.5 text-xs text-text-muted truncate">
                  Recruited talent ready for store placement confirmation
                </p>
              </div>
            </div>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
              aria-hidden="true"
            />
          </Link>
        )}

        {hasUnassigned && (
          <button
            type="button"
            onClick={onJumpToHrcoUnassigned}
            className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-red-500 bg-surface-card px-4 py-3 text-left shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <UserX
                className="h-4 w-4 shrink-0 mt-0.5 text-red-500"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-text-primary truncate">
                    Unassigned Store Vacancies
                  </span>
                  <StatusBadge
                    variant="danger"
                    text={`${unassignedVacant} UNASSIGNED`}
                    className="tabular-nums"
                  />
                </div>
                <p className="mt-0.5 text-xs text-text-muted truncate">
                  Outlets with no assigned HR Coordinator
                </p>
              </div>
            </div>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
              aria-hidden="true"
            />
          </button>
        )}

        {hasSlaRisk && (
          <button
            type="button"
            onClick={onJumpToSlaAging}
            className="group flex min-h-12 items-center justify-between gap-3 rounded-xl border border-border-default border-l-4 border-l-orange-500 bg-surface-card px-4 py-3 text-left shadow-2xs transition-colors duration-200 hover:bg-surface-hover focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-brand-500 cursor-pointer"
          >
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertTriangle
                className="h-4 w-4 shrink-0 mt-0.5 text-orange-500"
                aria-hidden="true"
              />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-text-primary truncate">
                    Aging Store Vacancies
                  </span>
                  <StatusBadge
                    variant="warning"
                    text={`${slaRiskCount} AGING RISKS`}
                    className="tabular-nums"
                  />
                </div>
                <p className="mt-0.5 text-xs text-text-muted truncate">
                  Store openings breaching 30+ day SLA
                </p>
              </div>
            </div>
            <ArrowRight
              className="h-4 w-4 shrink-0 text-text-muted transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-text-primary"
              aria-hidden="true"
            />
          </button>
        )}
      </div>
    </section>
  );
}
