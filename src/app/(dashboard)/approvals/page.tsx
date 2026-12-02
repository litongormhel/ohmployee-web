"use client";
import { PositionRequestsDataTable } from "@/components/approvals/PositionRequestsDataTable";

import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCheck, RefreshCw } from "lucide-react";
import { AdminPageHeader } from "@/components/shared/AdminPageHeader";
import { RequestCategoryNavigation } from "@/components/approvals/RequestCategoryNavigation";
import { ActiveQueueReviewPane } from "@/components/approvals/ActiveQueueReviewPane";
import {
  useRequestCategoryCounts,
  type RequestCategoryKey,
} from "@/lib/queries/requests";
import { useCurrentUser } from "@/lib/auth";
import { canViewApprovalsHub, getAllowedApprovalCategories, hasFullAccess } from "@/lib/rbac";
import { DataState } from "@/components/shared/DataState";

const VALID_CATEGORIES = new Set<string>([
  "new_stores",
  "headcount",
  "account_requests",
  "coverage",
  "vacancy_closures",
  "hr_emploc_deletions",
  "deactivations",
  "applicant_movements",
  "relievers",
  "account_archives",
  "rollbacks",
]);

function ApprovalsPageContent() {
  const currentUser = useCurrentUser();
  const searchParams = useSearchParams();

  const isAdmin = hasFullAccess(currentUser);
  const isAuthorized = isAdmin || canViewApprovalsHub(currentUser);
  const allowedCategories = useMemo(
    () => {
      if (isAdmin) {
        return getAllowedApprovalCategories(currentUser);
      }
      return currentUser ? getAllowedApprovalCategories(currentUser) : [];
    },
    [currentUser, isAdmin]
  );

  const defaultCategory: RequestCategoryKey =
    allowedCategories[0] ?? "new_stores";

  const paramTab = searchParams.get("tab") || searchParams.get("category");
  const [showPositionRequests, setShowPositionRequests] = useState(false);
  const urlCategory =
    paramTab &&
    VALID_CATEGORIES.has(paramTab) &&
    (allowedCategories.length === 0 || allowedCategories.includes(paramTab as RequestCategoryKey))
      ? (paramTab as RequestCategoryKey)
      : null;

  const [localCategory, setLocalCategory] =
    useState<RequestCategoryKey | null>(null);

  const activeCategory =
    localCategory && allowedCategories.includes(localCategory)
      ? localCategory
      : defaultCategory;

  const selectedCategory = urlCategory ?? activeCategory;

  // Clear-on-Click / Acknowledgment:
  // When a user selects/clicks a request category, temporarily clear or acknowledge
  // the count badge for that session until data reloads.
  const [acknowledgedCategories, setAcknowledgedCategories] = useState<
    Set<RequestCategoryKey>
  >(new Set());

  const {
    data: counts = {
      new_stores: 0,
      headcount: 0,
      account_requests: 0,
      coverage: 0,
      vacancy_closures: 0,
      hr_emploc_deletions: 0,
      deactivations: 0,
      applicant_movements: 0,
      relievers: 0,
      account_archives: 0,
      rollbacks: 0,
    },
    isLoading: isLoadingCounts,
    refetch: refetchCounts,
    isRefetching: isRefetchingCounts,
  } = useRequestCategoryCounts({ enabled: Boolean(currentUser && isAuthorized) });

  const handleSelectCategory = (key: RequestCategoryKey) => {
    setLocalCategory(key);
    // Mark as acknowledged in current session view state to clear trailing pill badge
    setAcknowledgedCategories((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const handleRefresh = async () => {
    setAcknowledgedCategories(new Set());
    await refetchCounts();
  };

  if (!isAdmin && currentUser && (!isAuthorized || allowedCategories.length === 0)) {
    return (
      <div className="space-y-6">
        <AdminPageHeader
          categoryTag="Admin panel"
          moduleName="Approvals"
          title="Request Center"
          subtitle="Operational request hub and approval queue for headcount quota amendments, store additions, and workforce adjustments."
          icon={CheckCheck}
        />
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-base)] p-12">
          <DataState
            kind="access_denied"
            title="Access Restricted"
            message="Your role does not have permission to review or process approval requests. To submit a request, use the respective operational forms."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <AdminPageHeader
        categoryTag="Admin panel"
        moduleName="Approvals"
        title="Request Center"
        subtitle="Operational request hub and approval queue for headcount quota amendments, store additions, and workforce adjustments."
        icon={CheckCheck}
        primaryAction={{
          label: isRefetchingCounts || isLoadingCounts ? "Refreshing..." : "Refresh Counts",
          icon: RefreshCw,
          onClick: handleRefresh,
          disabled: isRefetchingCounts || isLoadingCounts,
        }}
      />

      {/* Top Horizontal Navigation Tab Strip */}
      <div className="w-full rounded-xl border border-[var(--line)] bg-[var(--surface-base)] p-2 flex flex-wrap items-center justify-between gap-2">
        <RequestCategoryNavigation
          selectedCategory={selectedCategory}
          onSelectCategory={(cat) => {
            setShowPositionRequests(false);
            handleSelectCategory(cat);
          }}
          counts={counts}
          acknowledgedCategories={acknowledgedCategories}
          isLoadingCounts={isLoadingCounts}
          allowedCategories={allowedCategories}
        />
        <button
          type="button"
          onClick={() => setShowPositionRequests((prev) => !prev)}
          className={`shrink-0 rounded-lg border px-3 py-1.5 text-xs font-semibold transition cursor-pointer ${
            showPositionRequests
              ? "border-brand-500 bg-brand-50 text-brand-700"
              : "border-border-default bg-surface text-text-secondary hover:bg-surface-hover"
          }`}
        >
          Position Requests
        </button>
      </div>

      {/* Active Queue Review Pane - 100% Full Width */}
      <div className="w-full min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface-base)] p-4 sm:p-5 lg:p-6">
        {showPositionRequests ? (
          <PositionRequestsDataTable />
        ) : (
          <ActiveQueueReviewPane
            key={selectedCategory}
            selectedCategory={selectedCategory}
            onSelectCategory={handleSelectCategory}
            counts={counts}
            allowedCategories={allowedCategories}
          />
        )}
      </div>
    </div>
  );
}

export default function ApprovalsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="h-14 border-b border-border-subtle bg-surface-base animate-pulse" />
          <div className="h-64 rounded-xl border border-border-default bg-surface-base animate-pulse" />
        </div>
      }
    >
      <ApprovalsPageContent />
    </Suspense>
  );
}
