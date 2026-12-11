"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { GlobalStoreTransferModal } from "@/components/more/GlobalStoreTransferModal";
import { useCurrentUser } from "@/lib/auth";

export default function GlobalStoreTransferPage() {
  const currentUser = useCurrentUser();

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

      <GlobalStoreTransferModal
        isPage
        currentUserFullName={currentUser?.displayName || "Administrator"}
      />
    </div>
  );
}
