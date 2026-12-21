"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Building2,
  RefreshCw,
  Search,
  Users,
} from "lucide-react";
import { ApprovalsDataState } from "@/components/approvals/ApprovalsDataState";
import { AccountArchiveDataTable } from "@/components/approvals/AccountArchiveDataTable";
import { AccountRequestDataTable } from "@/components/approvals/AccountRequestDataTable";
import { ApplicantMovementDataTable } from "@/components/approvals/ApplicantMovementDataTable";
import { CoverageDataTable } from "@/components/approvals/CoverageDataTable";
import { DeactivationDataTable } from "@/components/approvals/DeactivationDataTable";
import { HeadcountDataTable } from "@/components/approvals/HeadcountDataTable";
import { HrEmplocDeletionDataTable } from "@/components/approvals/HrEmplocDeletionDataTable";
import { NewStoreDataTable } from "@/components/approvals/NewStoreDataTable";
import { RelieverDataTable } from "@/components/approvals/RelieverDataTable";
import { VacancyClosureDataTable } from "@/components/approvals/VacancyClosureDataTable";
import { RollbackDataTable } from "@/components/approvals/RollbackDataTable";
import { PositionRequestsDataTable } from "@/components/approvals/PositionRequestsDataTable";
import {
  usePositionRequests,
  usePositionRequestCounts,
} from "@/lib/queries/positionRequests";
import {
  REQUEST_CATEGORIES,
  useHeadcountRequests,
  useHeadcountCounts,
  useNewStoreRequests,
  useNewStoreCounts,
  useVacancyClosureRequests,
  useVacancyClosureCounts,
  useApplicantMovementRequests,
  useApplicantMovementCounts,
  useDeactivationRequests,
  useDeactivationCounts,
  type DeactivationStatusTab,
  type ApprovalStatusTab,
  useRelieverEndorsements,
  useRelieverCounts,
  useCoverageRequests,
  useCoverageCounts,
  useAccountArchiveRequests,
  useAccountArchiveCounts,
  useRollbackApprovalRequests,
  useRollbackApprovalCounts,
  type RequestCategoryCounts,
  type RequestCategoryKey,
  type ApprovalDateRange,
} from "@/lib/queries/requests";
import {
  useAccountApprovalQueue,
  useAccountRequestCounts,
  type AccountRequestStatus,
} from "@/lib/queries/accountRequests";
import {
  useEmplocDeletionRequests,
  useEmplocDeletionCounts,
} from "@/lib/queries/hr_emploc";

interface ActiveQueueReviewPaneProps {
  selectedCategory: RequestCategoryKey;
  onSelectCategory: (key: RequestCategoryKey) => void;
  counts: RequestCategoryCounts;
  allowedCategories?: RequestCategoryKey[];
}

const CATEGORY_LINKS: Partial<Record<RequestCategoryKey, { href: string; label: string }>> = {
  coverage: { href: "/cencom", label: "Open CENCOM Module" },
  relievers: { href: "/cencom", label: "Open CENCOM Module" },
};

interface QueueToolbarProps<T extends string = ApprovalStatusTab> {
  searchQuery: string;
  onSearchChange: (val: string) => void;
  searchPlaceholder?: string;
  currentTab: T;
  onTabChange: (tab: T) => void;
  counts?: { pending: number; approved: number; rejected: number };
  isCountsLoading?: boolean;
  isCountsError?: boolean;
  approvedLabel?: string;
  onRefresh: () => void;
  isRefreshing: boolean;
  isLoading: boolean;
  dateRange?: ApprovalDateRange;
  onDateRangeChange?: (range: ApprovalDateRange) => void;
}

