"use client";

import React, { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { AccountPositionManagerModal } from "@/components/more/AccountPositionManagerModal";

function AccountPositionsContent() {
  const searchParams = useSearchParams();
  const initialAccountId =
    searchParams.get("account_id") || searchParams.get("accountId");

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

      <AccountPositionManagerModal
        isPage
        initialAccountId={initialAccountId}
      />
    </div>
  );
}

export default function AccountPositionsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6 pb-12">
          <div className="h-5 w-40 rounded bg-surface-muted animate-pulse" />
          <div className="h-72 rounded-2xl border border-border-default bg-surface-primary animate-pulse" />
        </div>
      }
    >
      <AccountPositionsContent />
    </Suspense>
  );
}
