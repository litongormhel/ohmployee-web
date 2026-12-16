// app/(dashboard)/hr-emploc/page.tsx
"use client";

import { useEffect, useMemo, useRef, useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import {
  FileSearch,
  Send,
  Loader2,
  CheckCircle2,
  Clock,
  AlertCircle,
  FileText,
  RotateCcw,
  Search,
  X,
  Download,
  ChevronDown,
  LayoutGrid,
  Table2,
} from "lucide-react";
import { Modal } from "@/components/shared/Modal";
import {
  HrEmplocTable,
  type HrEmplocQueue,
} from "@/components/hr-emploc/HrEmplocTable";
import { HrEmplocCardList } from "@/components/hr-emploc/HrEmplocCardList";
import { HrEmplocDetailDrawer } from "@/components/hr-emploc/HrEmplocDetailDrawer";
import {
  getWebHrEmplocSummary,
  listWebHrEmplocs,
  useBulkMoveToPlantilla,
  fetchHrEmplocsForExport,
  downloadCsv,
  HrEmplocDataError,
  type HrEmplocListItem,
  type HrEmplocAttachment,
  type BulkMoveResultItem,
} from "@/lib/queries/hr_emploc";
import { AddEmplocModal } from "@/components/hr-emploc/AddEmplocModal";
import { UploadDocsModal } from "@/components/hr-emploc/UploadDocsModal";
import { DocumentPreviewModal } from "@/components/hr-emploc/DocumentPreviewModal";
import { EditEmplocModal } from "@/components/hr-emploc/EditEmplocModal";
import { TagDeficiencyModal } from "@/components/hr-emploc/TagDeficiencyModal";
import { ReviewRevertModal } from "@/components/hr-emploc/ReviewRevertModal";
import { HrEmplocSavedViewsModal } from "@/components/hr-emploc/HrEmplocSavedViewsModal";
import {
  useHrEmplocSavedViews,
  type HrEmplocFilterState,
  type HrEmplocSavedView,
} from "@/components/hr-emploc/useHrEmplocSavedViews";
import { createClient } from "@/lib/supabase/client";
import { useCurrentUser } from "@/lib/auth";
import { hasFullAccess, isEncoder } from "@/lib/rbac";

const queueTabs: Array<{
  value: HrEmplocQueue;
  label: string;
  icon: typeof Clock;
}> = [
  {
    value: "pending",
    label: "Pending",
    icon: Clock,
  },
  {
    value: "for_emploc",
    label: "For Emploc",
    icon: FileText,
  },
  {
    value: "correction",
    label: "Correction",
    icon: AlertCircle,
  },
  {
    value: "review",
    label: "Review",
    icon: FileSearch,
  },
  {
    value: "deployed",
    label: "Deployed",
    icon: CheckCircle2,
  },
];

function getErrorKind(error: unknown) {
  return error instanceof HrEmplocDataError ? error.kind : null;
}

function normalizeHrEmplocQueue(param: string | null | undefined): HrEmplocQueue | null {
  if (!param) return null;
  const clean = param.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (clean === "pending") return "pending";
  if (clean.includes("foremploc") || clean === "emploc") return "for_emploc";
  if (clean.includes("correction") || clean.includes("deficien")) return "correction";
  if (clean.includes("review") || clean.includes("verif")) return "review";
  if (clean === "deployed" || clean === "ready") return "deployed";
  return null;
}

function HrEmplocPageContent() {
  const searchParams = useSearchParams();
  const urlSearch = (searchParams.get("search") || searchParams.get("emploc_no") || searchParams.get("q") || "").trim();
  const urlId = searchParams.get("id") || searchParams.get("emplocId") || searchParams.get("selected") || null;
  const urlQueue = searchParams.get("queue") || searchParams.get("tab") || searchParams.get("status");
  const urlView = (searchParams.get("view") || searchParams.get("display") || "").toLowerCase();

  const validQueue = normalizeHrEmplocQueue(urlQueue) || "pending";

  // Restore view mode from URL param or localStorage on mount (survives refresh)
  const [viewMode, setViewMode] = useState<"table" | "card">(() => {
    if (urlView === "card" || urlView === "cards") return "card";
    if (urlView === "table") return "table";
    if (typeof window === "undefined") return "table";
    try {
      const stored = localStorage.getItem("ohm_hr_emploc_view_mode");
      if (stored === "card" || stored === "table") {
        return stored;
      }
    } catch (e) {
      console.error("Failed to read HR Emploc view mode from localStorage:", e);
    }
    return window.innerWidth < 768 ? "card" : "table";
  });

  // Persist view mode to localStorage when it changes
  useEffect(() => {
    try {
      localStorage.setItem("ohm_hr_emploc_view_mode", viewMode);
    } catch (e) {
      console.error("Failed to persist HR Emploc view mode to localStorage:", e);
    }
  }, [viewMode]);

  // Search params tracking for reactive in-render state adjustment
  const [prevUrlSearch, setPrevUrlSearch] = useState(urlSearch);
  const [prevUrlId, setPrevUrlId] = useState(urlId);
  const [prevUrlQueue, setPrevUrlQueue] = useState(validQueue);

  const [queue, setQueue] = useState<HrEmplocQueue>(validQueue);
  const [searchDraft, setSearchDraft] = useState(urlSearch);
  const [search, setSearch] = useState(urlSearch);
  const [accountId, setAccountId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => (viewMode === "card" ? 12 : 10));
  const [selectedId, setSelectedId] = useState<string | null>(urlId);

  // Adjust state during render when URL search params change
  if (urlSearch !== prevUrlSearch) {
    setPrevUrlSearch(urlSearch);
    setSearchDraft(urlSearch);
    setSearch(urlSearch);
    setPage(1);
  }
  if (validQueue !== prevUrlQueue) {
    setPrevUrlQueue(validQueue);
    setQueue(validQueue);
  }
  if (urlId !== prevUrlId) {
    setPrevUrlId(urlId);
    if (urlId) {
      setSelectedId(urlId);
    }
  }

  // Live-search debounce: sync searchDraft -> search automatically after 300ms
  useEffect(() => {
    const trimmed = searchDraft.trim();
    if (trimmed === search) return;
    const timer = window.setTimeout(() => {
      setSearch(trimmed);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchDraft, search]);

  // Modal target states
  const [assignTarget, setAssignTarget] = useState<HrEmplocListItem | null>(null);
  const [editTarget, setEditTarget] = useState<HrEmplocListItem | null>(null);
  const [editModalInitialTab, setEditModalInitialTab] = useState<"edit" | "revert">("edit");
  const [showAllDeployed, setShowAllDeployed] = useState(false);
  const [correctionTarget, setCorrectionTarget] = useState<HrEmplocListItem | null>(null);
  const [uploadTarget, setUploadTarget] = useState<HrEmplocListItem | null>(null);
  const [revertReviewTarget, setRevertReviewTarget] = useState<HrEmplocListItem | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{
    attachments: HrEmplocAttachment[];
    initialIndex?: number;
  } | null>(null);
  const [bulkResultModal, setBulkResultModal] = useState<{
    isOpen: boolean;
    moved: number;
    skipped: number;
    results: BulkMoveResultItem[];
  } | null>(null);

  // Saved Views
  const { savedViews, saveView, updateView, deleteView } = useHrEmplocSavedViews();
  const [isSavedViewsModalOpen, setIsSavedViewsModalOpen] = useState(false);

  // Export dropdown state
  const [isExporting, setIsExporting] = useState(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const exportDropdownRef = useRef<HTMLDivElement>(null);

  // Notifications
  const [successToast, setSuccessToast] = useState<{ message: string } | null>(null);
  const [errorToast, setErrorToast] = useState<{ message: string } | null>(null);
  const currentUser = useCurrentUser();
  const canBulkDeployAndExport = Boolean(
    currentUser && (hasFullAccess(currentUser) || isEncoder(currentUser))
  );

  const bulkMoveMutation = useBulkMoveToPlantilla();

  // Accounts & Groups lookup query for compact filter dropdowns
  const accountsQuery = useQuery({
    queryKey: ["filter-accounts-list"],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase
        .from("accounts")
        .select("id, account_name, group_id, groups(group_name)")
        .order("account_name");
      if (error) return [];
      return (data ?? []).map((row) => ({
        id: row.id as string,
        name: row.account_name as string,
        groupId: row.group_id as string | null,
        groupName: Array.isArray(row.groups)
          ? ((row.groups[0] as unknown as Record<string, unknown>)?.group_name as string | null)
          : row.groups && typeof row.groups === "object"
          ? ((row.groups as unknown as Record<string, unknown>).group_name as string | null)
          : null,
      }));
    },
    staleTime: 60_000,
  });

  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);

  const uniqueGroups = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of accounts) {
      if (a.groupId && a.groupName) {
        map.set(a.groupId, a.groupName);
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [accounts]);

  function updateQueue(nextQueue: HrEmplocQueue) {
    setQueue(nextQueue);
    setPage(1);
    setSelectedId(null);
  }

  function applySearch() {
    setSearch(searchDraft.trim());
    setPage(1);
    setSelectedId(null);
  }

  function clearAllFilters() {
    setSearchDraft("");
    setSearch("");
    setAccountId("");
    setGroupId("");
    setPage(1);
    setSelectedId(null);
  }

  function selectRow(row: HrEmplocListItem) {
    setSelectedId(row.id);
  }

  function updatePage(nextPage: number) {
    setPage(nextPage);
    setSelectedId(null);
  }

  function retryQueryReads() {
    void summaryQuery.refetch();
    void listQuery.refetch();
  }

  async function handleBulkMove() {
    if (window.confirm("Deploy all ready candidates into Plantilla slots?")) {
      const results = await bulkMoveMutation.mutateAsync();
      const moved = results.filter((r) => r.result === "moved").length;
      const skipped = results.filter((r) => r.result === "skipped").length;
      setBulkResultModal({
        isOpen: true,
        moved,
        skipped,
        results,
      });
      retryQueryReads();
    }
  }

  // Close export dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        exportDropdownRef.current &&
        !exportDropdownRef.current.contains(event.target as Node)
      ) {
        setIsExportMenuOpen(false);
      }
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setIsExportMenuOpen(false);
      }
    }
    if (isExportMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      document.addEventListener("keydown", handleKeyDown);
      return () => {
        document.removeEventListener("mousedown", handleClickOutside);
        document.removeEventListener("keydown", handleKeyDown);
      };
    }
  }, [isExportMenuOpen]);

  async function handleExport(scope: "current_view" | "masterlist") {
    setIsExportMenuOpen(false);
    setIsExporting(true);
    setErrorToast(null);

    try {
      const exportFilters = {
        search: search || undefined,
        accountId: accountId || undefined,
        groupId: groupId || undefined,
      };

      const result = await fetchHrEmplocsForExport(scope, queue, exportFilters);
      downloadCsv(result.csv, result.filename);

      setSuccessToast({
        message: `Successfully exported ${result.rowCount} records to ${result.filename}`,
      });
      setTimeout(() => {
        setSuccessToast((prev) => (prev?.message.includes(result.filename) ? null : prev));
      }, 6000);
    } catch (err) {
      console.error("[hr-emploc export error]", err);
      const message = err instanceof Error ? err.message : "Failed to generate CSV export.";
      setErrorToast({ message: `Export failed: ${message}` });
      setTimeout(() => {
        setErrorToast(null);
      }, 6000);
    } finally {
      setIsExporting(false);
    }
  }

  const currentFilters: HrEmplocFilterState = useMemo(
    () => ({
      queue,
      search,
      accountId,
      groupId,
    }),
    [queue, search, accountId, groupId]
  );

  function handleApplySavedView(view: HrEmplocSavedView) {
    setQueue(view.filters.queue);
    setSearchDraft(view.filters.search || "");
    setSearch(view.filters.search || "");
    setAccountId(view.filters.accountId || "");
    setGroupId(view.filters.groupId || "");
    setPage(1);
    setSelectedId(null);
    setIsSavedViewsModalOpen(false);

    setSuccessToast({
      message: `Applied saved view "${view.name}".`,
    });
    setTimeout(() => {
      setSuccessToast((prev) => (prev?.message.includes(view.name) ? null : prev));
    }, 5000);
  }

  function handleSaveView(name: string, filters: HrEmplocFilterState) {
    saveView(name, filters);
    setSuccessToast({
      message: `Saved view preset "${name}" successfully.`,
    });
    setTimeout(() => {
      setSuccessToast((prev) => (prev?.message.includes(name) ? null : prev));
    }, 5000);
  }

  function handleUpdateView(id: string, name: string, filters: HrEmplocFilterState) {
    updateView(id, name, filters);
    setSuccessToast({
      message: `Updated view preset "${name}" with current filters.`,
    });
    setTimeout(() => {
      setSuccessToast((prev) => (prev?.message.includes(name) ? null : prev));
    }, 5000);
  }

  function handleDeleteView(id: string, name: string) {
    deleteView(id);
    setSuccessToast({
      message: `Deleted view preset "${name}".`,
    });
    setTimeout(() => {
      setSuccessToast((prev) => (prev?.message.includes(name) ? null : prev));
    }, 5000);
  }

  // Group filter parameters for list query
  const listParams = useMemo(
    () => ({
      queue,
      accountId: accountId.trim() || undefined,
      groupId: groupId.trim() || undefined,
      search: search.trim() || undefined,
      page,
      pageSize,
      deployedWindowDays: queue === "deployed" && !showAllDeployed ? 30 : null,
    }),
    [queue, accountId, groupId, search, page, pageSize, showAllDeployed]
  );

  // Summary query parameters across all tabs
  const summaryParams = useMemo(
    () => ({
      accountId: accountId.trim() || undefined,
      groupId: groupId.trim() || undefined,
      search: search.trim() || undefined,
    }),
    [accountId, groupId, search]
  );

  // Queries
  const summaryQuery = useQuery({
    queryKey: ["hr-emploc-summary", summaryParams],
    queryFn: () => getWebHrEmplocSummary(summaryParams),
    retry: false,
  });

  const listQuery = useQuery({
    queryKey: ["hr-emploc-list", listParams],
    queryFn: () => listWebHrEmplocs(listParams),
    retry: false,
  });

  const rows = listQuery.data?.data ?? [];
  const totalCount = listQuery.data?.totalCount ?? 0;

  const listErrorKind = getErrorKind(listQuery.error);
  const summaryErrorKind = getErrorKind(summaryQuery.error);
  const errorKind = listErrorKind ?? summaryErrorKind;
  const blocked = errorKind === "access_denied";

  const hasAutoOpenedRef = useRef<string | null>(null);
  useEffect(() => {
    const currentRows = listQuery.data?.data ?? [];
    if (!selectedId && currentRows.length > 0) {
      const targetQuery = urlSearch.toUpperCase();
      if (targetQuery && hasAutoOpenedRef.current !== targetQuery) {
        const exactMatch = currentRows.find(
          (r) =>
            (r.employeeNo && r.employeeNo.toUpperCase() === targetQuery) ||
            (r.vcode && r.vcode.toUpperCase() === targetQuery) ||
            (r.applicantName && r.applicantName.toUpperCase() === targetQuery)
        );
        if (exactMatch) {
          hasAutoOpenedRef.current = targetQuery;
          const timer = setTimeout(() => {
            setSelectedId(exactMatch.id);
          }, 0);
          return () => clearTimeout(timer);
        }
      }
    }
  }, [listQuery.data, selectedId, urlSearch]);

  const activeQueueLabel =
    queueTabs.find((tab) => tab.value === queue)?.label ?? "Compliance Queue";

  // Tab counters computation with live fetched row parity
  const tabCounts: Record<HrEmplocQueue, number> = useMemo(() => {
    const summary = summaryQuery.data;
    const counts: Record<HrEmplocQueue, number> = {
      pending: summary?.pending ?? 0,
      for_emploc: summary?.forEmploc ?? summary?.for_emploc_count ?? 0,
      correction: summary?.correction ?? 0,
      review: summary?.review ?? 0,
      deployed: summary?.deployed ?? summary?.ready ?? 0,
      ready: summary?.ready ?? 0,
      deficiency: summary?.correction ?? 0,
      complete: summary?.ready ?? 0,
      deletion_pending: summary?.pendingDeletion ?? 0,
      all: 0,
    };

    // Ensure active tab accurately matches live fetched rows count from listQuery
    if (listQuery.data?.totalCount !== undefined && !listQuery.isLoading) {
      counts[queue] = listQuery.data.totalCount;
    }

    return counts;
  }, [summaryQuery.data, listQuery.data, listQuery.isLoading, queue]);

  const totalMasterlistCount = useMemo(() => {
    const s = summaryQuery.data;
    if (!s) return 0;
    return (
      (s.pending ?? 0) +
      (s.forEmploc ?? s.for_emploc_count ?? 0) +
      (s.correction ?? 0) +
      (s.review ?? 0) +
      (s.deployed ?? s.ready ?? 0)
    );
  }, [summaryQuery.data]);

  const isAnyFilterActive = Boolean(searchDraft.trim() || search || accountId || groupId);

  return (
    <div className="flex h-full min-h-[calc(100vh-7rem)] flex-col gap-4 text-text-primary">
      {successToast && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-muted px-4 py-3 text-sm text-text-primary shadow-xs animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-50 text-brand-700 font-bold text-xs">
              ✓
            </span>
            <span className="font-medium text-xs sm:text-sm">{successToast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setSuccessToast(null)}
            className="rounded p-1 text-text-muted hover:bg-surface-hover hover:text-text-primary transition-colors cursor-pointer"
            aria-label="Dismiss notification"
          >
            ✕
          </button>
        </div>
      )}

      {errorToast && (
        <div
          role="alert"
          aria-live="assertive"
          className="flex items-center justify-between gap-3 rounded-lg border border-danger-border bg-danger-bg px-4 py-3 text-sm text-danger-text shadow-xs animate-in fade-in slide-in-from-top-2 duration-200"
        >
          <div className="flex items-center gap-2">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-surface-base text-danger-text font-bold text-xs border border-danger-border">
              ✕
            </span>
            <span className="font-semibold text-xs sm:text-sm">{errorToast.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorToast(null)}
            className="rounded p-1 text-danger-text hover:bg-danger-bg/50 transition-colors cursor-pointer"
            aria-label="Dismiss error notification"
          >
            ✕
          </button>
        </div>
      )}

      {/* Status Tabs Navigation & Actions (Saved View + Export Data aligned to the right) */}
      <div
        aria-label="HR Emploc queue filter"
        className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface p-2 shadow-2xs"
      >
        <div
          role="tablist"
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scrollbar-none min-w-0"
        >
          {queueTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = queue === tab.value;
            const count = tabCounts[tab.value];
            return (
              <button
                key={tab.value}
                aria-selected={isActive}
                className={`group inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                  isActive
                    ? "border-tab-active-border bg-tab-active-bg text-tab-active-text shadow-2xs"
                    : "border-transparent bg-transparent text-text-secondary hover:border-border-default hover:bg-surface-hover hover:text-text-primary"
                }`}
                onClick={() => updateQueue(tab.value)}
                role="tab"
                type="button"
              >
                {Icon && (
                  <Icon
                    className={`w-4 h-4 shrink-0 transition-colors ${
                      isActive
                        ? "text-tab-active-text"
                        : "text-text-muted group-hover:text-text-secondary"
                    }`}
                  />
                )}
                <span>{tab.label}</span>
                <span
                  className={`ml-1.5 shrink-0 rounded-full px-1.5 py-0.5 font-sans tabular-nums text-xs font-semibold shadow-2xs transition-colors ${
                    isActive
                      ? "bg-brand-button text-brand-button-text"
                      : "bg-surface-muted text-text-secondary border border-border-default"
                  }`}
                >
                  {summaryQuery.isLoading ? "–" : count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Right-hand side actions: View Toggle, Saved View & Export Data dropdown */}
        <div className="ml-auto shrink-0 flex items-center gap-2">
          {/* Table / Cards View Toggle (Parity with Vacancy & Plantilla) */}
          <div
            className="inline-flex h-9 shrink-0 items-center rounded-lg border border-border-subtle bg-surface-muted p-0.5"
            role="group"
            aria-label="View mode"
          >
            <button
              type="button"
              onClick={() => {
                setViewMode("table");
                setPageSize(10);
                setPage(1);
              }}
              aria-pressed={viewMode === "table"}
              className={`inline-flex h-7.5 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === "table"
                  ? "bg-surface text-text-primary shadow-2xs"
                  : "text-text-secondary hover:text-text-primary"
              }`}
              title="Table view"
            >
              <Table2 className="w-3.5 h-3.5 shrink-0" />
              <span>Table</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setViewMode("card");
                setPageSize(12);
                setPage(1);
              }}
              aria-pressed={viewMode === "card"}
              className={`inline-flex h-7.5 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === "card"
                  ? "bg-surface text-text-primary shadow-2xs"
                  : "text-text-secondary hover:text-text-primary"
              }`}
              title="Card view"
            >
              <LayoutGrid className="w-3.5 h-3.5 shrink-0" />
              <span>Cards</span>
            </button>
          </div>

          {/* Saved View */}
          <button
            type="button"
            onClick={() => setIsSavedViewsModalOpen(true)}
            aria-label="Open saved views and presets"
            className="h-9 text-xs font-semibold border border-border-subtle bg-surface hover:bg-surface-hover px-3 flex items-center gap-1.5 rounded-lg text-text-primary transition-colors cursor-pointer"
          >
            <FileSearch className="w-3.5 h-3.5 shrink-0 text-text-secondary" />
            <span>Saved View</span>
            {savedViews.length > 0 && (
              <span className="rounded-full bg-brand-50 border border-brand-200 px-1.5 py-0.2 text-[10px] font-semibold text-brand-700">
                {savedViews.length}
              </span>
            )}
          </button>

          {/* Export Data dropdown */}
          {canBulkDeployAndExport && (
            <div className="relative" ref={exportDropdownRef}>
              <button
                type="button"
                disabled={isExporting}
                onClick={() => setIsExportMenuOpen((prev) => !prev)}
                aria-expanded={isExportMenuOpen}
                aria-haspopup="menu"
                className="h-9 text-xs font-semibold border border-border-subtle bg-surface hover:bg-surface-hover px-3 flex items-center gap-1.5 rounded-lg text-text-primary transition-colors disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin text-brand-600" />
                ) : (
                  <Download className="w-4 h-4 shrink-0 text-text-secondary" />
                )}
                <span>{isExporting ? "Exporting..." : "Export Data"}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 shrink-0 text-text-muted transition-transform duration-150 ${
                    isExportMenuOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {isExportMenuOpen && (
                <div
                  role="menu"
                  aria-label="Export options"
                  className="absolute right-0 top-full mt-1.5 w-64 rounded-lg border border-border-subtle bg-surface p-1.5 shadow-lg z-50 animate-in fade-in zoom-in-95 duration-100"
                >
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleExport("current_view")}
                    disabled={isExporting}
                    className="w-full flex flex-col items-start px-3 py-2 text-left rounded-md hover:bg-surface-hover transition-colors group cursor-pointer text-text-primary"
                  >
                    <div className="flex items-center justify-between w-full">
                      <span className="text-xs font-semibold group-hover:text-brand-700">
                        Export Current View
                      </span>
                      <span className="text-[11px] font-medium text-text-muted bg-surface-muted border border-border-subtle rounded px-1.5 py-0.5">
                        {summaryQuery.isLoading ? "–" : (tabCounts[queue] ?? 0)}
                      </span>
                    </div>
                    <span className="text-[11px] text-text-muted mt-0.5">
                      {activeQueueLabel} queue ({summaryQuery.isLoading ? "–" : (tabCounts[queue] ?? 0)} records)
                    </span>
                  </button>

                  <div className="my-1 border-t border-border-subtle" />

                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => handleExport("masterlist")}
                    disabled={isExporting}
                    className="w-full flex flex-col items-start px-3 py-2 text-left rounded-md hover:bg-surface-hover transition-colors group cursor-pointer text-text-primary"
                  >
                    <div className="flex items-center justify-between w-full">
                      <span className="text-xs font-semibold group-hover:text-brand-700">
                        Export Masterlist
                      </span>
                      <span className="text-[11px] font-medium text-text-muted bg-surface-muted border border-border-subtle rounded px-1.5 py-0.5">
                        {summaryQuery.isLoading ? "–" : totalMasterlistCount}
                      </span>
                    </div>
                    <span className="text-[11px] text-text-muted mt-0.5">
                      All queues: Pending to Ready / Transferred
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Compact Enterprise Filter Toolbar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          applySearch();
        }}
        className="flex flex-wrap items-center justify-between gap-2.5 p-3 rounded-lg border border-border-subtle bg-surface"
      >
        <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-0">
          {/* Search Input */}
          <div className="relative flex-1 w-full sm:min-w-[280px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-muted"
              aria-hidden="true"
            />
            <input
              aria-label="Search HR Emploc records"
              className="h-9 w-full rounded-md border border-border-default bg-surface-muted pl-9 pr-8 text-xs text-text-primary outline-none transition-colors focus:border-brand-500 focus:bg-surface-base disabled:cursor-not-allowed disabled:opacity-75"
              disabled={blocked}
              onChange={(e) => setSearchDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  applySearch();
                }
              }}
              placeholder="Search applicant name, Employee ID, VCode, position, store, HRCO..."
              type="text"
              value={searchDraft}
            />
            {searchDraft && (
              <button
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-text-muted hover:text-text-primary transition-colors cursor-pointer"
                disabled={blocked}
                onClick={() => {
                  setSearchDraft("");
                  setSearch("");
                  setPage(1);
                  setSelectedId(null);
                }}
                type="button"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Group Selector */}
          <select
            aria-label="Group filter"
            className="h-9 min-w-[140px] rounded-md border border-border-default bg-surface-base px-2.5 text-xs font-medium text-text-primary outline-none focus:border-brand-500 hover:border-border-strong transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            disabled={blocked}
            onChange={(e) => {
              setGroupId(e.target.value);
              setPage(1);
              setSelectedId(null);
            }}
            value={groupId}
          >
            <option value="">All groups</option>
            {uniqueGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>

          {/* Account Selector */}
          <select
            aria-label="Account filter"
            className="h-9 min-w-[140px] rounded-md border border-border-default bg-surface-base px-2.5 text-xs font-medium text-text-primary outline-none focus:border-brand-500 hover:border-border-strong transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
            disabled={blocked}
            onChange={(e) => {
              setAccountId(e.target.value);
              setPage(1);
              setSelectedId(null);
            }}
            value={accountId}
          >
            <option value="">All accounts</option>
            {(groupId
              ? accounts.filter((a) => a.groupId === groupId)
              : accounts
            ).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>

        {/* Action Endcap */}
        <div className="flex items-center gap-2 shrink-0">
          {queue === "ready" && canBulkDeployAndExport && (
            <button
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-brand-500 px-3 text-xs font-semibold text-white shadow-xs hover:bg-brand-600 transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
              disabled={bulkMoveMutation.isPending || rows.length === 0}
              onClick={handleBulkMove}
              type="button"
            >
              {bulkMoveMutation.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{bulkMoveMutation.isPending ? "Deploying..." : "Bulk Deploy Ready"}</span>
            </button>
          )}

          {isAnyFilterActive && (
            <button
              aria-label="Clear all filters"
              className="inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
              disabled={blocked}
              onClick={clearAllFilters}
              type="button"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clear All</span>
            </button>
          )}

          {queue === "deployed" && (
            <button
              type="button"
              onClick={() => setShowAllDeployed((prev) => !prev)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition-colors cursor-pointer border ${
                showAllDeployed
                  ? "bg-brand-button/10 border-brand-button/30 text-brand-button"
                  : "bg-surface border-border-default text-text-muted hover:text-text-primary"
              }`}
              title={
                showAllDeployed
                  ? "Showing all deployed records. Click to filter to last 30 days."
                  : "Showing records deployed within last 30 days. Click to show all."
              }
            >
              <Clock className="h-3.5 w-3.5" />
              <span>{showAllDeployed ? "All Deployed" : "Last 30 Days"}</span>
            </button>
          )}
        </div>
      </form>

      {/* Roster View: Table or Cards */}
      {viewMode === "card" ? (
        <HrEmplocCardList
          errorKind={listErrorKind}
          isLoading={listQuery.isLoading}
          onPageChange={updatePage}
          onPageSizeChange={(newPageSize) => {
            setPageSize(newPageSize);
            setPage(1);
            setSelectedId(null);
          }}
          onRetry={retryQueryReads}
          onSelect={selectRow}
          onAddEmploc={(row) => setAssignTarget(row)}
          onEditEmploc={(row) => {
            setEditModalInitialTab("edit");
            setEditTarget(row);
          }}
          onForCorrection={(row) => setCorrectionTarget(row)}
          onUploadDocs={(row) => setUploadTarget(row)}
          onApproveReview={(row) => setAssignTarget(row)}
          onRevertReview={(row) => setRevertReviewTarget(row)}
          onRevertToPending={(row) => {
            setEditModalInitialTab("revert");
            setEditTarget(row);
          }}
          onViewDocs={(row) => {
            if (row.attachments && row.attachments.length > 0) {
              setPreviewTarget({ attachments: row.attachments, initialIndex: 0 });
            }
          }}
          page={page}
          pageSize={pageSize}
          rows={rows}
          selectedId={selectedId}
          queue={queue}
          totalCount={totalCount}
        />
      ) : (
        <HrEmplocTable
          errorKind={listErrorKind}
          isLoading={listQuery.isLoading}
          onPageChange={updatePage}
          onPageSizeChange={(newPageSize) => {
            setPageSize(newPageSize);
            setPage(1);
            setSelectedId(null);
          }}
          onRetry={retryQueryReads}
          onSelect={selectRow}
          onAddEmploc={(row) => setAssignTarget(row)}
          onEditEmploc={(row) => {
            setEditModalInitialTab("edit");
            setEditTarget(row);
          }}
          onForCorrection={(row) => setCorrectionTarget(row)}
          onUploadDocs={(row) => setUploadTarget(row)}
          onApproveReview={(row) => setAssignTarget(row)}
          onRevertReview={(row) => setRevertReviewTarget(row)}
          onRevertToPending={(row) => {
            setEditModalInitialTab("revert");
            setEditTarget(row);
          }}
          onViewDocs={(row) => {
            if (row.attachments && row.attachments.length > 0) {
              setPreviewTarget({ attachments: row.attachments, initialIndex: 0 });
            }
          }}
          page={page}
          pageSize={pageSize}
          rows={rows}
          selectedId={selectedId}
          queue={queue}
          queueLabel={activeQueueLabel}
          totalCount={totalCount}
        />
      )}

      {/* Selected Details Aside Inspector */}
      <HrEmplocDetailDrawer
        hrEmplocId={selectedId}
        onClose={() => setSelectedId(null)}
        onUploadDocs={(row) => setUploadTarget(row)}
        onAddEmploc={(row) => setAssignTarget(row)}
      />

      {/* Add Emploc / Placement Onboarding Modal */}
      {assignTarget && (
        <AddEmplocModal
          key={assignTarget.id}
          isOpen={!!assignTarget}
          row={assignTarget}
          onClose={() => setAssignTarget(null)}
          onSuccess={(msg) => {
            setAssignTarget(null);
            setSuccessToast({
              message: msg || `Placement onboarding updated for ${assignTarget.applicantName}.`,
            });
            retryQueryReads();
          }}
        />
      )}

      {/* Edit Emploc Modal (Typo or Revert in Deployed Tab) */}
      {editTarget && (
        <EditEmplocModal
          isOpen={true}
          hrEmplocId={editTarget.id}
          applicantName={editTarget.applicantName}
          vcode={editTarget.vcode}
          accountName={editTarget.accountName}
          storeName={editTarget.storeName}
          currentEmployeeId={editTarget.employeeNo || ""}
          initialTab={editModalInitialTab}
          deployedDate={editTarget.hiredDate}
          onClose={() => setEditTarget(null)}
          onSuccess={(msg) => {
            setEditTarget(null);
            setSuccessToast({ message: msg });
            retryQueryReads();
          }}
        />
      )}

      {/* For Correction Modal (Tag Deficiency) */}
      {correctionTarget && (
        <TagDeficiencyModal
          isOpen={true}
          hrEmplocId={correctionTarget.id}
          applicantName={correctionTarget.applicantName}
          vcode={correctionTarget.vcode}
          onClose={() => setCorrectionTarget(null)}
          onSuccess={() => {
            setCorrectionTarget(null);
            setSuccessToast({
              message: `Record ${correctionTarget.vcode} returned for correction successfully.`,
            });
            retryQueryReads();
          }}
        />
      )}

      {/* Upload Compliance Attachment Modal */}
      {uploadTarget && (
        <UploadDocsModal
          key={uploadTarget.id}
          isOpen={true}
          row={uploadTarget}
          onClose={() => setUploadTarget(null)}
          onSuccess={(msg) => {
            setUploadTarget(null);
            setSuccessToast({
              message: msg || `Compliance attachment updated for ${uploadTarget.applicantName}.`,
            });
            retryQueryReads();
          }}
          onPreviewAttachment={(attachment) => {
            setPreviewTarget({ attachments: [attachment], initialIndex: 0 });
          }}
        />
      )}

      {/* Revert Review Modal (Transition back to Correction) */}
      {revertReviewTarget && (
        <ReviewRevertModal
          isOpen={true}
          row={revertReviewTarget}
          onClose={() => setRevertReviewTarget(null)}
          onSuccess={(msg) => {
            setRevertReviewTarget(null);
            setSuccessToast({
              message: msg || `Review reverted to Correction for ${revertReviewTarget.applicantName}.`,
            });
            retryQueryReads();
          }}
        />
      )}

      {/* Document Preview Modal */}
      {previewTarget && (
        <DocumentPreviewModal
          key={previewTarget.attachments.map((a) => a.id).join("-")}
          isOpen={!!previewTarget}
          attachments={previewTarget.attachments}
          initialIndex={previewTarget.initialIndex ?? 0}
          onClose={() => setPreviewTarget(null)}
        />
      )}

      {/* Saved Views Modal */}
      <HrEmplocSavedViewsModal
        isOpen={isSavedViewsModalOpen}
        onClose={() => setIsSavedViewsModalOpen(false)}
        currentFilters={currentFilters}
        accounts={accounts}
        groups={uniqueGroups}
        savedViews={savedViews}
        onSaveView={handleSaveView}
        onUpdateView={handleUpdateView}
        onDeleteView={handleDeleteView}
        onApplyView={handleApplySavedView}
      />


      {/* Bulk Move Summary Dialog */}
      {bulkResultModal?.isOpen && (
        <Modal
          isOpen={bulkResultModal.isOpen}
          onClose={() => setBulkResultModal(null)}
          title="Bulk Deploy Summary"
          subtitle="Bulk move process completed for ready compliance records"
          icon={CheckCircle2}
          maxWidthClass="max-w-md"
          footer={
            <button
              type="button"
              onClick={() => setBulkResultModal(null)}
              className="rounded-lg bg-brand-500 px-4 py-1.5 text-xs font-semibold text-white hover:bg-brand-600 transition-colors cursor-pointer shadow-2xs"
            >
              Done
            </button>
          }
        >
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="rounded-xl border border-border-default bg-surface-muted p-3 text-center">
                <span className="text-[10px] font-semibold text-text-muted block">Moved</span>
                <span className="text-xl font-bold tabular-nums text-text-primary">{bulkResultModal.moved}</span>
              </div>
              <div className="rounded-xl border border-border-default bg-surface-muted p-3 text-center">
                <span className="text-[10px] font-semibold text-text-muted block">Skipped / Capacity</span>
                <span className="text-xl font-bold tabular-nums text-text-primary">{bulkResultModal.skipped}</span>
              </div>
            </div>
            {bulkResultModal.results.length > 0 && (
              <div className="max-h-40 overflow-y-auto space-y-1 rounded-lg border border-border-subtle p-2 text-xs">
                {bulkResultModal.results.map((r, idx) => (
                  <div
                    key={r.hrEmplocId || `res-${idx}`}
                    className="flex justify-between items-center py-1 border-b border-border-subtle/50 last:border-none"
                  >
                    <span className="text-text-secondary truncate max-w-[200px]">{r.hrEmplocId}</span>
                    <span className="font-semibold capitalize text-text-primary">
                      {r.result} {r.error ? `(${r.error})` : ""}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

export default function HrEmplocPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-screen items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-brand-primary" />
        </div>
      }
    >
      <HrEmplocPageContent />
    </Suspense>
  );
}