function QueueToolbar<T extends string = ApprovalStatusTab>({
  searchQuery,
  onSearchChange,
  searchPlaceholder = "Filter requests...",
  currentTab,
  onTabChange,
  counts,
  isCountsLoading = false,
  isCountsError = false,
  approvedLabel = "Approved",
  onRefresh,
  isRefreshing,
  isLoading,
  dateRange,
  onDateRangeChange,
}: QueueToolbarProps<T>) {
  const renderBadge = (count: number | undefined, tabName: T) => {
    if (isCountsLoading) {
      return (
        <span className="ml-1.5 shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold text-text-muted">
          ...
        </span>
      );
    }
    if (isCountsError || count === undefined) {
      return (
        <span className="ml-1.5 shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold text-text-muted">
          —
        </span>
      );
    }
    const isSelected = currentTab === tabName;
    return (
      <span
        className={`ml-1.5 shrink-0 rounded-full px-1.5 py-0.5 text-xs font-semibold shadow-2xs transition-colors ${
          isSelected
            ? "bg-brand-500 text-white"
            : "bg-surface-subtle text-text-secondary border border-border-default"
        }`}
      >
        {count}
      </span>
    );
  };

  return (
    <div className="border-b border-[var(--line)] pb-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left cluster: Search input + Status Tabs inline */}
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          <div className="relative w-64 sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[var(--muted)]" />
            <input
              type="text"
              placeholder={searchPlaceholder}
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className="h-8 w-full rounded-[9px] border border-[var(--line)] bg-[var(--bg)] pl-8 pr-3 text-xs text-[var(--text)] placeholder:text-[var(--muted)] focus:border-[var(--text)] focus:outline-hidden"
            />
          </div>

          {/* Sub-Tabs directly inline with search */}
          <div
            className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scrollbar-none"
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={currentTab === "pending"}
              onClick={() => onTabChange("pending" as T)}
              className={`group inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                currentTab === "pending"
                  ? "border-border-brand bg-brand-subtle text-text-brand-bold shadow-2xs"
                  : "border-transparent bg-transparent text-text-secondary hover:border-border-default hover:bg-surface-hover hover:text-text-primary"
              }`}
            >
              <span>Pending</span>
              {renderBadge(counts?.pending, "pending" as T)}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={currentTab === "approved"}
              onClick={() => onTabChange("approved" as T)}
              className={`group inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                currentTab === "approved"
                  ? "border-border-brand bg-brand-subtle text-text-brand-bold shadow-2xs"
                  : "border-transparent bg-transparent text-text-secondary hover:border-border-default hover:bg-surface-hover hover:text-text-primary"
              }`}
            >
              <span>{approvedLabel}</span>
              {renderBadge(counts?.approved, "approved" as T)}
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={currentTab === "rejected"}
              onClick={() => onTabChange("rejected" as T)}
              className={`group inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                currentTab === "rejected"
                  ? "border-border-brand bg-brand-subtle text-text-brand-bold shadow-2xs"
                  : "border-transparent bg-transparent text-text-secondary hover:border-border-default hover:bg-surface-hover hover:text-text-primary"
              }`}
            >
              <span>Rejected</span>
              {renderBadge(counts?.rejected, "rejected" as T)}
            </button>
          </div>
        </div>

        {/* Right cluster: Optional Date Range filter (closed tabs only) + Refresh button */}
        <div className="flex items-center gap-2">
          {currentTab !== "pending" && dateRange && onDateRangeChange && (
            <select
              aria-label="Filter by date range"
              value={dateRange}
              onChange={(e) => onDateRangeChange(e.target.value as ApprovalDateRange)}
              className="h-8 rounded-[9px] border border-[var(--line)] bg-[var(--bg)] px-2.5 text-xs font-medium text-[var(--text)] focus:border-[var(--text)] focus:outline-hidden cursor-pointer"
            >
              <option value="30d">Last 30 Days</option>
              <option value="month">This Month</option>
              <option value="90d">Last 90 Days</option>
              <option value="all">All Time</option>
            </select>
          )}
          <button
            type="button"
            onClick={onRefresh}
            disabled={isRefreshing || isLoading}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[9px] border border-[var(--line)] bg-transparent px-3 text-xs font-normal text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--text)] disabled:opacity-50 transition cursor-pointer"
          >
            <RefreshCw
              className={`h-3 w-3 ${
                isRefreshing ? "animate-spin text-[var(--text)]" : ""
              }`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export function ActiveQueueReviewPane({
  selectedCategory,
  onSelectCategory,
  counts,
}: ActiveQueueReviewPaneProps) {
  // Sub-tab selection state (pending | approved | rejected) for each queue
  const [newStoreTab, setNewStoreTab] = useState<ApprovalStatusTab>("pending");
  const [headcountTab, setHeadcountTab] = useState<ApprovalStatusTab>("pending");
  const [coverageTab, setCoverageTab] = useState<ApprovalStatusTab>("pending");
  const [vacancyClosureTab, setVacancyClosureTab] = useState<ApprovalStatusTab>("pending");
  const [hrEmplocTab, setHrEmplocTab] = useState<ApprovalStatusTab>("pending");
  const [movementTab, setMovementTab] = useState<ApprovalStatusTab>("pending");
  const [deactivationTab, setDeactivationTab] = useState<DeactivationStatusTab>("pending");
  const [relieverTab, setRelieverTab] = useState<ApprovalStatusTab>("pending");
  const [accountTab, setAccountTab] = useState<AccountRequestStatus>("pending");
  const [archiveTab, setArchiveTab] = useState<ApprovalStatusTab>("pending");
  const [rollbackTab, setRollbackTab] = useState<ApprovalStatusTab>("pending");
  const [positionTab, setPositionTab] = useState<ApprovalStatusTab>("pending");

  // Search queries per queue
  const [searchQuery, setSearchQuery] = useState("");
  const [deletionSearchQuery, setDeletionSearchQuery] = useState("");
  const [newStoreSearchQuery, setNewStoreSearchQuery] = useState("");
  const [vacancyClosureSearchQuery, setVacancyClosureSearchQuery] = useState("");
  const [movementSearchQuery, setMovementSearchQuery] = useState("");
  const [deactivationSearchQuery, setDeactivationSearchQuery] = useState("");
  const [relieverSearchQuery, setRelieverSearchQuery] = useState("");
  const [rovingSearchQuery, setRovingSearchQuery] = useState("");
  const [accountSearchQuery, setAccountSearchQuery] = useState("");
  const [archiveSearchQuery, setArchiveSearchQuery] = useState("");
  const [rollbackSearchQuery, setRollbackSearchQuery] = useState("");
  const [positionSearchQuery, setPositionSearchQuery] = useState("");

  // ── Unified Pagination & Date Window State ──────────────────────────────
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [newStoreDateRange, setNewStoreDateRange] = useState<ApprovalDateRange>("30d");
  const [headcountDateRange, setHeadcountDateRange] = useState<ApprovalDateRange>("30d");
  const [sharedDateRange, setSharedDateRange] = useState<ApprovalDateRange>("30d");

  // ── Queries & Live Counts (Strictly scoped to active selectedCategory) ───
  // 1. Headcount
  const {
    data: requests = [],
    isLoading,
    isError,
    refetch,
    isRefetching,
  } = useHeadcountRequests(headcountTab, undefined, {
    enabled: selectedCategory === "headcount",
    dateRange: headcountDateRange,
  });

  const {
    data: headcountCounts,
    isLoading: isHeadcountCountsLoading,
    isError: isHeadcountCountsError,
    refetch: refetchHeadcountCounts,
  } = useHeadcountCounts({
    enabled: selectedCategory === "headcount",
  });

  // 2. HR Emploc Deletions
  const {
    data: deletionRequests = [],
    isLoading: isDeletionLoading,
    isError: isDeletionError,
    refetch: refetchDeletions,
    isRefetching: isDeletionRefetching,
  } = useEmplocDeletionRequests(hrEmplocTab, undefined, {
    enabled: selectedCategory === "hr_emploc_deletions",
  });

  const {
    data: deletionCounts,
    isLoading: isDeletionCountsLoading,
    isError: isDeletionCountsError,
    refetch: refetchDeletionCounts,
  } = useEmplocDeletionCounts({
    enabled: selectedCategory === "hr_emploc_deletions",
  });

  // 3. New Store Requests
  const {
    data: newStoreRequests = [],
    isLoading: isNewStoreLoading,
    isError: isNewStoreError,
    refetch: refetchNewStores,
    isRefetching: isNewStoreRefetching,
  } = useNewStoreRequests(newStoreTab, undefined, {
    enabled: selectedCategory === "new_stores",
    dateRange: newStoreDateRange,
  });

  const {
    data: newStoreCounts,
    isLoading: isNewStoreCountsLoading,
    isError: isNewStoreCountsError,
    refetch: refetchNewStoreCounts,
  } = useNewStoreCounts({
    enabled: selectedCategory === "new_stores",
  });

  // 4. Vacancy Closures
  const {
    data: closureRequests = [],
    isLoading: isClosureLoading,
    isError: isClosureError,
    refetch: refetchClosures,
    isRefetching: isClosureRefetching,
  } = useVacancyClosureRequests(vacancyClosureTab, undefined, {
    enabled: selectedCategory === "vacancy_closures",
  });

  const {
    data: closureCounts,
    isLoading: isClosureCountsLoading,
    isError: isClosureCountsError,
    refetch: refetchClosureCounts,
  } = useVacancyClosureCounts({
    enabled: selectedCategory === "vacancy_closures",
  });

  // 5. Applicant Movements
  const {
    data: movementRequests = [],
    isLoading: isMovementLoading,
    isError: isMovementError,
    refetch: refetchMovements,
    isRefetching: isMovementRefetching,
  } = useApplicantMovementRequests(movementTab, undefined, {
    enabled: selectedCategory === "applicant_movements",
  });

  const {
    data: movementCounts,
    isLoading: isMovementCountsLoading,
    isError: isMovementCountsError,
    refetch: refetchMovementCounts,
  } = useApplicantMovementCounts({
    enabled: selectedCategory === "applicant_movements",
  });

  // 6. Deactivations
  const {
    data: deactivationRequests = [],
    isLoading: isDeactLoading,
    isError: isDeactError,
    refetch: refetchDeactivations,
    isRefetching: isDeactRefetching,
  } = useDeactivationRequests(deactivationTab, undefined, {
    enabled: selectedCategory === "deactivations",
  });

  const {
    data: deactCounts,
    isLoading: isDeactCountsLoading,
    isError: isDeactCountsError,
    refetch: refetchDeactCounts,
  } = useDeactivationCounts({
    enabled: selectedCategory === "deactivations",
  });

  // 8. Relievers
  const {
    data: relieverRequests = [],
    isLoading: isRelieverLoading,
    isError: isRelieverError,
    refetch: refetchRelievers,
    isRefetching: isRelieverRefetching,
  } = useRelieverEndorsements(relieverTab, undefined, {
    enabled: selectedCategory === "relievers",
  });

  const {
    data: relieverCounts,
    isLoading: isRelieverCountsLoading,
    isError: isRelieverCountsError,
    refetch: refetchRelieverCounts,
  } = useRelieverCounts({
    enabled: selectedCategory === "relievers",
  });

  // 9. Coverage
  const {
    data: rovingRequests = [],
    isLoading: isRovingLoading,
    isError: isRovingError,
    refetch: refetchRoving,
    isRefetching: isRovingRefetching,
  } = useCoverageRequests(coverageTab, undefined, {
    enabled: selectedCategory === "coverage",
  });

  const {
    data: coverageCounts,
    isLoading: isCoverageCountsLoading,
    isError: isCoverageCountsError,
    refetch: refetchCoverageCounts,
  } = useCoverageCounts({
    enabled: selectedCategory === "coverage",
  });

  // 10. Account Sign-Up Requests
  const {
    data: accountRequests = [],
    isLoading: isAccountLoading,
    isError: isAccountError,
    refetch: refetchAccount,
    isRefetching: isAccountRefetching,
  } = useAccountApprovalQueue(accountTab, undefined, {
    enabled: selectedCategory === "account_requests",
  });

  const {
    data: accountCounts,
    isLoading: isAccountCountsLoading,
    isError: isAccountCountsError,
    refetch: refetchAccountCounts,
  } = useAccountRequestCounts({
    enabled: selectedCategory === "account_requests",
  });

  // 12. Account Archives
  const {
    data: archiveData,
    isLoading: isArchiveLoading,
    isError: isArchiveError,
    refetch: refetchArchive,
    isRefetching: isArchiveRefetching,
  } = useAccountArchiveRequests(
    archiveTab,
    { page, limit: pageSize },
    { enabled: selectedCategory === "account_archives" }
  );

  const {
    data: archiveCounts,
    isLoading: isArchiveCountsLoading,
    isError: isArchiveCountsError,
    refetch: refetchArchiveCounts,
  } = useAccountArchiveCounts({
    enabled: selectedCategory === "account_archives",
  });

  const archiveRequests = useMemo(() => archiveData?.data ?? [], [archiveData?.data]);
  const archiveTotalCount = archiveData?.totalCount ?? archiveRequests.length;

  const {
    data: rollbackData,
    isLoading: isRollbackLoading,
    isError: isRollbackError,
    refetch: refetchRollback,
    isRefetching: isRollbackRefetching,
  } = useRollbackApprovalRequests(
    rollbackTab,
    { page, limit: pageSize },
    { enabled: selectedCategory === "rollbacks" }
  );

  const {
    data: rollbackCounts,
    isLoading: isRollbackCountsLoading,
    isError: isRollbackCountsError,
    refetch: refetchRollbackCounts,
  } = useRollbackApprovalCounts({
    enabled: selectedCategory === "rollbacks",
  });

  const rollbackRequests = useMemo(() => rollbackData?.data ?? [], [rollbackData?.data]);
  const rollbackTotalCount = rollbackData?.totalCount ?? rollbackRequests.length;

  // 12. Position Requests
  const {
    data: positionRequests = [],
    isLoading: isPositionLoading,
    isError: isPositionError,
    refetch: refetchPositions,
    isRefetching: isPositionRefetching,
  } = usePositionRequests(positionTab, undefined, {
    enabled: selectedCategory === "position_requests",
  });

  const {
    data: positionCounts,
    isLoading: isPositionCountsLoading,
    isError: isPositionCountsError,
    refetch: refetchPositionCounts,
  } = usePositionRequestCounts({
    enabled: selectedCategory === "position_requests",
  });

  const currentCategoryConfig = useMemo(() => {
    return (
      REQUEST_CATEGORIES.find((c) => c.key === selectedCategory) ??
      REQUEST_CATEGORIES.find((c) => c.key === "headcount") ??
      REQUEST_CATEGORIES[0]
    );
  }, [selectedCategory]);

  // ── Filtered Search Results ──────────────────────────────────────────────
  const filteredRequests = useMemo(() => {
    if (!searchQuery.trim()) return requests;
    const q = searchQuery.toLowerCase();
    return requests.filter((req) => {
      const matchesStore = req.storeName?.toLowerCase().includes(q);
      const matchesVcode = req.targetVcode?.toLowerCase().includes(q);
      const matchesPosition = req.positionName?.toLowerCase().includes(q);
      const matchesAccount = req.accountName?.toLowerCase().includes(q);
      const matchesRequester = req.requestedByName?.toLowerCase().includes(q);
      const matchesRemarks = req.reviewerRemarks?.toLowerCase().includes(q);
      const matchesReason = req.reason?.toLowerCase().includes(q);

      return (
        matchesStore ||
        matchesVcode ||
        matchesPosition ||
        matchesAccount ||
        matchesRequester ||
        matchesRemarks ||
        matchesReason
      );
    });
  }, [requests, searchQuery]);

  const filteredDeletionRequests = useMemo(() => {
    if (!deletionSearchQuery.trim()) return deletionRequests;
    const q = deletionSearchQuery.toLowerCase();
    return deletionRequests.filter(
      (req) =>
        req.applicantName.toLowerCase().includes(q) ||
        req.vcode.toLowerCase().includes(q) ||
        req.storeName?.toLowerCase().includes(q) ||
        req.positionTitle?.toLowerCase().includes(q) ||
        (req.groupName?.toLowerCase().includes(q) ?? false) ||
        (req.accountName?.toLowerCase().includes(q) ?? false) ||
        req.requestedByName?.toLowerCase().includes(q) ||
        req.employeeNo?.toLowerCase().includes(q) ||
        (req.reviewerRemarks?.toLowerCase().includes(q) ?? false)
    );
  }, [deletionRequests, deletionSearchQuery]);

  const filteredNewStoreRequests = useMemo(() => {
    if (!newStoreSearchQuery.trim()) return newStoreRequests;
    const q = newStoreSearchQuery.toLowerCase();
    return newStoreRequests.filter(
      (req) =>
        req.storeName.toLowerCase().includes(q) ||
        req.accountName.toLowerCase().includes(q) ||
        req.city.toLowerCase().includes(q) ||
        req.province.toLowerCase().includes(q) ||
        req.requestedByName?.toLowerCase().includes(q) ||
        req.groupName?.toLowerCase().includes(q) ||
        req.reason.toLowerCase().includes(q) ||
        (req.reviewReason?.toLowerCase().includes(q) ?? false)
    );
  }, [newStoreRequests, newStoreSearchQuery]);

  const filteredClosureRequests = useMemo(() => {
    if (!vacancyClosureSearchQuery.trim()) return closureRequests;
    const q = vacancyClosureSearchQuery.toLowerCase();
    return closureRequests.filter(
      (req) =>
        req.vacancyVcode.toLowerCase().includes(q) ||
        req.position?.toLowerCase().includes(q) ||
        req.storeName?.toLowerCase().includes(q) ||
        req.storeBranch?.toLowerCase().includes(q) ||
        req.account?.toLowerCase().includes(q) ||
        req.requestedBy.toLowerCase().includes(q) ||
        req.reason.toLowerCase().includes(q) ||
        req.details?.toLowerCase().includes(q) ||
        (req.reviewerRemarks?.toLowerCase().includes(q) ?? false)
    );
  }, [closureRequests, vacancyClosureSearchQuery]);

  const filteredMovementRequests = useMemo(() => {
    if (!movementSearchQuery.trim()) return movementRequests;
    const q = movementSearchQuery.toLowerCase();
    return movementRequests.filter((req) => {
      const matchSource =
        req.sourceApplicantName.toLowerCase().includes(q) ||
        req.sourceVacancyVcode.toLowerCase().includes(q) ||
        req.sourceStoreName?.toLowerCase().includes(q) ||
        req.sourcePosition?.toLowerCase().includes(q) ||
        req.sourceAccountName?.toLowerCase().includes(q);
      const matchTarget =
        req.targetApplicantName?.toLowerCase().includes(q) ||
        req.targetVacancyVcode.toLowerCase().includes(q) ||
        req.targetStoreName?.toLowerCase().includes(q) ||
        req.targetPosition?.toLowerCase().includes(q) ||
        req.targetAccountName?.toLowerCase().includes(q);
      const matchMeta =
        req.requestNumber.toLowerCase().includes(q) ||
        req.requestedByName.toLowerCase().includes(q) ||
        req.reason.toLowerCase().includes(q) ||
        (req.remarks?.toLowerCase().includes(q) ?? false) ||
        (req.rejectionReason?.toLowerCase().includes(q) ?? false);

      return matchSource || matchTarget || matchMeta;
    });
  }, [movementRequests, movementSearchQuery]);

  const filteredDeactivationRequests = useMemo(() => {
    if (!deactivationSearchQuery.trim()) return deactivationRequests;
    const q = deactivationSearchQuery.toLowerCase();
    return deactivationRequests.filter((req) => {
      return (
        req.employeeName.toLowerCase().includes(q) ||
        req.employeeNo?.toLowerCase().includes(q) ||
        req.storeName?.toLowerCase().includes(q) ||
        req.positionTitle?.toLowerCase().includes(q) ||
        req.accountName.toLowerCase().includes(q) ||
        req.groupName?.toLowerCase().includes(q) ||
        req.requestedByName.toLowerCase().includes(q) ||
        req.separationStatus.toLowerCase().includes(q) ||
        req.remarks?.toLowerCase().includes(q) ||
        (req.rejectionReason?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [deactivationRequests, deactivationSearchQuery]);

  const filteredRelieverRequests = useMemo(() => {
    if (!relieverSearchQuery.trim()) return relieverRequests;
    const q = relieverSearchQuery.toLowerCase();
    return relieverRequests.filter((req) => {
      return (
        (req.employeeName?.toLowerCase().includes(q) ?? false) ||
        (req.employeeNumber?.toLowerCase().includes(q) ?? false) ||
        (req.requestedStore?.toLowerCase().includes(q) ?? false) ||
        (req.requestedAccount?.toLowerCase().includes(q) ?? false) ||
        (req.requestedGroup?.toLowerCase().includes(q) ?? false) ||
        (req.requestedBy?.toLowerCase().includes(q) ?? false) ||
        (req.reason?.toLowerCase().includes(q) ?? false) ||
        (req.poolType?.toLowerCase().includes(q) ?? false) ||
        (req.rejectionReason?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [relieverRequests, relieverSearchQuery]);

  const filteredRovingRequests = useMemo(() => {
    if (!rovingSearchQuery.trim()) return rovingRequests;
    const q = rovingSearchQuery.toLowerCase();
    return rovingRequests.filter((req) => {
      return (
        req.requestType.toLowerCase().includes(q) ||
        (req.accountName?.toLowerCase().includes(q) ?? false) ||
        (req.targetCoverageGroupName?.toLowerCase().includes(q) ?? false) ||
        (req.targetCoverageGroupCode?.toLowerCase().includes(q) ?? false) ||
        req.requestedByName.toLowerCase().includes(q) ||
        (req.reason?.toLowerCase().includes(q) ?? false) ||
        (req.rejectionReason?.toLowerCase().includes(q) ?? false) ||
        (req.reviewerRemarks?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [rovingRequests, rovingSearchQuery]);

  const filteredAccountRequests = useMemo(() => {
    if (!accountSearchQuery.trim()) return accountRequests;
    const q = accountSearchQuery.toLowerCase();
    return accountRequests.filter((req) => {
      return (
        req.fullName.toLowerCase().includes(q) ||
        req.email.toLowerCase().includes(q) ||
        (req.mobileNumber && req.mobileNumber.toLowerCase().includes(q)) ||
        (req.requestedRoleName && req.requestedRoleName.toLowerCase().includes(q)) ||
        (req.notes && req.notes.toLowerCase().includes(q)) ||
        (req.rejectionReason && req.rejectionReason.toLowerCase().includes(q)) ||
        (req.reviewerDisplayName && req.reviewerDisplayName.toLowerCase().includes(q))
      );
    });
  }, [accountRequests, accountSearchQuery]);

  const filteredArchiveRequests = useMemo(() => {
    if (!archiveSearchQuery.trim()) return archiveRequests;
    const q = archiveSearchQuery.toLowerCase();
    return archiveRequests.filter((req) => {
      return (
        req.accountName.toLowerCase().includes(q) ||
        (req.accountCode?.toLowerCase().includes(q) ?? false) ||
        (req.groupName?.toLowerCase().includes(q) ?? false) ||
        req.requestedBy.toLowerCase().includes(q) ||
        req.remarks.toLowerCase().includes(q)
      );
    });
  }, [archiveRequests, archiveSearchQuery]);

  const filteredRollbackRequests = useMemo(() => {
    if (!rollbackSearchQuery.trim()) return rollbackRequests;
    const q = rollbackSearchQuery.toLowerCase();
    return rollbackRequests.filter((req) => {
      return (
        req.id.toLowerCase().includes(q) ||
        req.fileName.toLowerCase().includes(q) ||
        (req.groupName?.toLowerCase().includes(q) ?? false) ||
        (req.accountName?.toLowerCase().includes(q) ?? false) ||
        (req.uploadedBy?.toLowerCase().includes(q) ?? false) ||
        (req.rollbackRequestedBy?.toLowerCase().includes(q) ?? false) ||
        (req.rollbackReasonNote?.toLowerCase().includes(q) ?? false) ||
        (req.rollbackReason?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [rollbackRequests, rollbackSearchQuery]);

  const filteredPositionRequests = useMemo(() => {
    if (!positionSearchQuery.trim()) return positionRequests;
    const q = positionSearchQuery.toLowerCase();
    return positionRequests.filter(
      (req) =>
        (req.accounts?.account_name?.toLowerCase().includes(q) ?? false) ||
        req.requested_position_name.toLowerCase().includes(q) ||
        req.justification.toLowerCase().includes(q) ||
        (req.rejection_reason?.toLowerCase().includes(q) ?? false)
    );
  }, [positionRequests, positionSearchQuery]);

  // ── 0. Account Archives Queue (SA Only) ──────────────────────────────────
  if (selectedCategory === "account_archives") {
    const handleRefresh = () => {
      refetchArchive();
      refetchArchiveCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={archiveSearchQuery}
          onSearchChange={(val) => {
            setArchiveSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search account name, code, group, requester, remarks..."
          currentTab={archiveTab}
          onTabChange={(tab) => {
            setArchiveTab(tab);
            setPage(1);
          }}
          counts={archiveCounts}
          isCountsLoading={isArchiveCountsLoading}
          isCountsError={isArchiveCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isArchiveRefetching}
          isLoading={isArchiveLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isArchiveLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Account Archive Requests"
              description="Fetching pending account retirement and archive approvals..."
            />
          ) : isArchiveError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Archive Queue"
              description="An error occurred while fetching account archive requests."
              onRetry={handleRefresh}
            />
          ) : filteredArchiveRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                archiveSearchQuery
                  ? "No Matching Requests"
                  : archiveTab === "pending"
                  ? "No Pending Account Archive Requests"
                  : archiveTab === "approved"
                  ? "No Approved Account Archives"
                  : "No Rejected Account Archives"
              }
              description={
                archiveSearchQuery
                  ? `No requests match "${archiveSearchQuery}". Clear your search query to see all items.`
                  : archiveTab === "pending"
                  ? "All account archive requests have been reviewed and processed."
                  : archiveTab === "approved"
                  ? "No archived accounts found in this review queue."
                  : "No rejected archive requests found in this queue."
              }
            />
          ) : (
            <AccountArchiveDataTable
              requests={filteredArchiveRequests}
              tab={archiveTab}
              page={page}
              pageSize={pageSize}
              totalCount={archiveTotalCount}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── Rollbacks Queue (SA / HA) ─────────────────────────────────────────────
  if (selectedCategory === "rollbacks") {
    const handleRefresh = () => {
      refetchRollback();
      refetchRollbackCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={rollbackSearchQuery}
          onSearchChange={(val) => {
            setRollbackSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search batch #, file name, scope, requester, or rollback reason..."
          currentTab={rollbackTab}
          onTabChange={(tab) => {
            setRollbackTab(tab);
            setPage(1);
          }}
          counts={rollbackCounts}
          isCountsLoading={isRollbackCountsLoading}
          isCountsError={isRollbackCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isRollbackRefetching}
          isLoading={isRollbackLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isRollbackLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Rollback Requests"
              description="Fetching import batch rollback requests and governance status..."
            />
          ) : isRollbackError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Rollback Queue"
              description="An error occurred while fetching import batch rollback requests."
              onRetry={handleRefresh}
            />
          ) : filteredRollbackRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                rollbackSearchQuery
                  ? "No Matching Requests"
                  : rollbackTab === "pending"
                  ? "No Pending Rollback Requests"
                  : rollbackTab === "approved"
                  ? "No Executed Rollbacks"
                  : "No Rejected Rollback Requests"
              }
              description={
                rollbackSearchQuery
                  ? `No requests match "${rollbackSearchQuery}". Clear your search query to see all items.`
                  : rollbackTab === "pending"
                  ? "All import rollback requests have been reviewed and processed."
                  : rollbackTab === "approved"
                  ? "No executed import batch rollbacks found."
                  : "No rejected rollback requests found in this queue."
              }
            />
          ) : (
            <RollbackDataTable
              requests={filteredRollbackRequests}
              tab={rollbackTab}
              page={page}
              pageSize={pageSize}
              totalCount={rollbackTotalCount}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 1. New Store Requests Queue ──────────────────────────────────────────
  if (selectedCategory === "new_stores") {
    const handleRefresh = () => {
      refetchNewStores();
      refetchNewStoreCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={newStoreSearchQuery}
          onSearchChange={(val) => {
            setNewStoreSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search store, account, city, province, requester..."
          currentTab={newStoreTab}
          onTabChange={(tab) => {
            setNewStoreTab(tab);
            setPage(1);
          }}
          counts={newStoreCounts}
          isCountsLoading={isNewStoreCountsLoading}
          isCountsError={isNewStoreCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isNewStoreRefetching}
          isLoading={isNewStoreLoading}
          dateRange={newStoreDateRange}
          onDateRangeChange={(range) => {
            setNewStoreDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isNewStoreLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading New Store Requests"
              description="Fetching new store addition requests..."
            />
          ) : isNewStoreError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching new store requests."
              onRetry={handleRefresh}
            />
          ) : filteredNewStoreRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                newStoreSearchQuery
                  ? "No Matching Requests"
                  : newStoreTab === "pending"
                  ? "No Pending Store Requests"
                  : newStoreTab === "approved"
                  ? "No Approved Store Requests"
                  : "No Rejected Store Requests"
              }
              description={
                newStoreSearchQuery
                  ? `No requests match "${newStoreSearchQuery}". Clear your search query to see all items.`
                  : newStoreTab === "pending"
                  ? "All new store addition requests have been reviewed and processed."
                  : newStoreTab === "approved"
                  ? "No approved new store requests found in this queue."
                  : "No rejected new store requests found in this queue."
              }
            />
          ) : (
            <NewStoreDataTable
              requests={filteredNewStoreRequests}
              tab={newStoreTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredNewStoreRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 2. Vacancy Closures Queue ─────────────────────────────────────────────
  if (selectedCategory === "vacancy_closures") {
    const handleRefresh = () => {
      refetchClosures();
      refetchClosureCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={vacancyClosureSearchQuery}
          onSearchChange={(val) => {
            setVacancyClosureSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search VCode, store, position, requester..."
          currentTab={vacancyClosureTab}
          onTabChange={(tab) => {
            setVacancyClosureTab(tab);
            setPage(1);
          }}
          counts={closureCounts}
          isCountsLoading={isClosureCountsLoading}
          isCountsError={isClosureCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isClosureRefetching}
          isLoading={isClosureLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isClosureLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Vacancy Closures"
              description="Fetching vacancy closure requests..."
            />
          ) : isClosureError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching vacancy closure requests."
              onRetry={handleRefresh}
            />
          ) : filteredClosureRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                vacancyClosureSearchQuery
                  ? "No Matching Requests"
                  : vacancyClosureTab === "pending"
                  ? "No Pending Vacancy Closures"
                  : vacancyClosureTab === "approved"
                  ? "No Closed Vacancies"
                  : "No Rejected Vacancy Closures"
              }
              description={
                vacancyClosureSearchQuery
                  ? `No requests match "${vacancyClosureSearchQuery}". Clear your search query to see all items.`
                  : vacancyClosureTab === "pending"
                  ? "All vacancy closure requests have been reviewed and processed."
                  : vacancyClosureTab === "approved"
                  ? "No approved vacancy closure requests found in this queue."
                  : "No rejected vacancy closure requests found in this queue."
              }
            />
          ) : (
            <VacancyClosureDataTable
              requests={filteredClosureRequests}
              tab={vacancyClosureTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredClosureRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 3. HR Emploc Deletions Queue ─────────────────────────────────────────
  if (selectedCategory === "hr_emploc_deletions") {
    const handleRefresh = () => {
      refetchDeletions();
      refetchDeletionCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={deletionSearchQuery}
          onSearchChange={(val) => {
            setDeletionSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search employee, VCode, store, requester..."
          currentTab={hrEmplocTab}
          onTabChange={(tab) => {
            setHrEmplocTab(tab);
            setPage(1);
          }}
          counts={deletionCounts}
          isCountsLoading={isDeletionCountsLoading}
          isCountsError={isDeletionCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isDeletionRefetching}
          isLoading={isDeletionLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isDeletionLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Deletion Requests"
              description="Fetching HR Emploc deletion requests..."
            />
          ) : isDeletionError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching deletion requests."
              onRetry={handleRefresh}
            />
          ) : filteredDeletionRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                deletionSearchQuery
                  ? "No Matching Requests"
                  : hrEmplocTab === "pending"
                  ? "No Pending Deletion Requests"
                  : hrEmplocTab === "approved"
                  ? "No Approved Deletions"
                  : "No Rejected Deletions"
              }
              description={
                deletionSearchQuery
                  ? `No requests match "${deletionSearchQuery}". Clear your search to see all items.`
                  : hrEmplocTab === "pending"
                  ? "All HR Emploc deletion requests have been reviewed and processed."
                  : hrEmplocTab === "approved"
                  ? "No approved HR Emploc deletion requests found in this queue."
                  : "No rejected HR Emploc deletion requests found in this queue."
              }
            />
          ) : (
            <HrEmplocDeletionDataTable
              requests={filteredDeletionRequests}
              tab={hrEmplocTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredDeletionRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 4. Headcount Approvals Queue ─────────────────────────────────────────
  if (selectedCategory === "headcount") {
    const handleRefresh = () => {
      refetch();
      refetchHeadcountCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={searchQuery}
          onSearchChange={(val) => {
            setSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search store, VCode, position, requester..."
          currentTab={headcountTab}
          onTabChange={(tab) => {
            setHeadcountTab(tab);
            setPage(1);
          }}
          counts={headcountCounts}
          isCountsLoading={isHeadcountCountsLoading}
          isCountsError={isHeadcountCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isRefetching}
          isLoading={isLoading}
          dateRange={headcountDateRange}
          onDateRangeChange={(range) => {
            setHeadcountDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Headcount Requests"
              description="Fetching quota amendments and headcount requests..."
            />
          ) : isError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching pending headcount requests."
              onRetry={handleRefresh}
            />
          ) : filteredRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                searchQuery
                  ? "No Matching Requests"
                  : headcountTab === "pending"
                  ? "No Pending Headcount Requests"
                  : headcountTab === "approved"
                  ? "No Approved Headcount Requests"
                  : "No Rejected Headcount Requests"
              }
              description={
                searchQuery
                  ? `No requests match "${searchQuery}". Clear your search query to see all items.`
                  : headcountTab === "pending"
                  ? "All headcount requests and quota amendments have been reviewed and processed."
                  : headcountTab === "approved"
                  ? "No approved headcount requests found in this queue."
                  : "No rejected headcount requests found in this queue."
              }
            />
          ) : (
            <HeadcountDataTable
              requests={filteredRequests}
              tab={headcountTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 6. Account Sign-Up Requests Queue ─────────────────────────────────────
  if (selectedCategory === "account_requests") {
    const handleRefresh = () => {
      refetchAccount();
      refetchAccountCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar<AccountRequestStatus>
          searchQuery={accountSearchQuery}
          onSearchChange={(val) => {
            setAccountSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search applicant, email, phone, requested role..."
          currentTab={accountTab}
          onTabChange={(tab) => {
            setAccountTab(tab);
            setPage(1);
          }}
          counts={accountCounts}
          isCountsLoading={isAccountCountsLoading}
          isCountsError={isAccountCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isAccountRefetching}
          isLoading={isAccountLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isAccountLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Account Sign-Up Requests"
              description="Fetching pending user registration and access requests..."
            />
          ) : isAccountError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching account sign-up requests."
              onRetry={handleRefresh}
            />
          ) : filteredAccountRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                accountSearchQuery
                  ? "No Matching Requests"
                  : accountTab === "pending"
                  ? "No Pending Sign-Up Requests"
                  : accountTab === "approved"
                  ? "No Approved Sign-Up Requests"
                  : "No Rejected Sign-Up Requests"
              }
              description={
                accountSearchQuery
                  ? `No requests match "${accountSearchQuery}". Clear your search query to see all items.`
                  : accountTab === "pending"
                  ? "All user registration requests have been reviewed and provisioned."
                  : accountTab === "approved"
                  ? "No approved account requests found in this queue."
                  : "No rejected account requests found in this queue."
              }
            />
          ) : (
            <AccountRequestDataTable
              requests={filteredAccountRequests}
              tab={accountTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredAccountRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 5. Applicant Movement Requests (AMR) Queue ───────────────────────────
  if (selectedCategory === "applicant_movements") {
    const handleRefresh = () => {
      refetchMovements();
      refetchMovementCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={movementSearchQuery}
          onSearchChange={(val) => {
            setMovementSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search applicant, VCode, store, requester..."
          currentTab={movementTab}
          onTabChange={(tab) => {
            setMovementTab(tab);
            setPage(1);
          }}
          counts={movementCounts}
          isCountsLoading={isMovementCountsLoading}
          isCountsError={isMovementCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isMovementRefetching}
          isLoading={isMovementLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isMovementLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Applicant Movement Requests"
              description="Fetching candidate transfer and swap requisitions..."
            />
          ) : isMovementError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching pending applicant movements."
              onRetry={handleRefresh}
            />
          ) : filteredMovementRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                movementSearchQuery
                  ? "No Matching Movement Requests"
                  : movementTab === "pending"
                  ? "No Pending Movement Requests"
                  : movementTab === "approved"
                  ? "No Approved Movement Requests"
                  : "No Rejected Movement Requests"
              }
              description={
                movementSearchQuery
                  ? `No requests match "${movementSearchQuery}". Clear your search query to see all items.`
                  : movementTab === "pending"
                  ? "All applicant transfer and swap requests have been reviewed and resolved."
                  : movementTab === "approved"
                  ? "No approved applicant movements found in this queue."
                  : "No rejected applicant movements found in this queue."
              }
            />
          ) : (
            <ApplicantMovementDataTable
              requests={filteredMovementRequests}
              tab={movementTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredMovementRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 6. Account Deactivations Queue ───────────────────────────────────────
  if (selectedCategory === "deactivations") {
    const handleRefreshDeactivations = () => {
      refetchDeactivations();
      refetchDeactCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar<DeactivationStatusTab>
          searchQuery={deactivationSearchQuery}
          onSearchChange={(val) => {
            setDeactivationSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search employee, ID, store, position, account..."
          currentTab={deactivationTab}
          onTabChange={(tab) => {
            setDeactivationTab(tab);
            setPage(1);
          }}
          counts={deactCounts}
          isCountsLoading={isDeactCountsLoading}
          isCountsError={isDeactCountsError}
          approvedLabel="Deactivated"
          onRefresh={handleRefreshDeactivations}
          isRefreshing={isDeactRefetching}
          isLoading={isDeactLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isDeactLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Deactivation Requests"
              description="Fetching live employee deactivation and separation clearance requests..."
            />
          ) : isDeactError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching deactivation requests."
              onRetry={handleRefreshDeactivations}
            />
          ) : filteredDeactivationRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                deactivationSearchQuery
                  ? "No Matching Deactivation Requests"
                  : deactivationTab === "pending"
                  ? "No Pending Deactivation Requests"
                  : deactivationTab === "approved"
                  ? "No Deactivated Records"
                  : "No Rejected Deactivation Requests"
              }
              description={
                deactivationSearchQuery
                  ? `No requests match "${deactivationSearchQuery}". Clear your search query to see all items.`
                  : deactivationTab === "pending"
                  ? "All employee separation clearances and deactivation requests have been processed."
                  : deactivationTab === "approved"
                  ? "No approved or completed employee deactivations found in this queue."
                  : "No rejected employee deactivation requests found in this queue."
              }
            />
          ) : (
            <DeactivationDataTable
              requests={filteredDeactivationRequests}
              tab={deactivationTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredDeactivationRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 8. Roving Coverage Groups Review Queue ──────────────────────────────
  if (selectedCategory === "coverage") {
    const handleRefresh = () => {
      refetchRoving();
      refetchCoverageCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={rovingSearchQuery}
          onSearchChange={(val) => {
            setRovingSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search group name, code, account, requester..."
          currentTab={coverageTab}
          onTabChange={(tab) => {
            setCoverageTab(tab);
            setPage(1);
          }}
          counts={coverageCounts}
          isCountsLoading={isCoverageCountsLoading}
          isCountsError={isCoverageCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isRovingRefetching}
          isLoading={isRovingLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isRovingLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Roving Coverage Groups"
              description="Fetching coverage group structural requests..."
            />
          ) : isRovingError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Coverage Requests"
              description="An error occurred while fetching pending coverage requests."
              onRetry={handleRefresh}
            />
          ) : filteredRovingRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                rovingSearchQuery
                  ? "No Matching Coverage Group Requests"
                  : coverageTab === "pending"
                  ? "No Pending Coverage Group Requests"
                  : coverageTab === "approved"
                  ? "No Approved Coverage Requests"
                  : "No Rejected Coverage Requests"
              }
              description={
                rovingSearchQuery
                  ? `No requests match "${rovingSearchQuery}". Clear your search query to see all items.`
                  : coverageTab === "pending"
                  ? "All CENCOM roving coverage group structural requests have been processed."
                  : coverageTab === "approved"
                  ? "No approved coverage group requests found in this queue."
                  : "No rejected coverage group requests found in this queue."
              }
            />
          ) : (
            <CoverageDataTable
              requests={filteredRovingRequests}
              tab={coverageTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredRovingRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 9. Reliever Endorsements Review Queue ────────────────────────────────
  if (selectedCategory === "relievers") {
    const handleRefresh = () => {
      refetchRelievers();
      refetchRelieverCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={relieverSearchQuery}
          onSearchChange={(val) => {
            setRelieverSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search reliever name, ID, store, account, requester..."
          currentTab={relieverTab}
          onTabChange={(tab) => {
            setRelieverTab(tab);
            setPage(1);
          }}
          counts={relieverCounts}
          isCountsLoading={isRelieverCountsLoading}
          isCountsError={isRelieverCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isRelieverRefetching}
          isLoading={isRelieverLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        {/* Requests List Area */}
        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isRelieverLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Reliever Deployments"
              description="Fetching reliever endorsement requests from workforce pool..."
            />
          ) : isRelieverError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Reliever Deployments"
              description="An error occurred while fetching pending reliever endorsement requests."
              onRetry={handleRefresh}
            />
          ) : filteredRelieverRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                relieverSearchQuery
                  ? "No Matching Reliever Endorsements"
                  : relieverTab === "pending"
                  ? "No Pending Reliever Endorsements"
                  : relieverTab === "approved"
                  ? "No Approved Reliever Deployments"
                  : "No Rejected Reliever Deployments"
              }
              description={
                relieverSearchQuery
                  ? `No requests match "${relieverSearchQuery}". Clear your search query to see all items.`
                  : relieverTab === "pending"
                  ? "All workforce pool reliever endorsements have been processed."
                  : relieverTab === "approved"
                  ? "No approved reliever endorsements found in this queue."
                  : "No rejected reliever endorsements found in this queue."
              }
            />
          ) : (
            <RelieverDataTable
              requests={filteredRelieverRequests}
              tab={relieverTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredRelieverRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── 12. Position Requests Queue (Data Team Standardization) ──────────────
  if (selectedCategory === "position_requests") {
    const handleRefresh = () => {
      refetchPositions();
      refetchPositionCounts();
    };

    return (
      <div className="flex h-full flex-col">
        <QueueToolbar
          searchQuery={positionSearchQuery}
          onSearchChange={(val) => {
            setPositionSearchQuery(val);
            setPage(1);
          }}
          searchPlaceholder="Search account, position, justification..."
          currentTab={positionTab}
          onTabChange={(tab) => {
            setPositionTab(tab);
            setPage(1);
          }}
          counts={positionCounts}
          isCountsLoading={isPositionCountsLoading}
          isCountsError={isPositionCountsError}
          onRefresh={handleRefresh}
          isRefreshing={isPositionRefetching}
          isLoading={isPositionLoading}
          dateRange={sharedDateRange}
          onDateRangeChange={(range) => {
            setSharedDateRange(range);
            setPage(1);
          }}
        />

        <div className="mt-4 flex-1 min-h-0 flex flex-col">
          {isPositionLoading ? (
            <ApprovalsDataState
              kind="loading"
              title="Loading Position Requests"
              description="Fetching unlisted position requests..."
            />
          ) : isPositionError ? (
            <ApprovalsDataState
              kind="error"
              title="Failed to Load Queue"
              description="An error occurred while fetching position requests."
              onRetry={handleRefresh}
            />
          ) : filteredPositionRequests.length === 0 ? (
            <ApprovalsDataState
              kind="empty"
              title={
                positionSearchQuery
                  ? "No Matching Requests"
                  : positionTab === "pending"
                  ? "No Pending Position Requests"
                  : positionTab === "approved"
                  ? "No Approved Position Requests"
                  : "No Rejected Position Requests"
              }
              description={
                positionSearchQuery
                  ? `No requests match "${positionSearchQuery}". Clear your search query to see all items.`
                  : positionTab === "pending"
                  ? "All position requests have been reviewed and standardized."
                  : positionTab === "approved"
                  ? "No approved position requests found in this queue."
                  : "No rejected position requests found in this queue."
              }
            />
          ) : (
            <PositionRequestsDataTable
              requests={filteredPositionRequests}
              tab={positionTab}
              page={page}
              pageSize={pageSize}
              totalCount={filteredPositionRequests.length}
              onPageChange={setPage}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize);
                setPage(1);
              }}
            />
          )}
        </div>
      </div>
    );
  }

  // ── Fallback Pane for Unmapped Categories ────────────────────────────────
  const count = counts[selectedCategory] ?? 0;
  const linkInfo = CATEGORY_LINKS[selectedCategory];

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="border-b border-border-default pb-4">
        <div className="flex items-center gap-2">
          <h2 className="text-lg font-semibold text-text-primary">
            {currentCategoryConfig.label}
          </h2>
          {count > 0 && (
            <span className="rounded-full bg-brand-subtle px-2.5 py-0.5 text-xs font-semibold text-text-brand-bold">
              {count} pending
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-text-secondary">
          {currentCategoryConfig.description}
        </p>
      </div>

      {/* Info Card */}
      <div className="mt-6 rounded-xl border border-border-default bg-surface-base p-8 text-center shadow-xs">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-surface-subtle text-text-secondary">
          <Building2 className="h-6 w-6" />
        </div>

        <h3 className="mt-4 text-base font-semibold text-text-primary">
          {currentCategoryConfig.label} Queue
        </h3>

        <p className="mx-auto mt-2 max-w-md text-xs leading-relaxed text-text-secondary">
          There {count === 1 ? "is" : "are"}{" "}
          <span className="font-semibold text-text-primary">{count}</span>{" "}
          pending request{count !== 1 ? "s" : ""} registered in the database for{" "}
          <span className="font-semibold text-text-primary">{currentCategoryConfig.label}</span>.
          Operational review is routed through the dedicated module pipeline and mobile workflow.
        </p>

        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          {Boolean(linkInfo) && (
            <Link
              href={(linkInfo as { href: string; label: string }).href}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-brand-300 bg-brand-50 px-4 text-xs font-semibold text-brand-700 shadow-2xs hover:bg-brand-100 transition"
            >
              <span>{(linkInfo as { href: string; label: string }).label}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}

          <button
            type="button"
            onClick={() => onSelectCategory("headcount")}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border-default bg-surface-base px-4 text-xs font-medium text-text-secondary shadow-2xs hover:bg-surface-hover transition"
          >
            <Users className="h-3.5 w-3.5" />
            <span>Switch to Headcount Approvals Queue</span>
          </button>
        </div>
      </div>
    </div>
  );
}
