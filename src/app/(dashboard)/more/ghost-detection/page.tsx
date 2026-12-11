"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { AdminPageHeader } from "@/components/shared/AdminPageHeader";
import { GhostDetectionCenterModal } from "@/components/more/GhostDetectionCenterModal";

export default function GhostDetectionCenterPage() {
  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Link
          href="/more?tab=data_control&subtab=operations"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-brand-primary transition w-fit"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Operations Hub</span>
        </Link>
      </div>

      <AdminPageHeader
        title="Ghost Employees Detection Center"
        subtitle="Weekly MIKA biometric discrepancy monitoring, Type A/B anomaly classification, and 1-week resolution SLA"
        icon={ShieldAlert}
      />

      <div className="rounded-2xl border border-border-default bg-surface-primary p-5 shadow-xs">
        <GhostDetectionCenterModal isPage />
      </div>
    </div>
  );
}
