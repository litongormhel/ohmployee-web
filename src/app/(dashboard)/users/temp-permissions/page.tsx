"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import { ArrowLeft, ShieldAlert } from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import { TempPermissionModal } from "@/components/users/TempPermissionModal";

export default function TempPermissionsPage() {
  const currentUser = useCurrentUser();

  const callerRoleLevel = useMemo(() => {
    const roleKey = (currentUser?.roleKey || currentUser?.roleName || "").toLowerCase();
    if (roleKey.includes("super_admin") || roleKey === "super admin") return 100;
    if (roleKey.includes("head_admin") || roleKey === "head admin") return 90;
    return 50;
  }, [currentUser]);

  const hasAccess = callerRoleLevel >= 90;

  if (currentUser && !hasAccess) {
    return (
      <div className="flex h-96 flex-col items-center justify-center p-8 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-danger-subtle text-danger-text mb-4">
          <ShieldAlert className="h-7 w-7" />
        </div>
        <h2 className="text-lg font-bold text-text-primary">Access Restricted</h2>
        <p className="mt-1 max-w-md text-sm text-text-secondary">
          Temporary Permission Overrides is an administrative facility restricted to Super Admin and Head Admin accounts.
        </p>
        <Link
          href="/users"
          className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-brand-primary hover:underline"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to User Management</span>
        </Link>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Link
          href="/users"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-text-secondary hover:text-brand-primary transition w-fit"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>Back to User Management</span>
        </Link>
      </div>

      <TempPermissionModal isPage />
    </div>
  );
}
