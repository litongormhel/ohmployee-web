"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  CheckSquare,
  Clock,
  FileText,
  Filter,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Users2,
  X,
} from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import {
  getRoleLevel,
  isOwner,
  normalizeRole,
  AppRole,
} from "@/lib/rbac";
import { Modal } from "@/components/shared/Modal";
import { TablePagination } from "@/components/shared/TablePagination";
import {
  bulkSubmitGhostVerificationNote,
  bulkUpdateGhostCaseStatus,
  GhostEmployeeCase,
  revertGhostCaseToOpen,
  submitGhostVerificationNote,
  updateGhostCaseStatus,
  useGhostEmployeesQuery,
} from "@/lib/queries/dataControl";
import { useQueryClient } from "@tanstack/react-query";

export interface GhostDetectionCenterModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  initialAccount?: string | null;
  isPage?: boolean;
}

type TabCategory = "open" | "type_a" | "type_b" | "breached" | "resolved" | "archived";

export function GhostDetectionCenterModal({
  isOpen = false,
  onClose = () => {},
  initialAccount = null,
  isPage = false,
}: GhostDetectionCenterModalProps) {
  const currentUser = useCurrentUser();
  const queryClient = useQueryClient();

  const roleName = currentUser?.roleName ?? currentUser?.roleKey ?? "Viewer";
  const role = normalizeRole(roleName);
  const roleLevel = getRoleLevel(currentUser);
  const isSuperAdmin = roleLevel >= 100 || isOwner(currentUser);
  const isHeadAdmin = roleLevel >= 90;
  const isEncoder = role === AppRole.ENCODER;
  const canMutateStatus = isSuperAdmin || isHeadAdmin || isEncoder;
  const canRevertOrRestore = isSuperAdmin || isHeadAdmin;

  // Filters & Tabs
  const [activeTab, setActiveTab] = useState<TabCategory>("open");
  const [selectedAccount, setSelectedAccount] = useState<string>(initialAccount || "ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [currentPage, setCurrentPage] = useState(1);
  const PAGE_SIZE = 12;

  // Selected Case for Action / Triage
  const [activeCase, setActiveCase] = useState<GhostEmployeeCase | null>(null);
  const [isActionModalOpen, setIsActionModalOpen] = useState(false);
  const [newVerificationNote, setNewVerificationNote] = useState("");
  const [targetStatus, setTargetStatus] = useState<
    "Cleared" | "For Encoding" | "Confirmed Ghost" | "For Termination" | "Under Investigation" | "Archived"
  >("Under Investigation");
  const [actionRemarks, setActionRemarks] = useState("");
  const [assignedEncoderName, setAssignedEncoderName] = useState("");
  const [isSubmittingAction, setIsSubmittingAction] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  // Bulk Verification Note Modal State (Field Ops)
  const [isBulkNoteModalOpen, setIsBulkNoteModalOpen] = useState(false);
  const [bulkNoteText, setBulkNoteText] = useState("");
  const [isSubmittingBulkNote, setIsSubmittingBulkNote] = useState(false);
  const [bulkNoteProgress, setBulkNoteProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkNoteError, setBulkNoteError] = useState<string | null>(null);

  // Revert / Restore Modal State (SA/HA only)
  const [revertTargetCase, setRevertTargetCase] = useState<GhostEmployeeCase | null>(null);
  const [revertReason, setRevertReason] = useState("");
  const [isSubmittingRevert, setIsSubmittingRevert] = useState(false);
  const [revertError, setRevertError] = useState<string | null>(null);

  // Bulk Selection & Bulk Action Modal State
  type BulkTargetStatus = "Cleared" | "For Encoding" | "Confirmed Ghost" | "For Termination" | "Archived";
  const selectionScopeKey = `${activeTab}|${selectedAccount}|${searchQuery}`;
  const [selectionState, setSelectionState] = useState<{
    scopeKey: string;
    ids: Set<string>;
    allFiltered: boolean;
  }>(() => ({ scopeKey: "open|ALL|", ids: new Set(), allFiltered: false }));
  const selectedIds = useMemo(
    () => (selectionState.scopeKey === selectionScopeKey ? selectionState.ids : new Set<string>()),
    [selectionState, selectionScopeKey]
  );
  const isAllFilteredSelected =
    selectionState.scopeKey === selectionScopeKey && selectionState.allFiltered;
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkTargetStatus, setBulkTargetStatus] = useState<BulkTargetStatus>("Cleared");
  const [bulkRemarks, setBulkRemarks] = useState("");
  const [bulkAssignedEncoder, setBulkAssignedEncoder] = useState("");
  const [isSubmittingBulk, setIsSubmittingBulk] = useState(false);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);

  // Query all Ghost cases for the selected account so tab counts stay accurate across tab switches
  const {
    data: allCases = [],
    isLoading,
    refetch,
    isRefetching,
  } = useGhostEmployeesQuery({
    account: selectedAccount !== "ALL" ? selectedAccount : undefined,
    statusCategory: "all",
  });

  // Unique Accounts for Dropdown
  const uniqueAccounts = useMemo(() => {
    const set = new Set<string>();
    allCases.forEach((c) => {
      if (c.account) set.add(c.account);
    });
    return Array.from(set).sort();
  }, [allCases]);

  // SLA Calculation Helpers
  const [currentTimestamp] = useState(() => Date.now());

  const getAgeHours = useCallback(
    (createdAt: string) => {
      const created = new Date(createdAt).getTime();
      return Math.max(0, (currentTimestamp - created) / (1000 * 60 * 60));
    },
    [currentTimestamp]
  );

  const isBreachedSla = useCallback(
    (createdAt: string, status: string) => {
      const isClosed = [
        "Cleared",
        "Resolved",
        "Auto Resolved",
        "Confirmed Ghost",
        "For Termination",
        "Archived",
      ].includes(status);
      if (isClosed) return false;
      return getAgeHours(createdAt) > 7 * 24; // > 7 days (1 week)
    },
    [getAgeHours]
  );

  const isWithin72Hours = useCallback(
    (resolvedAt: string | null) => {
      if (!resolvedAt) return false;
      const resolvedMs = new Date(resolvedAt).getTime();
      if (Number.isNaN(resolvedMs)) return false;
      return (currentTimestamp - resolvedMs) <= 72 * 60 * 60 * 1000;
    },
    [currentTimestamp]
  );

  // KPI Metrics
  const metrics = useMemo(() => {
    let openCount = 0;
    let typeACount = 0;
    let typeBCount = 0;
    let breachedCount = 0;
    let resolvedCount = 0;
    let archivedCount = 0;

    allCases.forEach((c) => {
      if (c.status === "Archived") {
        archivedCount++;
        return;
      }
      const isClosed = ["Cleared", "Resolved", "Auto Resolved", "Confirmed Ghost", "For Termination"].includes(
        c.status
      );
      if (!isClosed) {
        openCount++;
        if (c.ghostType === "Type A") typeACount++;
        if (c.ghostType === "Type B") typeBCount++;
        if (isBreachedSla(c.createdAt, c.status)) breachedCount++;
      } else {
        resolvedCount++;
      }
    });

    return { openCount, typeACount, typeBCount, breachedCount, resolvedCount, archivedCount };
  }, [allCases, isBreachedSla]);

  // Tab Filtering & Search
  const filteredCases = useMemo(() => {
    return allCases.filter((item) => {
      const isArchived = item.status === "Archived";
      const isResolved = ["Cleared", "Resolved", "Auto Resolved", "Confirmed Ghost", "For Termination"].includes(
        item.status
      );
      const isClosed = isResolved || isArchived;

      if (activeTab === "open" && isClosed) return false;
      if (activeTab === "type_a" && (isClosed || item.ghostType !== "Type A")) return false;
      if (activeTab === "type_b" && (isClosed || item.ghostType !== "Type B")) return false;
      if (activeTab === "breached" && !isBreachedSla(item.createdAt, item.status)) return false;
      if (activeTab === "resolved" && !isResolved) return false;
      if (activeTab === "archived" && !isArchived) return false;

      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesNo = item.employeeNo.toLowerCase().includes(q);
        const matchesName = item.fullName.toLowerCase().includes(q);
        const matchesAccount = (item.account || "").toLowerCase().includes(q);
        const matchesStore = (item.storeName || "").toLowerCase().includes(q);
        if (!matchesNo && !matchesName && !matchesAccount && !matchesStore) return false;
      }

      return true;
    });
  }, [allCases, activeTab, isBreachedSla, searchQuery]);

  // Pagination
  const totalPages = Math.max(1, Math.ceil(filteredCases.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedCases = useMemo(() => {
    const startIndex = (safePage - 1) * PAGE_SIZE;
    return filteredCases.slice(startIndex, startIndex + PAGE_SIZE);
  }, [filteredCases, safePage]);

  // Bulk Selection Derived State (Open tabs only — Data Team for status mutations, Field Ops for bulk notes)
  const showBulkControls = activeTab !== "resolved" && activeTab !== "archived";
  const showActionsColumn =
    activeTab !== "resolved" && activeTab !== "archived" ? true : canRevertOrRestore;

  const effectiveSelectedCases = useMemo(() => {
    if (!showBulkControls) return [];
    if (isAllFilteredSelected) return filteredCases;
    return filteredCases.filter((c) => selectedIds.has(c.id));
  }, [showBulkControls, isAllFilteredSelected, filteredCases, selectedIds]);

  const effectiveSelectedCount = effectiveSelectedCases.length;

  const isCurrentPageAllSelected = useMemo(() => {
    if (!showBulkControls || paginatedCases.length === 0) return false;
    if (isAllFilteredSelected) return true;
    return paginatedCases.every((c) => selectedIds.has(c.id));
  }, [showBulkControls, paginatedCases, isAllFilteredSelected, selectedIds]);

  const isCurrentPagePartiallySelected = useMemo(() => {
    if (!showBulkControls || paginatedCases.length === 0 || isCurrentPageAllSelected) return false;
    return paginatedCases.some((c) => selectedIds.has(c.id));
  }, [showBulkControls, paginatedCases, isCurrentPageAllSelected, selectedIds]);

  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = isCurrentPagePartiallySelected;
    }
  }, [isCurrentPagePartiallySelected]);

  const handleTogglePageSelection = () => {
    if (isCurrentPageAllSelected) {
      if (isAllFilteredSelected) {
        setSelectionState({ scopeKey: selectionScopeKey, ids: new Set(), allFiltered: false });
      } else {
        setSelectionState((prev) => {
          const base = prev.scopeKey === selectionScopeKey ? prev.ids : new Set<string>();
          const next = new Set(base);
          paginatedCases.forEach((c) => next.delete(c.id));
          return { scopeKey: selectionScopeKey, ids: next, allFiltered: false };
        });
      }
    } else {
      setSelectionState((prev) => {
        const base = prev.scopeKey === selectionScopeKey ? prev.ids : new Set<string>();
        const next = new Set(base);
        paginatedCases.forEach((c) => next.add(c.id));
        return { scopeKey: selectionScopeKey, ids: next, allFiltered: false };
      });
    }
  };

  const handleToggleRowSelection = (caseId: string) => {
    if (isAllFilteredSelected) {
      const next = new Set(filteredCases.map((c) => c.id));
      next.delete(caseId);
      setSelectionState({ scopeKey: selectionScopeKey, ids: next, allFiltered: false });
      return;
    }
    setSelectionState((prev) => {
      const base = prev.scopeKey === selectionScopeKey ? prev.ids : new Set<string>();
      const next = new Set(base);
      if (next.has(caseId)) {
        next.delete(caseId);
      } else {
        next.add(caseId);
      }
      return { scopeKey: selectionScopeKey, ids: next, allFiltered: false };
    });
  };

  const handleClearSelection = () => {
    setSelectionState({ scopeKey: selectionScopeKey, ids: new Set(), allFiltered: false });
  };

  const handleOpenBulkModal = (presetStatus: BulkTargetStatus) => {
    setBulkTargetStatus(presetStatus);
    setBulkRemarks("");
    setBulkAssignedEncoder("");
    setBulkError(null);
    setBulkProgress(null);
    setIsBulkModalOpen(true);
  };

  const bulkBreakdown = useMemo(() => {
    let typeA = 0;
    let typeB = 0;
    effectiveSelectedCases.forEach((c) => {
      if (c.ghostType === "Type B") typeB++;
      else typeA++;
    });
    return { typeA, typeB };
  }, [effectiveSelectedCases]);

  const handleExecuteBulkAction = async () => {
    if (effectiveSelectedCount === 0) return;
    if (!bulkRemarks.trim()) {
      setBulkError("Shared operational remarks are required for bulk status updates.");
      return;
    }

    setIsSubmittingBulk(true);
    setBulkError(null);
    setBulkProgress({ done: 0, total: effectiveSelectedCount });

    try {
      const actorName = currentUser?.displayName || currentUser?.email || "Operations Actor";
      const actorRole = roleName;

      await bulkUpdateGhostCaseStatus({
        caseIds: effectiveSelectedCases.map((c) => c.id),
        status: bulkTargetStatus,
        actorName,
        actorRole,
        remarks: bulkRemarks.trim(),
        assignedEncoder: bulkTargetStatus === "For Encoding" ? bulkAssignedEncoder.trim() || undefined : undefined,
        onProgress: (done, total) => setBulkProgress({ done, total }),
      });

      await queryClient.invalidateQueries({ queryKey: ["ghost-employees"] });
      handleClearSelection();
      setIsBulkModalOpen(false);
    } catch (err) {
      setBulkError(err instanceof Error ? err.message : "Failed to execute bulk triage action.");
    } finally {
      setIsSubmittingBulk(false);
      setBulkProgress(null);
    }
  };

  const handleExecuteBulkNote = async () => {
    if (effectiveSelectedCount === 0) return;
    if (!bulkNoteText.trim()) {
      setBulkNoteError("Operational verification note is required.");
      return;
    }

    setIsSubmittingBulkNote(true);
    setBulkNoteError(null);
    setBulkNoteProgress({ done: 0, total: effectiveSelectedCount });

    try {
      const authorName = currentUser?.displayName || currentUser?.email || "Operations Actor";
      await bulkSubmitGhostVerificationNote({
        caseIds: effectiveSelectedCases.map((c) => c.id),
        note: bulkNoteText.trim(),
        authorName,
        authorRole: roleName,
        onProgress: (done, total) => setBulkNoteProgress({ done, total }),
      });

      await queryClient.invalidateQueries({ queryKey: ["ghost-employees"] });
      handleClearSelection();
      setIsBulkNoteModalOpen(false);
      setBulkNoteText("");
    } catch (err) {
      setBulkNoteError(err instanceof Error ? err.message : "Failed to submit bulk verification note.");
    } finally {
      setIsSubmittingBulkNote(false);
      setBulkNoteProgress(null);
    }
  };

  const handleOpenRevertModal = (c: GhostEmployeeCase) => {
    setRevertTargetCase(c);
    setRevertReason("");
    setRevertError(null);
  };

  const handleExecuteRevert = async () => {
    if (!revertTargetCase) return;
    if (!revertReason.trim()) {
      setRevertError("Reason is required to revert or restore a ghost case.");
      return;
    }

    setIsSubmittingRevert(true);
    setRevertError(null);
    try {
      const actorName = currentUser?.displayName || currentUser?.email || "Operations Actor";
      await revertGhostCaseToOpen({
        caseId: revertTargetCase.id,
        previousStatus: revertTargetCase.status,
        actorName,
        actorRole: roleName,
        reason: revertReason.trim(),
      });
      await queryClient.invalidateQueries({ queryKey: ["ghost-employees"] });
      setRevertTargetCase(null);
      setRevertReason("");
    } catch (err) {
      setRevertError(err instanceof Error ? err.message : "Failed to revert case.");
    } finally {
      setIsSubmittingRevert(false);
    }
  };

  // Handle Action Trigger
  const handleOpenActionModal = (c: GhostEmployeeCase) => {
    setActiveCase(c);
    setNewVerificationNote("");
    setTargetStatus(
      c.status === "Under Investigation" || c.status === "For Encoding" ? c.status : "Under Investigation"
    );
    setActionRemarks(c.resolutionRemarks || "");
    setAssignedEncoderName(c.assignedEncoder || "");
    setActionError(null);
    setIsActionModalOpen(true);
  };

  const handleExecuteAction = async () => {
    if (!activeCase) return;
    setIsSubmittingAction(true);
    setActionError(null);

    try {
      const authorName = currentUser?.displayName || currentUser?.email || "Operations Actor";
      const authorRole = roleName;

      // 1. If verification note provided, submit it
      if (newVerificationNote.trim()) {
        await submitGhostVerificationNote({
          caseId: activeCase.id,
          note: newVerificationNote.trim(),
          authorName,
          authorRole,
        });
      }

      // 2. If user has mutation rights and changed status / remarks
      if (canMutateStatus && targetStatus !== activeCase.status) {
        if (!actionRemarks.trim()) {
          throw new Error("Remarks / operational explanation is required when changing status.");
        }
        await updateGhostCaseStatus({
          caseId: activeCase.id,
          status: targetStatus,
          actorName: authorName,
          actorRole: authorRole,
          remarks: actionRemarks.trim(),
          assignedEncoder: targetStatus === "For Encoding" ? assignedEncoderName.trim() : undefined,
        });
      }

      await queryClient.invalidateQueries({ queryKey: ["ghost-employees"] });
      setIsActionModalOpen(false);
      setActiveCase(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to execute triage action.");
    } finally {
      setIsSubmittingAction(false);
    }
  };

  const content = (
    <>
    <div className="space-y-5">
        {/* Filter Strip */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          {/* Tabs */}
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-border-subtle pb-1">
            <button
              type="button"
              onClick={() => {
                setActiveTab("open");
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === "open"
                  ? "bg-brand-primary text-brand-button-text shadow-2xs"
                  : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
              }`}
            >
              All Open ({metrics.openCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("type_a");
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === "type_a"
                  ? "bg-amber-600 text-white shadow-2xs"
                  : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
              }`}
            >
              Type A ({metrics.typeACount})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("type_b");
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === "type_b"
                  ? "bg-rose-600 text-white shadow-2xs"
                  : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
              }`}
            >
              Type B Inactive ({metrics.typeBCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("breached");
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === "breached"
                  ? "bg-red-600 text-white shadow-2xs"
                  : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
              }`}
            >
              Breached SLA ({metrics.breachedCount})
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("resolved");
                setCurrentPage(1);
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                activeTab === "resolved"
                  ? "bg-emerald-600 text-white shadow-2xs"
                  : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
              }`}
            >
              Resolved ({metrics.resolvedCount})
            </button>
            {canMutateStatus && (
              <button
                type="button"
                onClick={() => {
                  setActiveTab("archived");
                  setCurrentPage(1);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                  activeTab === "archived"
                    ? "bg-slate-600 text-white shadow-2xs"
                    : "text-text-secondary hover:text-text-primary hover:bg-surface-hover"
                }`}
              >
                Archived ({metrics.archivedCount})
              </button>
            )}
          </div>

          {/* Account Selector & Search */}
          <div className="flex items-center gap-2">
            <div className="relative min-w-[160px]">
              <select
                aria-label="Filter ghost employees by account"
                value={selectedAccount}
                onChange={(e) => {
                  setSelectedAccount(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full rounded-xl border border-border-default bg-surface-primary py-1.5 pl-3 pr-8 text-xs font-medium text-text-primary hover:border-border-strong focus:outline-none focus:ring-1 focus:ring-brand-primary cursor-pointer appearance-none"
              >
                <option value="ALL">All Accounts</option>
                {uniqueAccounts.map((acct) => (
                  <option key={acct} value={acct}>
                    {acct}
                  </option>
                ))}
              </select>
              <Filter className="absolute right-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-muted pointer-events-none" />
            </div>

            <div className="relative w-48 sm:w-56">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-text-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search employee # or name..."
                className="w-full rounded-xl border border-border-default bg-surface-primary py-1.5 pl-8 pr-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
              />
            </div>

            <button
              type="button"
              onClick={() => refetch()}
              disabled={isRefetching}
              title="Refresh ghost records"
              className="p-1.5 rounded-xl border border-border-default bg-surface-primary text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${isRefetching ? "animate-spin" : ""}`} />
            </button>
          </div>
        </div>

        {/* Bulk Selection & Action Bar (Hybrid Gmail-style, Open Tabs & Data Team only) */}
        {showBulkControls && effectiveSelectedCount > 0 && (
          <div className="rounded-2xl border border-brand-primary/30 bg-brand-primary/5 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <CheckSquare className="h-4 w-4 text-brand-primary shrink-0" />
              <span className="font-semibold text-text-primary">
                {isAllFilteredSelected
                  ? `All ${effectiveSelectedCount} matching records selected`
                  : `${effectiveSelectedCount} selected`}
              </span>
              {!isAllFilteredSelected &&
                isCurrentPageAllSelected &&
                filteredCases.length > paginatedCases.length && (
                  <button
                    type="button"
                    onClick={() =>
                      setSelectionState({
                        scopeKey: selectionScopeKey,
                        ids: new Set(),
                        allFiltered: true,
                      })
                    }
                    className="font-semibold text-brand-primary hover:underline cursor-pointer"
                  >
                    Select all {filteredCases.length} matching records
                  </button>
                )}
              <button
                type="button"
                onClick={handleClearSelection}
                className="inline-flex items-center gap-1 text-text-muted hover:text-text-primary transition cursor-pointer ml-1"
              >
                <X className="h-3.5 w-3.5" /> Clear
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canMutateStatus ? (
                <>
                  <button
                    type="button"
                    onClick={() => handleOpenBulkModal("Cleared")}
                    className="rounded-xl bg-emerald-600 text-white px-3 py-1.5 text-xs font-semibold hover:bg-emerald-700 transition cursor-pointer shadow-2xs"
                  >
                    Mark Cleared
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenBulkModal("Confirmed Ghost")}
                    className="rounded-xl bg-rose-600 text-white px-3 py-1.5 text-xs font-semibold hover:bg-rose-700 transition cursor-pointer shadow-2xs"
                  >
                    Confirm Ghost
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenBulkModal("For Termination")}
                    className="rounded-xl border border-rose-500/40 bg-rose-500/10 text-rose-500 px-3 py-1.5 text-xs font-semibold hover:bg-rose-500/20 transition cursor-pointer"
                  >
                    For Termination
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenBulkModal("For Encoding")}
                    className="rounded-xl border border-blue-500/40 bg-blue-500/10 text-blue-500 px-3 py-1.5 text-xs font-semibold hover:bg-blue-500/20 transition cursor-pointer"
                  >
                    For Encoding
                  </button>
                  <button
                    type="button"
                    onClick={() => handleOpenBulkModal("Archived")}
                    className="rounded-xl border border-border-default bg-surface-primary text-text-secondary px-3 py-1.5 text-xs font-semibold hover:text-text-primary hover:bg-surface-hover transition cursor-pointer inline-flex items-center gap-1"
                  >
                    <Archive className="h-3.5 w-3.5" /> Archive
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setBulkNoteText("");
                    setBulkNoteError(null);
                    setBulkNoteProgress(null);
                    setIsBulkNoteModalOpen(true);
                  }}
                  className="rounded-xl bg-brand-primary text-brand-button-text px-3.5 py-1.5 text-xs font-semibold hover:bg-brand-primary/90 transition cursor-pointer shadow-2xs inline-flex items-center gap-1.5"
                >
                  <FileText className="h-3.5 w-3.5" /> Add Verification Note
                </button>
              )}
            </div>
          </div>
        )}

        {/* Cases Table */}
        {isLoading ? (
          <div className="flex justify-center items-center py-20 text-xs text-text-muted">
            <Loader2 className="h-6 w-6 animate-spin mr-2.5 text-brand-primary" />
            Loading ghost employee cases...
          </div>
        ) : filteredCases.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border-default p-12 text-center text-xs text-text-muted bg-surface-muted/20">
            <CheckCircle2 className="h-8 w-8 text-emerald-500/70 mx-auto mb-2" />
            <p className="font-semibold text-text-primary text-sm">No Ghost Cases Found</p>
            <p className="mt-1 text-text-muted max-w-sm mx-auto">
              All active biometric records in this account match active Plantilla entries, or cases have been resolved.
            </p>
          </div>
        ) : (
          <div className="rounded-2xl border border-border-default bg-surface-primary overflow-hidden shadow-2xs">
            <div className="overflow-x-auto max-h-[460px] overflow-y-auto">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-subtle border-b border-border-default sticky top-0 text-xs text-text-muted font-bold z-10">
                  <tr>
                    {showBulkControls && (
                      <th className="py-2.5 pl-4 pr-2 w-10">
                        <input
                          ref={headerCheckboxRef}
                          type="checkbox"
                          aria-label="Select all records on this page"
                          checked={isCurrentPageAllSelected}
                          onChange={handleTogglePageSelection}
                          className="h-4 w-4 rounded border-border-default text-brand-primary focus:ring-brand-primary cursor-pointer align-middle"
                        />
                      </th>
                    )}
                    <th className="py-2.5 px-4">Account & Store</th>
                    <th className="py-2.5 px-4">Employee</th>
                    <th className="py-2.5 px-4">Anomaly Type</th>
                    <th className="py-2.5 px-4">
                      {activeTab === "archived" ? "Remarks" : "Status"}
                    </th>
                    <th className="py-2.5 px-4">SLA / Age</th>
                    {showActionsColumn && <th className="py-2.5 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle bg-surface-primary text-xs">
                  {paginatedCases.map((c) => {
                    const breached = isBreachedSla(c.createdAt, c.status);
                    const ageHours = Math.round(getAgeHours(c.createdAt));
                    const ageDays = Math.floor(ageHours / 24);

                    const isRowSelected = isAllFilteredSelected || selectedIds.has(c.id);

                    return (
                      <tr
                        key={c.id}
                        className={`hover:bg-surface-hover/60 transition-colors ${
                          showBulkControls && isRowSelected ? "bg-brand-primary/5" : ""
                        }`}
                      >
                        {showBulkControls && (
                          <td className="py-3 pl-4 pr-2 w-10">
                            <input
                              type="checkbox"
                              aria-label={`Select ${c.employeeNo} ${c.fullName}`}
                              checked={isRowSelected}
                              onChange={() => handleToggleRowSelection(c.id)}
                              className="h-4 w-4 rounded border-border-default text-brand-primary focus:ring-brand-primary cursor-pointer align-middle"
                            />
                          </td>
                        )}
                        <td className="py-3 px-4">
                          <span className="font-semibold text-text-primary block">
                            {c.account || "—"}
                          </span>
                          <span className="text-text-secondary text-[11px] block mt-0.5">
                            {c.storeName || "Unassigned Store"}
                          </span>
                        </td>

                        <td className="py-3 px-4">
                          <span className="font-bold text-text-primary block text-xs">
                            {c.employeeNo}
                          </span>
                          <span className="font-medium text-text-primary block mt-0.5">
                            {c.fullName}
                          </span>
                          {c.position && (
                            <span className="text-[11px] text-text-muted block">{c.position}</span>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          {c.ghostType === "Type B" ? (
                            <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold bg-rose-500/15 text-rose-400 border border-rose-500/30">
                              <AlertTriangle className="h-3 w-3" /> Type B (Inactive)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold bg-amber-500/15 text-amber-500 border border-amber-500/30">
                              <Users2 className="h-3 w-3" /> Type A (Unregistered)
                            </span>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          {activeTab === "archived" ? (
                            <div className="space-y-0.5 max-w-xs">
                              <span className="text-xs text-text-primary block line-clamp-2">
                                {c.resolutionRemarks || "No remarks provided"}
                              </span>
                              <span className="text-[11px] text-text-muted block">
                                Archived by {c.resolvedBy || "Data Team"}
                                {c.resolvedByRole ? ` (${c.resolvedByRole})` : ""}
                                {c.resolvedAt ? ` • ${new Date(c.resolvedAt).toLocaleDateString()}` : ""}
                              </span>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <span
                                className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                  c.status === "Cleared" || c.status === "Resolved" || c.autoResolved
                                    ? "bg-emerald-500/15 text-emerald-400 border border-emerald-500/30"
                                    : c.status === "For Encoding"
                                    ? "bg-blue-500/15 text-blue-400 border border-blue-500/30"
                                    : c.status === "Confirmed Ghost" || c.status === "For Termination"
                                    ? "bg-red-500/20 text-red-400 border border-red-500/40"
                                    : "bg-surface-subtle text-text-secondary border border-border-default"
                                }`}
                              >
                                {c.status}
                              </span>
                              {c.assignedEncoder && (
                                <span className="text-[10px] text-text-muted block">
                                  Encoder: {c.assignedEncoder}
                                </span>
                              )}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-4">
                          <div className="space-y-0.5">
                            {breached ? (
                              <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold bg-red-500/20 text-red-400 border border-red-500/40 animate-pulse">
                                <Clock className="h-2.5 w-2.5" /> &gt;7d Breached
                              </span>
                            ) : ageHours > 48 ? (
                              <span className="inline-flex items-center gap-1 text-[11px] text-amber-500 font-medium">
                                <Clock className="h-3 w-3" /> {ageDays}d {ageHours % 24}h old
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 text-[11px] text-text-muted">
                                <Clock className="h-3 w-3" /> {ageHours}h old
                              </span>
                            )}
                            <span className="text-[10px] text-text-muted block">
                              Detected: {new Date(c.createdAt).toLocaleDateString()}
                            </span>
                          </div>
                        </td>

                        {showActionsColumn && (
                          <td className="py-3 px-4 text-right">
                            {activeTab === "resolved" ? (
                              isWithin72Hours(c.resolvedAt) ? (
                                <button
                                  type="button"
                                  onClick={() => handleOpenRevertModal(c)}
                                  className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1 text-xs font-semibold text-amber-600 hover:bg-amber-500/20 transition cursor-pointer inline-flex items-center gap-1.5"
                                >
                                  <RotateCcw className="h-3 w-3" /> Revert (72h)
                                </button>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-text-muted">
                                  <Lock className="h-3 w-3" /> Locked (&gt;72h)
                                </span>
                              )
                            ) : activeTab === "archived" ? (
                              <button
                                type="button"
                                onClick={() => handleOpenRevertModal(c)}
                                className="rounded-xl border border-border-default bg-surface-primary px-3 py-1 text-xs font-semibold text-text-primary hover:border-brand-primary hover:text-brand-primary transition cursor-pointer inline-flex items-center gap-1.5"
                              >
                                <RotateCcw className="h-3 w-3" /> Restore
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => handleOpenActionModal(c)}
                                className="rounded-xl border border-border-default bg-surface-primary px-3 py-1 text-xs font-semibold text-text-primary hover:border-brand-primary hover:text-brand-primary transition cursor-pointer shadow-2xs"
                              >
                                {canMutateStatus ? "Triage / Resolve" : "Verify / Note"}
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="p-3 border-t border-border-default">
              <TablePagination
                page={safePage}
                pageSize={PAGE_SIZE}
                totalCount={filteredCases.length}
                onPageChange={setCurrentPage}
              />
            </div>
          </div>
        )}
      </div>

      {/* Case Action / Ground Verification Modal */}
      {isActionModalOpen && activeCase && (
        <Modal
          isOpen={isActionModalOpen}
          onClose={() => setIsActionModalOpen(false)}
          title={
            <div className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-brand-primary" />
              <span>Ghost Case Triage: {activeCase.employeeNo}</span>
            </div>
          }
          subtitle={`${activeCase.fullName} • ${activeCase.account || "No Account"} • ${activeCase.storeName || "No Store"}`}
          maxWidthClass="max-w-2xl"
          footer={
            <div className="flex items-center justify-between w-full">
              <button
                type="button"
                onClick={() => setIsActionModalOpen(false)}
                disabled={isSubmittingAction}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteAction}
                disabled={isSubmittingAction}
                className="rounded-xl bg-brand-primary text-brand-button-text px-5 py-2 text-xs font-semibold shadow-xs hover:bg-brand-primary/90 transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSubmittingAction && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {canMutateStatus ? "Save Triage Action" : "Submit Verification Note"}
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            {/* Meta Alert */}
            <div className="p-3.5 rounded-xl border border-border-subtle bg-surface-muted/40 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-text-primary">Anomaly Classification</span>
                <span
                  className={`rounded-full px-2 py-0.5 font-bold text-[10px] ${
                    activeCase.ghostType === "Type B"
                      ? "bg-rose-500/20 text-rose-400 border border-rose-500/30"
                      : "bg-amber-500/20 text-amber-500 border border-amber-500/30"
                  }`}
                >
                  {activeCase.ghostType === "Type B" ? "Type B: Inactive / Separated" : "Type A: Unregistered"}
                </span>
              </div>
              <p className="text-text-muted">
                {activeCase.ghostType === "Type B"
                  ? "High Severity: This employee is marked Inactive/Separated in Plantilla masterfile but their biometric record still clocked attendance."
                  : "Needs Verification: This employee number does not physically exist in active Plantilla. Please confirm if they are on duty or pending encoding."}
              </p>
            </div>

            {/* Existing Ground Notes History */}
            {activeCase.resolutionNotes && (
              <div className="space-y-1.5">
                <span className="text-xs font-semibold text-text-primary block">
                  Ground Verification & Ops Notes Trail
                </span>
                <div className="rounded-xl border border-border-default bg-surface-muted/30 p-3 text-xs text-text-secondary whitespace-pre-wrap max-h-36 overflow-y-auto">
                  {activeCase.resolutionNotes}
                </div>
              </div>
            )}

            {/* Field Ops Input: Ground Verification Note */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-text-primary block">
                {canMutateStatus ? "Append Operational Note (Optional)" : "Add Operational Verification Note (Required for Field Ops)"}
              </label>
              <textarea
                rows={3}
                value={newVerificationNote}
                onChange={(e) => setNewVerificationNote(e.target.value)}
                placeholder="e.g. Confirmed active at branch, deployed last Monday, awaiting employee number from HR..."
                className="w-full rounded-xl border border-border-default bg-surface-primary p-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
              />
              <span className="text-[11px] text-text-muted block">
                Your note will be timestamped and permanently attributed to your name and role.
              </span>
            </div>

            {/* Admin & Encoder Action Panel */}
            {canMutateStatus ? (
              <div className="border-t border-border-subtle pt-4 space-y-3">
                <span className="text-xs font-bold text-text-primary block">
                  Administrative Status Mutation
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-xs font-medium text-text-secondary block">
                      Change Case Status
                    </label>
                    <select
                      aria-label="Change ghost case status"
                      value={targetStatus}
                      onChange={(e) =>
                        setTargetStatus(
                          e.target.value as
                            | "Cleared"
                            | "For Encoding"
                            | "Confirmed Ghost"
                            | "For Termination"
                            | "Under Investigation"
                            | "Archived"
                        )
                      }
                      className="w-full rounded-xl border border-border-default bg-surface-primary py-2 px-3 text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand-primary"
                    >
                      <option value="Under Investigation">Under Investigation</option>
                      <option value="For Encoding">For Encoding (Assigns 72h Deadline)</option>
                      <option value="Cleared">Cleared (False Positive / Resolved)</option>
                      <option value="Confirmed Ghost">Confirmed Ghost (Fraud / Block Payroll)</option>
                      <option value="For Termination">For Termination</option>
                      <option value="Archived">Archived (Move out of Active Queue)</option>
                    </select>
                  </div>

                  {targetStatus === "For Encoding" && (
                    <div className="space-y-1">
                      <label className="text-xs font-medium text-text-secondary block">
                        Assigned Encoder
                      </label>
                      <input
                        type="text"
                        value={assignedEncoderName}
                        onChange={(e) => setAssignedEncoderName(e.target.value)}
                        placeholder="Enter Encoder username or name..."
                        className="w-full rounded-xl border border-border-default bg-surface-primary py-2 px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
                      />
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-secondary block">
                    Action Remarks / Audit Explanation (Mandatory for status change)
                  </label>
                  <input
                    type="text"
                    value={actionRemarks}
                    onChange={(e) => setActionRemarks(e.target.value)}
                    placeholder="Provide operational reason for this status change..."
                    className="w-full rounded-xl border border-border-default bg-surface-primary py-2 px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
                  />
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-surface-muted/40 p-3 border border-border-subtle text-xs text-text-muted">
                ℹ️ As Field Operations (HRCO/TL/ATL), you can inspect this case and append verified ground notes. The final status resolution will be executed by the Data Team / Head Admin.
              </div>
            )}

            {actionError && (
              <div className="rounded-xl bg-danger-surface p-3 text-xs text-danger-text border border-danger-border flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{actionError}</span>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Bulk Triage / Resolve Confirmation Modal */}
      {isBulkModalOpen && showBulkControls && (
        <Modal
          isOpen={isBulkModalOpen}
          onClose={() => {
            if (!isSubmittingBulk) setIsBulkModalOpen(false);
          }}
          title={
            <div className="flex items-center gap-2">
              <CheckSquare className="h-5 w-5 text-brand-primary" />
              <span>Bulk Triage / Resolve ({effectiveSelectedCount} Cases)</span>
            </div>
          }
          subtitle={`${bulkBreakdown.typeA} Type A (Unregistered) • ${bulkBreakdown.typeB} Type B (Inactive)${
            selectedAccount !== "ALL" ? ` • Account: ${selectedAccount}` : ""
          }`}
          maxWidthClass="max-w-xl"
          footer={
            <div className="flex items-center justify-between w-full">
              <button
                type="button"
                onClick={() => setIsBulkModalOpen(false)}
                disabled={isSubmittingBulk}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteBulkAction}
                disabled={isSubmittingBulk || effectiveSelectedCount === 0}
                className="rounded-xl bg-brand-primary text-brand-button-text px-5 py-2 text-xs font-semibold shadow-xs hover:bg-brand-primary/90 transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSubmittingBulk && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {isSubmittingBulk && bulkProgress
                  ? `Updating ${bulkProgress.done} / ${bulkProgress.total}...`
                  : `Apply to ${effectiveSelectedCount} Cases`}
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-text-primary space-y-1">
              <p className="font-semibold">
                You are about to update {effectiveSelectedCount} ghost anomaly case
                {effectiveSelectedCount === 1 ? "" : "s"} in bulk.
              </p>
              <p className="text-text-secondary">
                All selected records will be attributed to your actor profile and stamped with the shared operational remarks below.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium text-text-secondary block">
                  Target Status
                </label>
                <select
                  aria-label="Bulk target ghost case status"
                  value={bulkTargetStatus}
                  onChange={(e) => setBulkTargetStatus(e.target.value as BulkTargetStatus)}
                  disabled={isSubmittingBulk}
                  className="w-full rounded-xl border border-border-default bg-surface-primary py-2 px-3 text-xs text-text-primary focus:outline-none focus:ring-1 focus:ring-brand-primary"
                >
                  <option value="Cleared">Cleared (False Positive / Resolved)</option>
                  <option value="Confirmed Ghost">Confirmed Ghost (Fraud / Block Payroll)</option>
                  <option value="For Termination">For Termination</option>
                  <option value="For Encoding">For Encoding (Assigns 72h Deadline)</option>
                  <option value="Archived">Archived (Move out of Active Queue)</option>
                </select>
              </div>

              {bulkTargetStatus === "For Encoding" && (
                <div className="space-y-1">
                  <label className="text-xs font-medium text-text-secondary block">
                    Assigned Encoder (Optional)
                  </label>
                  <input
                    type="text"
                    value={bulkAssignedEncoder}
                    onChange={(e) => setBulkAssignedEncoder(e.target.value)}
                    disabled={isSubmittingBulk}
                    placeholder="Enter Encoder username or name..."
                    className="w-full rounded-xl border border-border-default bg-surface-primary py-2 px-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
                  />
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-text-secondary block">
                Shared Operational Remarks / Audit Explanation (Required)
              </label>
              <textarea
                rows={3}
                value={bulkRemarks}
                onChange={(e) => setBulkRemarks(e.target.value)}
                disabled={isSubmittingBulk}
                placeholder="e.g. Verified separated personnel in ZEBRA account — biometric revocation requested in batch."
                className="w-full rounded-xl border border-border-default bg-surface-primary p-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
              />
            </div>

            {bulkError && (
              <div className="rounded-xl bg-danger-surface p-3 text-xs text-danger-text border border-danger-border flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{bulkError}</span>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Revert (72h) / Restore Archived Confirmation Modal (SA/HA only) */}
      {revertTargetCase && canRevertOrRestore && (
        <Modal
          isOpen={Boolean(revertTargetCase)}
          onClose={() => {
            if (!isSubmittingRevert) setRevertTargetCase(null);
          }}
          title={
            <div className="flex items-center gap-2">
              <RotateCcw className="h-5 w-5 text-amber-500" />
              <span>
                {revertTargetCase.status === "Archived"
                  ? `Restore Archived Case: ${revertTargetCase.employeeNo}`
                  : `Revert Resolved Case: ${revertTargetCase.employeeNo}`}
              </span>
            </div>
          }
          subtitle={`${revertTargetCase.fullName} • Previous Status: ${revertTargetCase.status}`}
          maxWidthClass="max-w-lg"
          footer={
            <div className="flex items-center justify-between w-full">
              <button
                type="button"
                onClick={() => setRevertTargetCase(null)}
                disabled={isSubmittingRevert}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteRevert}
                disabled={isSubmittingRevert}
                className="rounded-xl bg-amber-600 text-white px-5 py-2 text-xs font-semibold shadow-xs hover:bg-amber-700 transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSubmittingRevert && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {revertTargetCase.status === "Archived" ? "Restore to Open" : "Revert to Open"}
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="p-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-xs text-text-primary">
              This will move the case back to <strong>Under Investigation</strong> and log your reason in the case audit trail.
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-text-secondary block">
                Audit Reason (Required)
              </label>
              <textarea
                rows={3}
                value={revertReason}
                onChange={(e) => setRevertReason(e.target.value)}
                disabled={isSubmittingRevert}
                placeholder="e.g. Resolved in error during batch cleanup — needs further HR verification."
                className="w-full rounded-xl border border-border-default bg-surface-primary p-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
              />
            </div>
            {revertError && (
              <div className="rounded-xl bg-danger-surface p-3 text-xs text-danger-text border border-danger-border flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{revertError}</span>
              </div>
            )}
          </div>
        </Modal>
      )}

      {/* Bulk Field Ops Verification Note Modal */}
      {isBulkNoteModalOpen && !canMutateStatus && (
        <Modal
          isOpen={isBulkNoteModalOpen}
          onClose={() => {
            if (!isSubmittingBulkNote) setIsBulkNoteModalOpen(false);
          }}
          title={
            <div className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-brand-primary" />
              <span>Add Bulk Verification Note ({effectiveSelectedCount} Cases)</span>
            </div>
          }
          subtitle="Appends a timestamped operational verification note to all selected cases."
          maxWidthClass="max-w-lg"
          footer={
            <div className="flex items-center justify-between w-full">
              <button
                type="button"
                onClick={() => setIsBulkNoteModalOpen(false)}
                disabled={isSubmittingBulkNote}
                className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-secondary hover:text-text-primary hover:bg-surface-hover transition cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleExecuteBulkNote}
                disabled={isSubmittingBulkNote || effectiveSelectedCount === 0}
                className="rounded-xl bg-brand-primary text-brand-button-text px-5 py-2 text-xs font-semibold shadow-xs hover:bg-brand-primary/90 transition cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
              >
                {isSubmittingBulkNote && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {isSubmittingBulkNote && bulkNoteProgress
                  ? `Saving ${bulkNoteProgress.done} / ${bulkNoteProgress.total}...`
                  : `Submit Note to ${effectiveSelectedCount} Cases`}
              </button>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="space-y-1">
              <label className="text-xs font-medium text-text-secondary block">
                Operational Verification Note (Required)
              </label>
              <textarea
                rows={4}
                value={bulkNoteText}
                onChange={(e) => setBulkNoteText(e.target.value)}
                disabled={isSubmittingBulkNote}
                placeholder="e.g. Confirmed all selected personnel are resigned/separated at branch; biometric revocation needed."
                className="w-full rounded-xl border border-border-default bg-surface-primary p-3 text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-brand-primary"
              />
            </div>
            {bulkNoteError && (
              <div className="rounded-xl bg-danger-surface p-3 text-xs text-danger-text border border-danger-border flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{bulkNoteError}</span>
              </div>
            )}
          </div>
        </Modal>
      )}
    </>
  );

  if (isPage) {
    return content;
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={
        <div className="flex items-center gap-2.5">
          <ShieldAlert className="h-5 w-5 text-brand-primary" />
          <span>Ghost Employees Detection Center</span>
        </div>
      }
      subtitle="Weekly MIKA biometric discrepancy monitoring, Type A/B anomaly classification, and 1-week resolution SLA"
      maxWidthClass="max-w-6xl"
      footer={
        <div className="flex items-center justify-between w-full">
          <div className="flex items-center gap-2 text-xs text-text-muted">
            <span>SLA Target: 1 Week (7 Days)</span>
            <span>•</span>
            <span>Trigger: MIKA Approved Ingestion</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl border border-border-default bg-surface-primary px-4 py-2 text-xs font-semibold text-text-primary hover:bg-surface-hover transition cursor-pointer"
          >
            Close
          </button>
        </div>
      }
    >
      {content}
    </Modal>
  );
}
