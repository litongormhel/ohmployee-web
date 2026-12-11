"use client";

import React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { CreateCoverageGroupModal } from "@/components/modals/CreateCoverageGroupModal";

export default function NewCoverageGroupPage() {
  const router = useRouter();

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

      <CreateCoverageGroupModal
        isPage
        onClose={() => router.push("/more?tab=data_control&subtab=operations")}
      />
    </div>
  );
}
