"use client";

import React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { DataArchivalCenterModal } from "@/components/more/DataArchivalCenterModal";
import { useCurrentUserContext } from "@/lib/queries/user";
import { getRoleLevel, isHeadAdmin as checkHeadAdmin, isSuperAdmin as checkSuperAdmin } from "@/lib/rbac";

export default function DataArchivalCenterPage() {
  const { data: currentUser } = useCurrentUserContext();
  const roleLevel = getRoleLevel(currentUser);
  const isSuperAdmin = checkSuperAdmin(currentUser) || roleLevel >= 100;
  const isHeadAdmin = checkHeadAdmin(currentUser) || roleLevel >= 70;

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Link
          href="/more?tab=data_control"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-brand-primary transition w-fit"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to Data Control</span>
        </Link>
      </div>

      <DataArchivalCenterModal
        isPage
        canRestore={isSuperAdmin || isHeadAdmin}
        isSuperAdmin={isSuperAdmin}
      />
    </div>
  );
}
