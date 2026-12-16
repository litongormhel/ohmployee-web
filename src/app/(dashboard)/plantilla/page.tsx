"use client";

import { useState, useEffect, useMemo, useCallback, useRef, Suspense } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Users,
  ArrowLeft,
  ArrowRightLeft,
  Building2,
  Plus,
  Store,
  Users2,
  BarChart3,
  Briefcase,
  ChevronDown,
  Download,
  Loader2,
} from "lucide-react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useCurrentUser, isOpsAmendmentRole, isHeadOrSuperAdmin } from "@/lib/auth";
import { isDataTeam, canSubmitNewStoreRequest, canSubmitStoreReactivationRequest } from "@/lib/rbac";
import { usePendingStoreReactivations } from "@/lib/queries/requests";
import { computeAnchorHcShare } from "@/lib/utils/headcountFormatting";
import { createClient } from "@/lib/supabase/client";
import { AdminPageHeader } from "@/components/shared/AdminPageHeader";
import { DataState } from "@/components/shared/DataState";
import { TablePageSkeleton } from "@/components/shared/PageSkeleton";
import { TablePagination } from "@/components/shared/TablePagination";
import type { ToastVariant } from "@/components/shared/Toast";
import {
  getPlantillaSummary,
  listWebPlantillaEmployees,
  listWebPlantillaStoreStaffing,
  fetchAccountStoreAllocations,
  fetchAccountCoverageGroupStoreIds,
  fetchActiveCoverageForAccount,
  fetchPlantillaScopedAccounts,
  usePlantillaInactiveRemarks,
  type PlantillaEmployeeListItem,
  type ActiveCoverageItem,
  type PlantillaScopedAccountItem,
} from "@/lib/queries/plantilla";
import {
  listVacancies,
  downloadCsv,
  type VacancyListItem,
} from "@/lib/queries/vacancy";
import { fetchPlantillaForExport } from "@/lib/queries/plantillaExport";
import {
  formatPersonName,
  formatAccountName,
} from "@/lib/utils/displayText";
import { MosesHqPoolView } from "@/components/plantilla/MosesHqPoolView";
import { WorkforceAnalyticsView } from "@/components/plantilla/WorkforceAnalyticsView";
import { StoreDetailsModal } from "@/components/modals/StoreDetailsModal";
import { SlotDetailDrawer } from "@/components/plantilla/SlotDetailDrawer";

// Modular Directory Presentation Containers (SRP Decomposition)
import {
  type PlantillaViewMode,
  type MainViewToggle,
  type StatusSubTab,
  type DisplayView,
  type VacancyWorkflowStage,
  type StoreCapacityRow,
  type StoreFulfillmentStatus,
  type RelieverTargetEmployee,
  type ReturnToActiveTarget,
  type AssignStoreTargetEmployee,
  type UpdateStatusTargetEmployee,
  type DeactivationTargetEmployee,
  type ArchiveModalAccount,
  type AbsorbModalAccount,
  type StoreWithAvailableSlots,
  resolveVacancyWorkflowStage,
  isHrPipelineWorkflowStage,
  getVacancyRemainingCapacity,
  renderVacancyStatusBadge,
  isDeactivationRecord,
  isFloatingRecord,
  isInactiveRecord,
  isOnLeaveRecord,
  type PipelineCandidateItem,
} from "@/components/plantilla/directory/types";
import { EmptyTabState } from "@/components/plantilla/directory/EmptyTabState";
import { consolidateRovingCoverageGroupVacancies } from "@/lib/utils/vacancyGrouping";
import { useInheritedHrcoMap } from "@/components/hr-emploc/useInheritedHrco";
import { PlantillaFilterToolbar } from "@/components/plantilla/directory/PlantillaFilterToolbar";
import { PlantillaAccountSelection } from "@/components/plantilla/directory/PlantillaAccountSelection";
import {
  EmployeeActiveTable,
  EmployeeOnLeaveTable,
  StoreVacancyTable,
  EmployeePipelineTable,
  EmployeeFloatingTable,
  EmployeeDeactivationTable,
  EmployeeInactiveTable,
  StoreCapacityTable,
} from "@/components/plantilla/directory/PlantillaTableViews";
import {
  EmployeeCard,
  EmployeeOnLeaveCard,
  PipelineCard,
  EmployeeFloatingCard,
  EmployeeDeactivationCard,
  EmployeeInactiveCard,
} from "@/components/plantilla/directory/PlantillaCardViews";
import {
  PlantillaModalsHub,
  type RequestHeadcountConfig,
} from "@/components/plantilla/directory/PlantillaModalsHub";
import { AccountPositionManagerModal } from "@/components/more/AccountPositionManagerModal";
import { VacancyCardList } from "@/components/vacancy/VacancyCardList";
import { AddApplicantModal } from "@/components/vacancy/AddApplicantModal";

// Re-export types and helpers for backward compatibility
export type {
  PlantillaViewMode,
  MainViewToggle,
  StatusSubTab,
  DisplayView,
  VacancyWorkflowStage,
};
export {
  resolveVacancyWorkflowStage,
  isHrPipelineWorkflowStage,
  getVacancyRemainingCapacity,
  renderVacancyStatusBadge,
};

// ---------------------------------------------------------------------------
// Page Component Wrapper (Suspense Boundary)
// ---------------------------------------------------------------------------

export default function PlantillaPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="h-14 border-b border-border-subtle bg-surface-base animate-pulse" />
          <div className="h-64 rounded-xl border border-border-default bg-surface-base animate-pulse" />
        </div>
      }
    >
      <PlantillaPageContent />
    </Suspense>
  );
}

// ---------------------------------------------------------------------------
// Master Page Orchestrator Content
// ---------------------------------------------------------------------------

function PlantillaPageContent() {
  // Search parameters and router
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();

  // Main view toggle: "employee" vs "store" (auto-switches to "store" if view=store or storeId is in URL)
  const isInitialStoreView = searchParams.get("view") === "store" || Boolean(searchParams.get("storeId"));
  const [internalMainView, setInternalMainView] = useState<MainViewToggle>(isInitialStoreView ? "store" : "employee");
  const urlViewParam = searchParams.get("view");
  const hasStoreIdInUrl = Boolean(searchParams.get("storeId"));
  const mainView: MainViewToggle =
    urlViewParam === "store" || hasStoreIdInUrl
      ? "store"
      : urlViewParam === "employee"
      ? "employee"
      : internalMainView;
  const setMainView = setInternalMainView;

  // 6 Status Sub-Tabs with reactive URL search param synchronization
  const [internalStatusTab, setInternalStatusTab] = useState<StatusSubTab>("active");
  const urlStatusParam = (
    searchParams.get("status") ||
    searchParams.get("statusTab") ||
    searchParams.get("fromTab")
  )?.toLowerCase();
  const statusTab: StatusSubTab =
    urlStatusParam &&
    (["active", "on_leave", "vacancy", "pipeline", "floating", "deactivation", "inactive"] as string[]).includes(
      urlStatusParam
    )
      ? (urlStatusParam as StatusSubTab)
      : internalStatusTab;

  const [vacancySubFilter] = useState<"all" | "open" | "pipeline">("all");
  const [storeStatusFilter, setStoreStatusFilter] = useState<"active" | "archived" | "all">("active");

  const urlDisplayParam = (
    searchParams.get("display") ||
    searchParams.get("displayView") ||
    searchParams.get("viewMode")
  )?.toLowerCase();
  const [displayView, setDisplayView] = useState<DisplayView>(
    urlDisplayParam === "cards" ? "cards" : "table"
  );

  function handleSetDisplayView(view: DisplayView) {
    setDisplayView(view);
    const params = new URLSearchParams(searchParams.toString());
    params.set("display", view);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  function handleSelectStatusTab(tab: StatusSubTab) {
    setInternalStatusTab(tab);
    setPage(1);
    const params = new URLSearchParams(searchParams.toString());
    params.set("status", tab);
    params.delete("page");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  // Table pagination state with URL synchronization
  const urlPageParam = searchParams.get("page");
  const initialPage = urlPageParam ? Math.max(1, parseInt(urlPageParam, 10) || 1) : 1;
  const [page, setPage] = useState(initialPage);
  const [pageSize, setPageSize] = useState<number>(15);

  // Store View table pagination (default 15 rows per page)
  const [storePage, setStorePage] = useState<number>(1);
  const [storePageSize, setStorePageSize] = useState<number>(15);

  function handlePageChange(newPage: number) {
    setPage(newPage);
    const params = new URLSearchParams(searchParams.toString());
    if (newPage > 1) {
      params.set("page", newPage.toString());
    } else {
      params.delete("page");
    }
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  // Detail drawers and modals
  const [selectedVacancyId, setSelectedVacancyId] = useState<string | null>(null);
  const [addApplicantTarget, setAddApplicantTarget] = useState<React.ComponentProps<typeof AddApplicantModal>["vacancy"] | null>(null);
  const [selectedStoreCapacity, setSelectedStoreCapacity] = useState<StoreCapacityRow | null>(null);
  const [selectedStoreSlotId, setSelectedStoreSlotId] = useState<string | null>(null);
  const [requestHeadcountConfig, setRequestHeadcountConfig] = useState<RequestHeadcountConfig | null>(null);
  const [isNewStoreModalOpen, setIsNewStoreModalOpen] = useState(false);

  // Workflow modals
  const [relieverTargetEmployee, setRelieverTargetEmployee] = useState<RelieverTargetEmployee | null>(null);
  const [returnToActiveTarget, setReturnToActiveTarget] = useState<ReturnToActiveTarget | null>(null);
  const [assignStoreTargetEmployee, setAssignStoreTargetEmployee] = useState<AssignStoreTargetEmployee | null>(null);
  const [updateStatusTargetEmployee, setUpdateStatusTargetEmployee] = useState<UpdateStatusTargetEmployee | null>(null);
  const [deactivationTargetEmployee, setDeactivationTargetEmployee] = useState<DeactivationTargetEmployee | null>(null);

  // Account selector state
  const [accountSearch, setAccountSearch] = useState("");
  const [selectorGroupId, setSelectorGroupId] = useState("");

  // Directory actions & modals
  const [isAddAccountOpen, setIsAddAccountOpen] = useState(false);
  const [isCreateCoverageGroupOpen, setIsCreateCoverageGroupOpen] = useState(false);
  const [archiveModalAccount, setArchiveModalAccount] = useState<ArchiveModalAccount | null>(null);
  const [absorbModalAccount, setAbsorbModalAccount] = useState<AbsorbModalAccount | null>(null);
  const [transferGroupModalAccount, setTransferGroupModalAccount] = useState<PlantillaScopedAccountItem | null>(null);
  const [positionManagerAccount, setPositionManagerAccount] = useState<{ id: string; name: string } | null>(null);
  const [reactivateStoreTarget, setReactivateStoreTarget] = useState<StoreCapacityRow | null>(null);
  const [withdrawReactivateTarget, setWithdrawReactivateTarget] = useState<{ store: StoreCapacityRow; requestId: string } | null>(null);

  // Card context menu state
  const [activeMenuAccountId, setActiveMenuAccountId] = useState<string | null>(null);

  // Feedback Toast state
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [toastVariant, setToastVariant] = useState<ToastVariant>("success");

  const showToast = useCallback((msg: string, variant: ToastVariant = "success") => {
    setToastMessage(msg);
    setToastVariant(variant);
    setTimeout(() => {
      setToastMessage((current) => (current === msg ? null : current));
    }, 4500);
  }, [setToastMessage, setToastVariant]);

  // Directory filter state with URL restoration
  const urlSearchParam = searchParams.get("search") ?? "";
  const [search, setSearch] = useState(urlSearchParam);
  const [areaCityFilter, setAreaCityFilter] = useState(""); // "" | "area:Name" | "city:Name"
  const [assignmentType, setAssignmentType] = useState(""); // "" | "stationary" | "roving"

  // -------------------------------------------------------------------------
  // User Context and Account Lists
  // -------------------------------------------------------------------------

  const currentUser = useCurrentUser();
  const userRole = currentUser?.roleKey ?? currentUser?.roleName;
  const canRequestAdjustment = isOpsAmendmentRole(userRole);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  async function handlePlantillaExport(scope: "current_tab" | "all_statuses") {
    setIsExportMenuOpen(false);
    setIsExporting(true);
    try {
      const includeSensitive = isHeadOrSuperAdmin(userRole);
      const result = await fetchPlantillaForExport(
        scope,
        statusTab,
        {
          search: search || undefined,
          accountId: accountId || undefined,
        },
        includeSensitive,
      );
      downloadCsv(result.csv, result.filename);
    } catch (err) {
      console.error("[plantilla export error]", err);
    } finally {
      setIsExporting(false);
    }
  }
  const canRequestNewStore = canSubmitNewStoreRequest(currentUser);
  const canRequestReactivation = canSubmitStoreReactivationRequest(currentUser);

  // Derive viewMode directly from searchParams
  const viewParam = searchParams.get("view") || searchParams.get("tab");
  const viewMode: PlantillaViewMode =
    viewParam === "moses_pool" || viewParam === "pool" || viewParam === "moses"
      ? "moses_pool"
      : viewParam === "analytics" || viewParam === "workforce_analytics"
      ? "analytics"
      : "store";

  // Check whether user explicitly holds company-wide "All Scope" permissions
  const hasAllScope = useMemo(() => {
    if (!currentUser) return false;
    return (
      currentUser.groupScope.mode === "all" &&
      currentUser.accountScope.mode === "all"
    );
  }, [currentUser]);

  // Close card action menu on outside click
  useEffect(() => {
    if (!activeMenuAccountId) return;
    const handleOutsideClick = () => setActiveMenuAccountId(null);
    window.addEventListener("click", handleOutsideClick);
    return () => window.removeEventListener("click", handleOutsideClick);
  }, [activeMenuAccountId]);

  const allowedAccountsQuery = useQuery({
    queryKey: [
      "plantilla",
      "allowed-accounts",
      currentUser?.accountScope,
      currentUser?.groupScope,
      hasAllScope,
    ],
    queryFn: () => fetchPlantillaScopedAccounts(currentUser),
    enabled: !!currentUser,
  });

  // Derive accountId directly from URL, account query param, or user single scoped account
  const urlAccountId = searchParams.get("accountId") ?? "";
  const urlAccountName = searchParams.get("account") ?? searchParams.get("accountName") ?? "";
  const singleScopedId = useMemo(() => {
    if (urlAccountId) return urlAccountId;
    const accounts = allowedAccountsQuery.data ?? [];
    if (urlAccountName) {
      const match = accounts.find((a) => a.name.toLowerCase() === urlAccountName.toLowerCase());
      if (match) return match.id;
    }
    if (hasAllScope) return "";
    if (accounts.length === 1) {
      return accounts[0].id;
    }
    return "";
  }, [urlAccountId, urlAccountName, hasAllScope, allowedAccountsQuery.data]);
  const accountId = urlAccountId || singleScopedId;

  // Navigation to Dedicated Full-Page Employee Profile (/plantilla/[id]) with context preservation
  const handleNavigateToEmployee = useCallback((empId: string) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("status", statusTab);
    params.set("display", displayView);
    if (page > 1) {
      params.set("page", page.toString());
    } else {
      params.delete("page");
    }
    if (search.trim()) {
      params.set("search", search.trim());
    } else {
      params.delete("search");
    }
    if (accountId) {
      params.set("accountId", accountId);
    }
    router.push(`/plantilla/${empId}?${params.toString()}`);
  }, [searchParams, statusTab, displayView, page, search, accountId, router]);

  // Verify that accountId is authorized for the current user
  const isAccountAuthorized = useMemo(() => {
    if (!accountId) return true;
    if (hasAllScope) return true;
    if (!allowedAccountsQuery.isSuccess) return true;
    return (allowedAccountsQuery.data ?? []).some((a) => a.id === accountId);
  }, [accountId, hasAllScope, allowedAccountsQuery.isSuccess, allowedAccountsQuery.data]);

  const accountMetricsQuery = useQuery({
    queryKey: [
      "plantilla",
      "account-allocation-kpi",
      allowedAccountsQuery.data?.map((a) => a.id).join(","),
    ],
    queryFn: async () => {
      const supabase = createClient();
      const [kpiRes, leaveRes, activeEmpRes, poolSlotsRes, slotsRes] = await Promise.all([
        supabase
          .from("v_account_allocation_kpi")
          .select("account_id, actual_hc, slot_vacant_hc, pipeline_count, required_hc"),
        supabase
          .from("plantilla")
          .select("account_id")
          .in("status", ["On Leave", "on_leave"])
          .is("deactivated_at", null)
          .is("date_of_separation", null)
          .or("is_deleted.is.null,is_deleted.eq.false")
          .or("is_archived.is.null,is_archived.eq.false"),
        supabase
          .from("plantilla")
          .select("id, account_id, account, is_pool_employee")
          .eq("status", "Active")
          .is("deactivated_at", null)
          .is("date_of_separation", null)
          .or("is_deleted.is.null,is_deleted.eq.false")
          .or("is_archived.is.null,is_archived.eq.false"),
        supabase
          .from("workforce_pool_slots")
          .select("id, status")
          .eq("is_active", true)
          .is("deleted_at", null),
        supabase
          .from("plantilla_slots")
          .select("account_id, slot_status")
          .neq("slot_status", "closed")
          .is("closed_at", null),
      ]);

      if (kpiRes.error) {
        console.warn("[Plantilla] Could not fetch batch account metrics from v_account_allocation_kpi:", kpiRes.error);
        return new Map<string, { actual: number; vacant: number; hrProcess: number; required: number; fillRate: number; leave: number }>();
      }

      const leaveMap = new Map<string, number>();
      if (!leaveRes.error && Array.isArray(leaveRes.data)) {
        for (const row of leaveRes.data) {
          if (row.account_id) {
            const accId = String(row.account_id);
            leaveMap.set(accId, (leaveMap.get(accId) ?? 0) + 1);
          }
        }
      }

      const totalSlotsMap = new Map<string, number>();
      const openSlotsMap = new Map<string, number>();
      if (!slotsRes.error && Array.isArray(slotsRes.data)) {
        for (const slot of slotsRes.data) {
          if (slot.account_id) {
            const accId = String(slot.account_id);
            totalSlotsMap.set(accId, (totalSlotsMap.get(accId) ?? 0) + 1);
            if (slot.slot_status === "open") {
              openSlotsMap.set(accId, (openSlotsMap.get(accId) ?? 0) + 1);
            }
          }
        }
      }

      const activeEmpMap = new Map<string, number>();
      const activeEmployees = !activeEmpRes.error && Array.isArray(activeEmpRes.data) ? activeEmpRes.data : [];
      for (const emp of activeEmployees) {
        if (emp.account_id) {
          const accId = String(emp.account_id);
          activeEmpMap.set(accId, (activeEmpMap.get(accId) ?? 0) + 1);
        }
      }

      const map = new Map<string, { actual: number; vacant: number; hrProcess: number; required: number; fillRate: number; leave: number }>();
      const processedAccountIds = new Set<string>();

      (kpiRes.data ?? []).forEach((row) => {
        const accId = String(row.account_id);
        processedAccountIds.add(accId);

        const actual = Math.round(Number(row.actual_hc ?? 0));
        const hrProcess = Math.round(Number(row.pipeline_count ?? 0));
        const vacant = Math.round(Number(row.slot_vacant_hc ?? 0));
        const required = Math.round(Number(row.required_hc ?? (actual + vacant + hrProcess)));
        const leave = Math.round(leaveMap.get(accId) ?? 0);

        const fillRate = required > 0 ? (actual / required) * 100 : 0;
        map.set(accId, { actual, vacant, hrProcess, required, fillRate, leave });
      });

      // Handle accounts present in allowedAccountsQuery but absent from v_account_allocation_kpi
      (allowedAccountsQuery.data ?? []).forEach((a) => {
        const accId = String(a.id);
        if (!processedAccountIds.has(accId) && !a.isPoolAccount) {
          const actual = Math.round(activeEmpMap.get(accId) ?? 0);
          const leave = Math.round(leaveMap.get(accId) ?? 0);
          const openSlots = Math.round(openSlotsMap.get(accId) ?? 0);
          const vacant = openSlots;
          const hrProcess = 0;
          const required = Math.round(actual + leave + vacant + hrProcess);
          const fillRate = required > 0 ? (actual / required) * 100 : 0;
          map.set(accId, { actual, vacant, hrProcess, required, fillRate, leave });
        }
      });

      // Workforce Pool Account KPI integration (e.g. Moses HQ, is_pool_account: true)
      const poolAccountIds = new Set<string>();
      (allowedAccountsQuery.data ?? []).forEach((a) => {
        if (a.isPoolAccount) {
          poolAccountIds.add(String(a.id));
        }
      });

      const poolSlots = !poolSlotsRes.error && Array.isArray(poolSlotsRes.data) ? poolSlotsRes.data : [];
      const openPoolSlotsCount = poolSlots.filter((s) => s.status === "open").length;

      for (const poolId of poolAccountIds) {
        const poolActiveHc = activeEmployees.filter(
          (e) =>
            String(e.account_id) === poolId ||
            (e.is_pool_employee && String(e.account_id) === poolId),
        ).length;
        const vacant = poolSlots.length > 0 ? openPoolSlotsCount : 0;
        const required = poolSlots.length > 0 ? poolSlots.length : poolActiveHc;
        const fillRate = required > 0 ? (poolActiveHc / required) * 100 : 0;
        const leave = Math.round(leaveMap.get(poolId) ?? 0);

        map.set(poolId, {
          actual: Math.round(poolActiveHc),
          vacant: Math.round(vacant),
          hrProcess: 0,
          required: Math.round(required),
          fillRate,
          leave,
        });
      }

      return map;
    },
    enabled: !!currentUser && !accountId && viewMode === "store",
    staleTime: 60000,
  });

  const uniqueGroups = useMemo(() => {
    const accounts = allowedAccountsQuery.data ?? [];
    const map = new Map<string, string>();
    for (const a of accounts) {
      if (a.groupId && a.groupName) {
        if (hasAllScope || (currentUser?.groupScope.ids.includes(a.groupId))) {
          map.set(a.groupId, a.groupName);
        }
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [allowedAccountsQuery.data, hasAllScope, currentUser?.groupScope]);

  const effectiveSelectorGroupId =
    selectorGroupId && uniqueGroups.some((g) => g.id === selectorGroupId)
      ? selectorGroupId
      : "";

  // Stores under current account for dropdown & city/province lookup
  const storesUnderAccountQuery = useQuery({
    queryKey: ["plantilla", "account-stores", accountId],
    queryFn: async () => {
      if (!accountId) return [];
      const supabase = createClient();
      const { data, error } = await supabase
        .from("stores")
        .select("id, store_name, vcode, area_city, area_province, province, is_active, is_archived, status")
        .eq("account_id", accountId)
        .order("store_name");
      if (error) throw error;
      return (data ?? []).map((s) => ({
        id: s.id as string,
        name: s.store_name as string,
        code: (s.vcode as string | null) ?? null,
        city: (s.area_city as string | null) ?? null,
        province: ((s.area_province ?? s.province) as string | null) ?? null,
        isActive: s.is_active !== false,
        isArchived: s.is_archived === true || s.status === "archived",
      }));
    },
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  const storeLookupMap = useMemo(() => {
    const map = new Map<string, { id?: string; city: string | null; province: string | null; code: string | null }>();
    (storesUnderAccountQuery.data ?? []).forEach((s) => {
      const info = { id: s.id, city: s.city, province: s.province, code: s.code };
      map.set(s.name.toLowerCase().trim(), info);
      map.set(s.id, info);
    });
    return map;
  }, [storesUnderAccountQuery.data]);

  // Hierarchical Area -> City options for dropdown
  const hierarchicalAreaOptions = useMemo(() => {
    // Only active stores contribute to the filter options
    const stores = (storesUnderAccountQuery.data ?? []).filter((s) => !s.isArchived);
    const areaMap = new Map<string, Set<string>>();

    stores.forEach((s) => {
      const area = (s.province || "Unspecified Area").trim();
      if (!areaMap.has(area)) {
        areaMap.set(area, new Set());
      }
      if (s.city) {
        areaMap.get(area)!.add(s.city.trim());
      }
    });

    const sortedAreas = Array.from(areaMap.keys()).sort();
    return sortedAreas.map((area) => ({
      area,
      cities: Array.from(areaMap.get(area)!).sort(),
    }));
  }, [storesUnderAccountQuery.data]);

  // -------------------------------------------------------------------------
  // Queries (Gated behind accountId)
  // -------------------------------------------------------------------------

  const summaryQuery = useQuery({
    queryKey: [
      "plantilla",
      "summary",
      { search, accountId, effectiveSelectorGroupId: accountId ? undefined : effectiveSelectorGroupId },
    ],
    queryFn: () =>
      getPlantillaSummary({
        search: accountId ? (search || undefined) : undefined,
        accountId: accountId || undefined,
        groupId: accountId ? undefined : (effectiveSelectorGroupId || undefined),
      }),
    enabled: !!currentUser && !!accountId && isAccountAuthorized,
  });

  const selectedAccount = useMemo(() => {
    return (allowedAccountsQuery.data ?? []).find((a) => a.id === accountId);
  }, [allowedAccountsQuery.data, accountId]);

  // Query all plantilla employees under current account
  const employeeQuery = useQuery({
    queryKey: ["plantilla", "employees-all", accountId, selectedAccount?.name],
    queryFn: () =>
      listWebPlantillaEmployees({
        accountId,
        accountName: selectedAccount?.name,
        activeState: "all",
        page: 1,
        pageSize: 2000,
      }),
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  // Query active temporary coverages (relievers covering on-leave)
  const coverageQuery = useQuery({
    queryKey: ["plantilla", "active-temporary-coverage", accountId],
    queryFn: () => fetchActiveCoverageForAccount(accountId),
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 15000,
  });

  const activeCoverageMap = useMemo(() => {
    const map = new Map<string, ActiveCoverageItem>();
    (coverageQuery.data ?? []).forEach((c) => {
      map.set(c.coveredPlantillaId, c);
    });
    return map;
  }, [coverageQuery.data]);

  // Query for vacancies
  const vacancyListQuery = useQuery({
    queryKey: ["plantilla", "vacancies", accountId],
    queryFn: () =>
      listVacancies({
        accountId: accountId || undefined,
        page: 1,
        pageSize: 2000,
        consolidateCoverageGroups: false,
      }),
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  // Query pending store reactivations for this account
  const pendingReactivationsQuery = usePendingStoreReactivations(accountId);
  const pendingReactivationsMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of (pendingReactivationsQuery.data ?? [])) {
      map.set(r.storeId, r.id);
    }
    return map;
  }, [pendingReactivationsQuery.data]);

  // Query closed/archived vacancy codes under current account so synthetic vacancies never resurrect dead slots
  const closedVcodesQuery = useQuery({
    queryKey: ["plantilla", "closed-vcodes", accountId],
    queryFn: async () => {
      if (!accountId) return new Set<string>();
      const supabase = createClient();
      const { data } = await supabase
        .from("vacancies")
        .select("vcode")
        .eq("account_id", accountId)
        .or("is_archived.eq.true,status.in.(Closed,Archived)");
      const set = new Set<string>();
      (data ?? []).forEach((r) => {
        if (r.vcode) set.add(r.vcode.trim().toUpperCase());
      });
      return set;
    },
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 60000,
  });

  // Query active plantilla_slots counts per store_id as physical SSOT floor for Store View Required/Vacancy
  const storeSlotCountsQuery = useQuery({
    queryKey: ["plantilla", "store-slot-counts", accountId],
    queryFn: async () => {
      const map = new Map<string, { total: number; open: number }>();
      if (!accountId) return map;
      const supabase = createClient();
      const { data, error } = await supabase
        .from("plantilla_slots")
        .select("store_id, slot_status")
        .eq("account_id", accountId)
        .eq("is_archived", false)
        .in("slot_status", ["open", "occupied", "hr_processing"]);
      if (error) {
        console.error("[PostgREST Schema Error] storeSlotCountsQuery", error);
        return map;
      }
      (data ?? []).forEach((row) => {
        if (!row.store_id) return;
        const prev = map.get(row.store_id) ?? { total: 0, open: 0 };
        prev.total += 1;
        if (row.slot_status === "open") prev.open += 1;
        map.set(row.store_id, prev);
      });
      return map;
    },
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  // Query pending closure vacancy codes under current account so vacancies reflect Vacancy - Closure stage
  const pendingClosureVcodesQuery = useQuery({
    queryKey: ["plantilla", "pending-closure-vcodes", accountId],
    queryFn: async () => {
      if (!accountId) return new Set<string>();
      const supabase = createClient();
      const { data } = await supabase
        .from("vacancies")
        .select("vcode")
        .eq("account_id", accountId)
        .or("has_pending_closure.eq.true,closure_request_status.eq.Pending");
      const set = new Set<string>();
      (data ?? []).forEach((r) => {
        if (r.vcode) set.add(r.vcode.trim().toUpperCase());
      });
      return set;
    },
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 60000,
  });

  // Query candidates in HR Emploc onboarding & Recruitment applicants pipeline under current account (before moving to Plantilla)
  const pipelineCandidatesQuery = useQuery({
    queryKey: ["plantilla", "pipeline-candidates", accountId],
    queryFn: async (): Promise<PipelineCandidateItem[]> => {
      if (!accountId) return [];
      const supabase = createClient();

      const [emplocRes, vacRes, deployedEmpRes, movedEmplocRes] = await Promise.all([
        supabase
          .from("hr_emploc")
          .select("id, applicant_id, applicant_name, vcode, store_name, position, status, hired_date, date_requested, hrco_name, requirement_overall_status, coverage_group_id, covered_stores")
          .eq("account_id", accountId)
          .is("deleted_at", null)
          .not("status", "in", '("Moved to Plantilla","Backout")')
          .order("date_requested", { ascending: false }),
        supabase
          .from("vacancies")
          .select("id, vcode, store_id, store_name, position, hrco_name, status, is_archived, is_pool_vacancy")
          .eq("account_id", accountId)
          .is("deleted_at", null)
          .eq("is_archived", false),
        supabase
          .from("plantilla")
          .select("employee_name, coverage_group_id")
          .eq("account_id", accountId)
          .in("status", ["Active", "On Leave", "on_leave"])
          .or("is_deleted.is.null,is_deleted.eq.false")
          .or("is_archived.is.null,is_archived.eq.false"),
        supabase
          .from("hr_emploc")
          .select("applicant_id, applicant_name")
          .eq("account_id", accountId)
          .eq("status", "Moved to Plantilla")
          .is("deleted_at", null),
      ]);

      if (emplocRes.error) {
        console.error("[PostgREST Schema Error] hr_emploc pipeline candidates:", emplocRes.error);
      }
      if (vacRes.error) {
        console.error("[PostgREST Schema Error] vacancies for pipeline candidates:", vacRes.error);
      }
      if (deployedEmpRes.error) {
        console.error("[PostgREST Schema Error] plantilla deployed names for pipeline dedup:", deployedEmpRes.error);
      }
      if (movedEmplocRes.error) {
        console.error("[PostgREST Schema Error] hr_emploc moved-to-plantilla for pipeline dedup:", movedEmplocRes.error);
      }

      const deployedNameKeys = new Set<string>();
      (deployedEmpRes.data ?? []).forEach((p) => {
        const nk = String(p.employee_name || "").toLowerCase().trim();
        if (nk) deployedNameKeys.add(nk);
      });
      const movedApplicantIds = new Set<string>();
      const movedNameKeys = new Set<string>();
      (movedEmplocRes.data ?? []).forEach((m) => {
        if (m.applicant_id) movedApplicantIds.add(String(m.applicant_id));
        const nk = String(m.applicant_name || "").toLowerCase().trim();
        if (nk) movedNameKeys.add(nk);
      });

      const emplocRows = emplocRes.data ?? [];
      const vacRows = (vacRes.data ?? []).filter((v) => !v.is_pool_vacancy);
      const vacByVcode = new Map<string, (typeof vacRows)[0]>();
      const storeIds: string[] = [];
      const vcodes: string[] = [];

      vacRows.forEach((v) => {
        const vk = (v.vcode || "").trim().toUpperCase();
        if (vk) {
          vacByVcode.set(vk, v);
          vcodes.push(v.vcode as string);
        }
        if (v.store_id) {
          storeIds.push(v.store_id as string);
        }
      });

      // Resolve unfilled roving coverage groups so candidates on any member store display combined roving stores
      const vcodeToCgInfo = new Map<string, { cgCode: string; combinedStoresLabel: string }>();
      if (storeIds.length > 0) {
        const { data: cgsMatch, error: cgsErr } = await supabase
          .from("coverage_group_stores")
          .select("coverage_group_id, store_id")
          .in("store_id", Array.from(new Set(storeIds)))
          .is("archived_at", null);

        if (cgsErr) {
          console.error("[PostgREST Schema Error] coverage_group_stores for pipeline:", cgsErr);
        } else if (cgsMatch && cgsMatch.length > 0) {
          const cgIds = Array.from(new Set(cgsMatch.map((c) => c.coverage_group_id).filter(Boolean) as string[]));
          if (cgIds.length > 0) {
            const [allGroupStoresRes, activeSlotsRes] = await Promise.all([
              supabase
                .from("coverage_group_stores")
                .select("coverage_group_id, store_id, is_anchor, stores(id, store_name, vcode), coverage_groups(id, coverage_code, status, archived_at)")
                .in("coverage_group_id", cgIds)
                .is("archived_at", null),
              supabase
                .from("coverage_slots")
                .select("coverage_group_id, slot_status, current_occupant_plantilla_id")
                .in("coverage_group_id", cgIds)
                .eq("slot_status", "active")
                .not("current_occupant_plantilla_id", "is", null),
            ]);

            const occupiedCgIds = new Set<string>(
              (activeSlotsRes.data ?? []).map((s) => s.coverage_group_id as string).filter(Boolean)
            );

            const groupedStores = new Map<string, { cgCode: string; storeNames: string[]; memberVcodes: string[] }>();
            (allGroupStoresRes.data ?? []).forEach((item: Record<string, unknown>) => {
              const cgId = item.coverage_group_id as string;
              if (!cgId || occupiedCgIds.has(cgId)) return;
              const cgRaw = item.coverage_groups as Record<string, unknown> | Array<Record<string, unknown>> | null;
              const cgObj = Array.isArray(cgRaw) ? cgRaw[0] : cgRaw;
              if (!cgObj || cgObj.archived_at) return;
              const cgStatus = String(cgObj.status || "").toLowerCase();
              if (cgStatus === "filled" || cgStatus === "archived" || cgStatus === "dissolved") return;

              const cgCode = String(cgObj.coverage_code || "").trim();
              const sRaw = item.stores as Record<string, unknown> | Array<Record<string, unknown>> | null;
              const sObj = Array.isArray(sRaw) ? sRaw[0] : sRaw;
              const sName = String(sObj?.store_name || "").trim();
              const sVcode = String(sObj?.vcode || "").trim().toUpperCase();

              if (!groupedStores.has(cgId)) {
                groupedStores.set(cgId, { cgCode, storeNames: [], memberVcodes: [] });
              }
              const entry = groupedStores.get(cgId)!;
              if (sName && !entry.storeNames.includes(sName)) entry.storeNames.push(sName);
              if (sVcode && !entry.memberVcodes.includes(sVcode)) entry.memberVcodes.push(sVcode);
            });

            groupedStores.forEach((info) => {
              if (info.storeNames.length > 1) {
                const combinedStoresLabel = `${info.storeNames.join(" • ")} (Roving)`;
                info.memberVcodes.forEach((vk) => {
                  vcodeToCgInfo.set(vk, {
                    cgCode: info.cgCode,
                    combinedStoresLabel,
                  });
                });
              }
            });
          }
        }
      }

      const result: PipelineCandidateItem[] = [];
      const seenApplicantIds = new Set<string>();
      const seenNameKeys = new Set<string>();

      for (const emp of emplocRows) {
        const rawVcode = (emp.vcode || "").trim();
        const vkUpper = rawVcode.toUpperCase();
        const vac = vacByVcode.get(vkUpper);
        const cgInfo = vcodeToCgInfo.get(vkUpper);
        const nameKey = (emp.applicant_name || "").toLowerCase().trim();
        if (emp.applicant_id) seenApplicantIds.add(String(emp.applicant_id));
        if (nameKey) {
          seenNameKeys.add(`${vkUpper}::${nameKey}`);
          seenNameKeys.add(nameKey);
        }

        // If covered_stores carries per-store status (e.g. SMCO ONEMALL Confirmed + SSM JAZZ Pending Requirements),
        // render a clear per-store breakdown label for Roving Coverage Group candidates
        let resolvedStoreLabel: string | null = cgInfo
          ? cgInfo.combinedStoresLabel
          : ((emp.store_name as string | null) || (vac?.store_name as string | null) || null);
        const rawCovered = (emp as Record<string, unknown>).covered_stores;
        if (Array.isArray(rawCovered) && rawCovered.length > 1) {
          const hasPendingStore = rawCovered.some(
            (cs) =>
              cs &&
              typeof cs === "object" &&
              String((cs as Record<string, unknown>).status || "").toLowerCase().includes("pending"),
          );
          if (hasPendingStore) {
            const parts = rawCovered
              .map((cs) => {
                if (!cs || typeof cs !== "object") return null;
                const obj = cs as Record<string, unknown>;
                const sName = String(obj.store_name || "").trim();
                const st = String(obj.status || "Confirmed").trim();
                if (!sName) return null;
                return st.toLowerCase().includes("pending")
                  ? `${sName} (For Requirements)`
                  : `${sName} (Onboarded)`;
              })
              .filter(Boolean);
            if (parts.length > 1) {
              resolvedStoreLabel = `${parts.join(" • ")} (Roving)`;
            }
          }
        }

        result.push({
          id: String(emp.id),
          applicant_name: String(emp.applicant_name || "Candidate"),
          vcode: cgInfo && cgInfo.cgCode ? `${cgInfo.cgCode} (${rawVcode})` : (rawVcode || null),
          store_name: resolvedStoreLabel,
          position: (emp.position as string | null) || (vac?.position as string | null) || null,
          status: (emp.status as string | null) || "Pending Emploc",
          hired_date: (emp.hired_date as string | null) ?? null,
          date_requested: (emp.date_requested as string | null) ?? null,
          hrco_name: (emp.hrco_name as string | null) || (vac?.hrco_name as string | null) || null,
          requirement_overall_status: (emp.requirement_overall_status as string | null) ?? "Incomplete",
        });
      }

      if (vcodes.length > 0) {
        const { data: appRows, error: appErr } = await supabase
          .from("applicants")
          .select("id, vacancy_vcode, full_name, first_name, last_name, middle_name, status, hired_date, created_at, is_archived")
          .in("vacancy_vcode", Array.from(new Set(vcodes)))
          .eq("is_archived", false)
          .order("created_at", { ascending: false });

        if (appErr) {
          console.error("[PostgREST Schema Error] applicants pipeline candidates:", appErr);
        } else if (appRows) {
          const terminalStatuses = new Set([
            "backout",
            "rejected",
            "failed",
            "did not report",
            "did_not_report",
            "rejected by ops",
            "rejected_by_ops",
            "withdrew",
            "hired",
            "moved to plantilla",
            "moved_to_plantilla",
            "archived",
          ]);

          for (const app of appRows) {
            const appId = String(app.id || "");
            const stNorm = String(app.status || "").toLowerCase().trim();
            if (terminalStatuses.has(stNorm)) continue;

            const rawVcode = String(app.vacancy_vcode || "").trim();
            const vkUpper = rawVcode.toUpperCase();
            const fullName =
              String(app.full_name || "").trim() ||
              [app.last_name, app.first_name, app.middle_name].filter(Boolean).join(", ");
            const nameKey = fullName.toLowerCase().trim();

            if (appId && (seenApplicantIds.has(appId) || movedApplicantIds.has(appId))) continue;
            if (nameKey && (seenNameKeys.has(`${vkUpper}::${nameKey}`) || seenNameKeys.has(nameKey) || deployedNameKeys.has(nameKey) || movedNameKeys.has(nameKey))) continue;

            if (appId) seenApplicantIds.add(appId);
            if (nameKey) {
              seenNameKeys.add(`${vkUpper}::${nameKey}`);
              seenNameKeys.add(nameKey);
            }

            const vac = vacByVcode.get(vkUpper);
            const cgInfo = vcodeToCgInfo.get(vkUpper);

            result.push({
              id: appId,
              applicant_name: fullName || "Candidate",
              vcode: cgInfo && cgInfo.cgCode ? `${cgInfo.cgCode} (${rawVcode})` : (rawVcode || null),
              store_name: cgInfo ? cgInfo.combinedStoresLabel : ((vac?.store_name as string | null) ?? null),
              position: (vac?.position as string | null) ?? null,
              status: (app.status as string | null) ? `Vacancy - ${app.status}` : "Vacancy - Pipeline",
              hired_date: (app.hired_date as string | null) ?? null,
              date_requested: (app.created_at as string | null) ?? null,
              hrco_name: (vac?.hrco_name as string | null) ?? null,
              requirement_overall_status: "Recruitment Pipeline",
            });
          }
        }
      }

      return result;
    },
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  const { getHrcosForRecord } = useInheritedHrcoMap();

  const accountHrcoFallback = useMemo(() => {
    if (!accountId) return null;
    const hrcos = getHrcosForRecord({ accountId });
    return hrcos.length > 0 ? hrcos.join(", ") : null;
  }, [getHrcosForRecord, accountId]);

  const pipelineCandidates = useMemo(() => {
    const rows = pipelineCandidatesQuery.data ?? [];
    if (!accountHrcoFallback) return rows;
    return rows.map((row) =>
      row.hrco_name ? row : { ...row, hrco_name: accountHrcoFallback }
    );
  }, [pipelineCandidatesQuery.data, accountHrcoFallback]);

  // Store staffing query for Store Capacity Table
  const storeStaffingQuery = useQuery({
    queryKey: ["plantilla", "store-staffing-capacity", accountId],
    queryFn: () =>
      listWebPlantillaStoreStaffing({
        accountId,
        page: 1,
        pageSize: 200,
      }),
    enabled: !!accountId && isAccountAuthorized && mainView === "store",
    staleTime: 30000,
  });

  // Store allocations query for accurate roving fractional headcount across Store View & Store Assignment
  const storeAllocationsQuery = useQuery({
    queryKey: ["plantilla", "account-store-allocations", accountId],
    queryFn: () => fetchAccountStoreAllocations(accountId),
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  // Query member stores of active coverage groups for roving conflict detection (Rule 7 parity with Mobile)
  const coverageGroupStoresQuery = useQuery({
    queryKey: ["plantilla", "coverage-group-stores", accountId],
    queryFn: () => fetchAccountCoverageGroupStoreIds(accountId),
    enabled: !!accountId && isAccountAuthorized,
    staleTime: 30000,
  });

  // -------------------------------------------------------------------------
  // Filtering & Partitioning into 5 Status Tabs
  // -------------------------------------------------------------------------

  const allEmployees = useMemo(() => employeeQuery.data?.data ?? [], [employeeQuery.data?.data]);

  // Match search & area/city filter & assignment type
  const filterEmployee = useCallback((emp: PlantillaEmployeeListItem) => {
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      const name = (emp.fullName || `${emp.lastName || ""}, ${emp.firstName || ""}`).toLowerCase();
      const empNo = (emp.employeeNo || "").toLowerCase();
      const storeName = (emp.primaryStoreName || "").toLowerCase();
      const vcode = (emp.vcode || emp.cgCode || "").toLowerCase();
      if (!name.includes(q) && !empNo.includes(q) && !storeName.includes(q) && !vcode.includes(q)) {
        return false;
      }
    }

    if (areaCityFilter) {
      const storeInfo = emp.primaryStoreName
        ? storeLookupMap.get(emp.primaryStoreName.toLowerCase().trim())
        : null;
      if (areaCityFilter.startsWith("area:")) {
        const area = areaCityFilter.replace("area:", "").toLowerCase().trim();
        const storeArea = (storeInfo?.province || "").toLowerCase().trim();
        if (storeArea !== area) return false;
      } else if (areaCityFilter.startsWith("city:")) {
        const city = areaCityFilter.replace("city:", "").toLowerCase().trim();
        const storeCity = (storeInfo?.city || "").toLowerCase().trim();
        if (storeCity !== city) return false;
      }
    }

    if (assignmentType) {
      const isRoving = Boolean(
        emp.assignmentType?.toLowerCase().includes("roving") ||
        (emp.coveredStoresCount && emp.coveredStoresCount > 1) ||
        emp.cgCode ||
        emp.vcode?.startsWith("CG-")
      );
      if (assignmentType === "roving" && !isRoving) return false;
      if (assignmentType === "stationary" && isRoving) return false;
    }

    return true;
  }, [search, areaCityFilter, assignmentType, storeLookupMap]);

  // Tab 1: Active
  const activeEmployees = useMemo(() => {
    return allEmployees.filter((emp) => {
      if (
        isInactiveRecord(emp) ||
        isDeactivationRecord(emp) ||
        isFloatingRecord(emp) ||
        isOnLeaveRecord(emp)
      ) {
        return false;
      }
      const s = (emp.plantillaStatus || "").toLowerCase().trim();
      return (
        emp.isActive === true ||
        s === "active" ||
        s === "active deployed" ||
        s === "deployed" ||
        s === "" ||
        !emp.plantillaStatus
      );
    });
  }, [allEmployees]);

  // Tab 2: On-Leave
  const rawOnLeaveEmployees = useMemo(() => {
    return allEmployees.filter(isOnLeaveRecord);
  }, [allEmployees]);

  const onLeaveEmployeeIds = useMemo(() => {
    return rawOnLeaveEmployees.map((e) => e.id);
  }, [rawOnLeaveEmployees]);

  const onLeaveRemarksQuery = usePlantillaInactiveRemarks(onLeaveEmployeeIds);
  const onLeaveRemarksMap = onLeaveRemarksQuery.data;

  const onLeaveEmployees = useMemo(() => {
    if (!onLeaveRemarksMap || onLeaveRemarksMap.size === 0) return rawOnLeaveEmployees;
    return rawOnLeaveEmployees.map((emp) => {
      const rem = onLeaveRemarksMap.get(emp.id);
      return rem ? { ...emp, separationRemarks: rem } : emp;
    });
  }, [rawOnLeaveEmployees, onLeaveRemarksMap]);

  // Tab 4: Floating
  const floatingEmployees = useMemo(() => {
    return allEmployees.filter(isFloatingRecord);
  }, [allEmployees]);

  // Tab 5: Deactivation
  const deactivationEmployees = useMemo(() => {
    return allEmployees.filter(isDeactivationRecord);
  }, [allEmployees]);

  // Tab 6: Inactive (Resigned / AWOL / Terminated)
  const baseInactiveEmployees = useMemo(() => {
    return allEmployees.filter(isInactiveRecord);
  }, [allEmployees]);

  const inactiveEmployeeIds = useMemo(() => {
    return baseInactiveEmployees.map((e) => e.id);
  }, [baseInactiveEmployees]);

  const inactiveRemarksQuery = usePlantillaInactiveRemarks(inactiveEmployeeIds);
  const inactiveRemarksMap = inactiveRemarksQuery.data;

  const inactiveEmployees = useMemo(() => {
    if (!inactiveRemarksMap || inactiveRemarksMap.size === 0) return baseInactiveEmployees;
    return baseInactiveEmployees.map((emp) => {
      const rem = inactiveRemarksMap.get(emp.id);
      return rem ? { ...emp, separationRemarks: rem } : emp;
    });
  }, [baseInactiveEmployees, inactiveRemarksMap]);

  // Active employees' occupied VCodes
  const activeOccupiedVcodes = useMemo(() => {
    const map = new Map<string, number>();
    activeEmployees.forEach((emp) => {
      const vk = emp.vcode?.trim().toUpperCase();
      if (vk) {
        map.set(vk, (map.get(vk) ?? 0) + 1);
      }
      const cg = emp.cgCode?.trim().toUpperCase();
      if (cg) {
        map.set(cg, (map.get(cg) ?? 0) + 1);
      }
    });
    return map;
  }, [activeEmployees]);

  // Tab 3: Vacancy Rows
  const allVacancies = useMemo(() => {
    const raw = vacancyListQuery.data?.data ?? [];
    const seenVcodes = new Set<string>();
    const seenStoreNames = new Set<string>();
    const pipelineVcodes = new Set<string>();
    const pipelineCgCodes = new Set<string>();

    // Index all VCodes and Coverage Groups that already have active pipeline candidates
    pipelineCandidates.forEach((cand) => {
      const rawCode = (cand.vcode || "").trim().toUpperCase();
      if (rawCode) {
        pipelineVcodes.add(rawCode);
        const cgMatch = rawCode.match(/^(CG-[A-Z0-9-]+)/);
        if (cgMatch) {
          pipelineCgCodes.add(cgMatch[1]);
        }
        const parenMatch = rawCode.match(/\(([A-Z0-9_-]+)\)/);
        if (parenMatch) {
          pipelineVcodes.add(parenMatch[1]);
        }
      }
      if (cand.store_name) {
        cand.store_name
          .replace(/\s*\(Roving\)/i, "")
          .replace(/\s*\[Roving\]/i, "")
          .split("•")
          .forEach((part) => {
            const clean = part.toLowerCase().trim();
            if (clean) {
              seenStoreNames.add(clean);
            }
          });
      }
    });

    raw.forEach((v) => {
      const vk = (v.vcode || "").trim().toUpperCase();
      const cg = (v.cgCode || "").trim().toUpperCase();
      const hasCand = Boolean(
        (v.activeApplicantsList && v.activeApplicantsList.length > 0) ||
        (v.applicantName && v.applicantName.trim() !== "" && v.applicantName.trim() !== "—") ||
        (v.confirmedOnboardCount != null && v.confirmedOnboardCount > 0) ||
        (v.hrProcessingCount != null && v.hrProcessingCount > 0) ||
        (vk && pipelineVcodes.has(vk))
      );
      if (hasCand) {
        if (vk) pipelineVcodes.add(vk);
        if (cg) pipelineCgCodes.add(cg);
      }
    });

    pipelineVcodes.forEach((vk) => seenVcodes.add(vk));

    const filtered = raw.filter((v) => {
      const vk = (v.vcode || "").trim().toUpperCase();
      const cg = (v.cgCode || "").trim().toUpperCase();
      const isFilled =
        v.vacancyStatus?.toLowerCase() === "filled" ||
        v.pipelineStatus?.toLowerCase() === "hired" ||
        v.derivedStatus?.toLowerCase() === "hired";
      if (isFilled) return false;

      const registerSeenKeys = () => {
        if (vk) seenVcodes.add(vk);
        if (v.storeName) seenStoreNames.add(v.storeName.replace(/\s*\[Roving\]/i, "").toLowerCase().trim());
      };

      if (v.hcTotal != null && v.hcFilled != null && v.hcFilled < v.hcTotal) {
        registerSeenKeys();
        return true;
      }

      if ((vk && activeOccupiedVcodes.has(vk)) || (cg && activeOccupiedVcodes.has(cg))) {
        const activeCount = (cg ? activeOccupiedVcodes.get(cg) : 0) || (vk ? activeOccupiedVcodes.get(vk) : 0) || 0;
        const required = v.hcTotal ?? v.headcount ?? 1;
        if (activeCount >= required && required > 0) return false;
      }
      registerSeenKeys();
      return true;
    });

    const closedVcodes = closedVcodesQuery.data ?? new Set<string>();
    const pendingClosureVcodes = pendingClosureVcodesQuery.data ?? new Set<string>();
    const synthesized: VacancyListItem[] = [];
    inactiveEmployees.forEach((emp) => {
      const vk = (emp.vcode || "").trim().toUpperCase();
      if (!vk || closedVcodes.has(vk)) return;

      const storeNameKey = (emp.primaryStoreName || "").toLowerCase().trim();
      const storeInfo = storeNameKey ? storeLookupMap.get(storeNameKey) : null;
      if (!storeInfo) return;
      if (storeNameKey && seenStoreNames.has(storeNameKey)) return;

      const isOccupiedByActive = activeOccupiedVcodes.has(vk);
      const alreadyInVacancies = seenVcodes.has(vk);

      if (!isOccupiedByActive && !alreadyInVacancies) {
        seenVcodes.add(vk);
        const isPendingClosure = pendingClosureVcodes.has(vk);
        synthesized.push({
          id: `vac-inactive-${emp.id}`,
          vcode: emp.vcode || `VC-${emp.id.substring(0, 8).toUpperCase()}`,
          cgCode: null,
          accountId: accountId || null,
          accountName: emp.accountName || selectedAccount?.name || null,
          groupId: null,
          groupName: null,
          storeId: storeInfo.id || null,
          storeName: emp.primaryStoreName || null,
          storeLocation: [storeInfo.city, storeInfo.province].filter(Boolean).join(" • ") || null,
          position_title: emp.positionTitle || "",
          department: null,
          employmentType: emp.assignmentType || "Stationary",
          vacancyStatus: "Open",
          pipelineStatus: isPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
          derivedStatus: isPendingClosure ? "For Closure" : "Open",
          activeApplicantCount: 0,
          confirmedOnboardCount: 0,
          hasRecentHire: false,
          hasPendingClosure: isPendingClosure,
          closureRequestStatus: isPendingClosure ? "Pending" : null,
          vacantDate: emp.separationDate || new Date().toISOString().substring(0, 10),
          agingDays: null,
          agingBucket: null,
          targetFillDate: null,
          urgencyLevel: "Standard",
          hrcoName: "—",
          applicantName: null,
          hasPenalty: false,
          penaltyExposure: 0,
          penaltyAmount: null,
          headcount: 1,
          hcFilled: 0,
          hcTotal: 1,
          hcDisplay: "0/1",
          lastActivityAt: null,
          remarks: emp.separationRemarks || emp.remarks || null,
          stageBadge: isPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
          rowCapabilities: {
            canViewDetail: true,
            canApprove: false,
            canUpdateApplicantStatus: true,
            canRequestClosure: !isPendingClosure,
            raw: {},
          },
          totalCount: 1,
        });
      }
    });

    filtered.forEach((v) => {
      const vk = (v.vcode || "").trim().toUpperCase();
      if (vk && pendingClosureVcodes.has(vk)) {
        v.hasPendingClosure = true;
        v.closureRequestStatus = "Pending";
        v.pipelineStatus = "Vacancy - Closure";
        v.stageBadge = "Vacancy - Closure";
      }
    });

    // Expand multi-slot / multi-candidate vacancies to 1 row per approved slot (ADR-002 Invariants 1 & 5, Rule 8, Rule 26 Option A Standard)
    const expanded: VacancyListItem[] = [];
    filtered.forEach((v) => {
      const vk = (v.vcode || "").trim().toUpperCase();
      const cg = (v.cgCode || "").trim().toUpperCase();
      // If any member store of this Roving Coverage Group has an active pipeline candidate,
      // the entire roving slot is in Tab 4 (Pipeline) as combined stores and must not leave an orphaned 0.5 row in Vacancy.
      const isCgInPipeline = Boolean(cg && pipelineCgCodes.has(cg));

      const candidates = v.activeApplicantsList ?? [];
      const physicalSlots = v.slotsList ?? [];
      // Filter out physical slots that are already occupied by active employees
      const unoccupiedPhysicalSlots = physicalSlots.filter((s) => s.slotStatus !== "occupied");
      const filledHc = v.hcFilled != null ? Math.max(0, Math.trunc(v.hcFilled)) : 0;
      const approvedHc = Math.max(1, Math.trunc(v.hcTotal ?? v.headcount ?? 1));
      // Authorized vacant slot count bounds the open slots for this requisition
      const targetSlotsCount = unoccupiedPhysicalSlots.length > 0
        ? unoccupiedPhysicalSlots.length
        : Math.max(1, approvedHc - filledHc);

      if (targetSlotsCount > 1 || candidates.length > 1) {
        for (let i = 0; i < targetSlotsCount; i++) {
          const cand = candidates[i];
          const physicalSlot = unoccupiedPhysicalSlots[i] ?? physicalSlots[i];
          const slotOrd = physicalSlot?.slotOrdinal ?? (i + 1);
          const slotPos = cand?.position || physicalSlot?.position || v.position_title;

          // Slots with candidates in onboarding/pipeline are tracked in Tab 4 (Pipeline).
          // Tab 3 (Vacancy) is strictly reserved for open, unfilled slots requiring recruitment.
          if (!cand && !isCgInPipeline) {
            expanded.push({
              ...v,
              id: `${v.id}-slot-${slotOrd}`,
              parentVacancyId: v.id,
              applicantId: null,
              applicantName: null,
              applicantFirstName: null,
              applicantLastName: null,
              applicantMiddleName: null,
              stageBadge: v.hasPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
              pipelineStatus: v.hasPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
              remarks: "—",
              slotOrdinal: slotOrd,
              position_title: slotPos,
              headcount: 1,
              hcTotal: 1,
              hcFilled: 0,
              hcDisplay: "0/1",
            });
          }
        }
      } else {
        const cand = candidates[0];
        const physicalSlot = unoccupiedPhysicalSlots[0] ?? physicalSlots[0];
        const slotOrd = physicalSlot?.slotOrdinal ?? 1;
        const slotPos = cand?.position || physicalSlot?.position || v.position_title;
        const hasPipelineCandidate = Boolean(
          cand ||
          isCgInPipeline ||
          (vk && pipelineVcodes.has(vk)) ||
          (v.applicantName && v.applicantName.trim() !== "" && v.applicantName.trim() !== "—") ||
          (v.confirmedOnboardCount != null && v.confirmedOnboardCount > 0) ||
          (v.hrProcessingCount != null && v.hrProcessingCount > 0)
        );

        // If this single-slot requisition (or its Roving Coverage Group) already has an onboarding/pipeline candidate,
        // it is tracked in Tab 4 (Pipeline) and must not duplicate into Tab 3 (Vacancy).
        if (!hasPipelineCandidate) {
          expanded.push({
            ...v,
            slotOrdinal: slotOrd,
            position_title: slotPos,
            applicantId: null,
            applicantName: null,
            applicantFirstName: null,
            applicantLastName: null,
            applicantMiddleName: null,
            stageBadge: v.hasPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
            pipelineStatus: v.hasPendingClosure ? "Vacancy - Closure" : "Vacancy - Open",
          });
        }
      }
    });

    return [...expanded, ...synthesized];
  }, [
    vacancyListQuery.data?.data,
    pipelineCandidates,
    activeOccupiedVcodes,
    inactiveEmployees,
    closedVcodesQuery.data,
    pendingClosureVcodesQuery.data,
    storeLookupMap,
    accountId,
    selectedAccount?.name,
  ]);

  const vacantStoreIds = useMemo(() => {
    const set = new Set<string>();
    allVacancies.forEach((v) => {
      if (v.storeId) set.add(v.storeId);
    });
    return set;
  }, [allVacancies]);

  // Filtered lists for the active status sub-tab
  const filteredActiveEmployees = useMemo(() => activeEmployees.filter(filterEmployee), [activeEmployees, filterEmployee]);
  const filteredOnLeaveEmployees = useMemo(() => onLeaveEmployees.filter(filterEmployee), [onLeaveEmployees, filterEmployee]);
  const filteredFloatingEmployees = useMemo(() => floatingEmployees.filter(filterEmployee), [floatingEmployees, filterEmployee]);
  const filteredDeactivationEmployees = useMemo(() => deactivationEmployees.filter(filterEmployee), [deactivationEmployees, filterEmployee]);
  const filteredInactiveEmployees = useMemo(() => inactiveEmployees.filter(filterEmployee), [inactiveEmployees, filterEmployee]);

  const filteredPipelineCandidates = useMemo(() => {
    return pipelineCandidates.filter((cand) => {
      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const name = (cand.applicant_name || "").toLowerCase();
        const vcode = (cand.vcode || "").toLowerCase();
        const store = (cand.store_name || "").toLowerCase();
        const pos = (cand.position || "").toLowerCase();
        const hrco = (cand.hrco_name || "").toLowerCase();
        const status = (cand.status || "").toLowerCase();
        if (!name.includes(q) && !vcode.includes(q) && !store.includes(q) && !pos.includes(q) && !hrco.includes(q) && !status.includes(q)) {
          return false;
        }
      }

      if (areaCityFilter) {
        const storeKey = (cand.store_name || "").toLowerCase().trim();
        const storeInfo = storeLookupMap.get(storeKey);
        if (areaCityFilter.startsWith("area:")) {
          const area = areaCityFilter.replace("area:", "").toLowerCase().trim();
          const storeArea = (storeInfo?.province || "").toLowerCase().trim();
          if (storeArea !== area) return false;
        } else if (areaCityFilter.startsWith("city:")) {
          const city = areaCityFilter.replace("city:", "").toLowerCase().trim();
          const storeCity = (storeInfo?.city || "").toLowerCase().trim();
          if (storeCity !== city) return false;
        }
      }

      return true;
    });
  }, [pipelineCandidates, search, areaCityFilter, storeLookupMap]);

  const consolidatedEmployeeVacancies = useMemo(
    () => consolidateRovingCoverageGroupVacancies(allVacancies),
    [allVacancies]
  );

  const filteredVacancies = useMemo(() => {
    return consolidatedEmployeeVacancies.filter((v) => {
      const stage = resolveVacancyWorkflowStage(v);
      if (vacancySubFilter === "open") {
        if (stage !== "Vacancy - Open" && stage !== "Vacancy - Pipeline" && stage !== "Vacancy - Closure") return false;
      } else if (vacancySubFilter === "pipeline") {
        if (!isHrPipelineWorkflowStage(stage)) return false;
      }

      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const store = (v.storeName || "").toLowerCase();
        const memberStores = (v.assignedStores ?? []).join(" ").toLowerCase();
        const memberVcodes = (v.assignedStoreDetails ?? []).map((d) => d.vcode || "").join(" ").toLowerCase();
        const pos = (v.position_title || "").toLowerCase();
        const vcode = (v.vcode || "").toLowerCase();
        const cgCode = (v.cgCode || "").toLowerCase();
        const applicant = (v.applicantName || "").toLowerCase();
        const remarks = (v.remarks || v.opsRemarks || v.recruitmentRemarks || v.hrRemarks || "").toLowerCase();
        const stageStr = stage.toLowerCase();
        if (
          !store.includes(q) &&
          !memberStores.includes(q) &&
          !memberVcodes.includes(q) &&
          !pos.includes(q) &&
          !vcode.includes(q) &&
          !cgCode.includes(q) &&
          !applicant.includes(q) &&
          !remarks.includes(q) &&
          !stageStr.includes(q)
        ) return false;
      }

      if (areaCityFilter) {
        const storeInfo = v.storeId
          ? storeLookupMap.get(v.storeId)
          : v.storeName
          ? storeLookupMap.get(v.storeName.toLowerCase().trim())
          : null;
        if (areaCityFilter.startsWith("area:")) {
          const area = areaCityFilter.replace("area:", "").toLowerCase().trim();
          const storeArea = (storeInfo?.province || "").toLowerCase().trim();
          if (storeArea !== area) return false;
        } else if (areaCityFilter.startsWith("city:")) {
          const city = areaCityFilter.replace("city:", "").toLowerCase().trim();
          const storeCity = (storeInfo?.city || "").toLowerCase().trim();
          if (storeCity !== city) return false;
        }
      }

      if (assignmentType) {
        const isRoving = Boolean(
          v.employmentType?.toLowerCase().includes("roving") ||
          v.cgCode ||
          v.vcode?.startsWith("CG-")
        );
        if (assignmentType === "roving" && !isRoving) return false;
        if (assignmentType === "stationary" && isRoving) return false;
      }

      return true;
    });
  }, [consolidatedEmployeeVacancies, vacancySubFilter, search, areaCityFilter, assignmentType, storeLookupMap]);

  // Discover stores deployed to active/on-leave employees or open vacancies not yet in storesUnderAccountQuery
  const unmappedStoreNames = useMemo(() => {
    const knownKeys = new Set((storesUnderAccountQuery.data ?? []).map((s) => s.name.toLowerCase().trim()));
    const missing = new Set<string>();
    allEmployees.forEach((emp) => {
      const s = (emp.plantillaStatus || "").toLowerCase();
      const isDeployed =
        (s === "active" && !isDeactivationRecord(emp) && !isFloatingRecord(emp)) ||
        s === "on leave" ||
        s === "on_leave" ||
        s === "on-leave" ||
        isOnLeaveRecord(emp);
      if (!isDeployed) return;
      const name = emp.primaryStoreName?.trim();
      if (name && !knownKeys.has(name.toLowerCase())) {
        missing.add(name);
      }
    });
    allVacancies.forEach((v) => {
      const name = v.storeName?.trim();
      if (name && !knownKeys.has(name.toLowerCase())) {
        missing.add(name);
      }
    });
    return Array.from(missing);
  }, [storesUnderAccountQuery.data, allEmployees, allVacancies]);

  const unmappedStoresQuery = useQuery({
    queryKey: ["plantilla", "unmapped-stores", accountId, unmappedStoreNames.sort().join(",")],
    queryFn: async () => {
      if (!accountId || unmappedStoreNames.length === 0) return [];
      const supabase = createClient();
      const { data, error } = await supabase
        .from("stores")
        .select("id, store_name, vcode, area_city, area_province, province")
        .eq("account_id", accountId)
        .in("store_name", unmappedStoreNames)
        .eq("is_active", true)
        .eq("is_archived", false)
        .limit(50);
      if (error) {
        console.error("[PostgREST Schema Error] unmappedStoresQuery failed:", error);
        return [];
      }
      return (data ?? []).map((s) => ({
        id: s.id as string,
        name: s.store_name as string,
        code: (s.vcode as string | null) ?? null,
        city: (s.area_city as string | null) ?? null,
        province: ((s.area_province ?? s.province) as string | null) ?? null,
      }));
    },
    enabled: Boolean(accountId) && unmappedStoreNames.length > 0,
    staleTime: 60000,
  });

  const effectiveStoreLookupMap = useMemo(() => {
    const map = new Map<string, { id?: string; city: string | null; province: string | null; code: string | null }>();
    const combined = [
      ...(storesUnderAccountQuery.data ?? []),
      ...(unmappedStoresQuery.data ?? []),
    ];
    combined.forEach((s) => {
      const info = { id: s.id, city: s.city, province: s.province, code: s.code };
      map.set(s.name.toLowerCase().trim(), info);
      map.set(s.id, info);
    });
    return map;
  }, [storesUnderAccountQuery.data, unmappedStoresQuery.data]);

  // Store Capacity Table Data (for mainView === "store")
  const storeCapacityRows = useMemo(() => {
    const staffingList = storeStaffingQuery.data?.data ?? [];
    const staffingMap = new Map<string, typeof staffingList[0]>();
    staffingList.forEach((s) => {
      staffingMap.set(s.storeId, s);
    });

    const activeAllocations = storeAllocationsQuery.data ?? [];
    const hasAllocations = activeAllocations.length > 0;

    const storeActiveCountMap = new Map<string, number>();
    const storeOnLeaveCountMap = new Map<string, number>();
    const storeDeploymentTypes = new Map<string, Set<"Roving" | "Stationary">>();
    const recordDeploymentType = (storeKey: string, type: "Roving" | "Stationary") => {
      const types = storeDeploymentTypes.get(storeKey) ?? new Set<"Roving" | "Stationary">();
      types.add(type);
      storeDeploymentTypes.set(storeKey, types);
    };

    // Build map of employee status from allEmployees
    const employeeMap = new Map<string, PlantillaEmployeeListItem>();
    allEmployees.forEach((emp) => {
      if (emp.id) employeeMap.set(emp.id, emp);
      if (emp.employeeNo) employeeMap.set(emp.employeeNo, emp);
    });

    // Track which employees were processed via allocations
    const processedEmployeeKeys = new Set<string>();

    if (hasAllocations) {
      activeAllocations.forEach((alloc) => {
        const emp = (alloc.plantillaId ? employeeMap.get(alloc.plantillaId) : null) ??
          (alloc.employeeNo ? employeeMap.get(alloc.employeeNo) : null);

        const s = (emp?.plantillaStatus || "active").toLowerCase();
        const storeKey = alloc.storeName?.toLowerCase().trim();
        if (!storeKey) return;

        if (emp) {
          processedEmployeeKeys.add(emp.id);
          if (emp.employeeNo) processedEmployeeKeys.add(emp.employeeNo);
        } else if (alloc.employeeNo) {
          processedEmployeeKeys.add(alloc.employeeNo);
        }

        const hc = alloc.filledHc > 0 ? alloc.filledHc : 1;
        const isEmpRoving = Boolean(
          (emp?.assignmentType || "").toLowerCase().includes("roving") ||
          (emp?.coveredStoresCount && emp.coveredStoresCount > 1) ||
          emp?.cgCode ||
          emp?.vcode?.startsWith("CG-")
        );
        recordDeploymentType(storeKey, isEmpRoving ? "Roving" : "Stationary");

        if (s === "active" && (!emp || (!isDeactivationRecord(emp) && !isFloatingRecord(emp) && !isOnLeaveRecord(emp)))) {
          storeActiveCountMap.set(storeKey, (storeActiveCountMap.get(storeKey) ?? 0) + hc);
        } else if (s === "on leave" || s === "on_leave") {
          storeOnLeaveCountMap.set(storeKey, (storeOnLeaveCountMap.get(storeKey) ?? 0) + hc);
        }
      });
    }

    // Fallback: for employees without allocations in employee_store_allocations
    allEmployees.forEach((emp) => {
      if (processedEmployeeKeys.has(emp.id) || (emp.employeeNo && processedEmployeeKeys.has(emp.employeeNo))) {
        return;
      }
      const storeKey = emp.primaryStoreName?.toLowerCase().trim();
      const s = (emp.plantillaStatus || "").toLowerCase();
      if (!storeKey) return;

      const hc = emp.coveredStoresCount > 1 ? (1 / emp.coveredStoresCount) : 1;
      const isEmpRoving = Boolean(
        (emp.assignmentType || "").toLowerCase().includes("roving") ||
        (emp.coveredStoresCount > 1) ||
        emp.cgCode ||
        emp.vcode?.startsWith("CG-")
      );
      recordDeploymentType(storeKey, isEmpRoving ? "Roving" : "Stationary");

      if (s === "active" && !isDeactivationRecord(emp) && !isFloatingRecord(emp) && !isOnLeaveRecord(emp)) {
        storeActiveCountMap.set(storeKey, (storeActiveCountMap.get(storeKey) ?? 0) + hc);
      } else if (s === "on leave" || s === "on_leave") {
        storeOnLeaveCountMap.set(storeKey, (storeOnLeaveCountMap.get(storeKey) ?? 0) + hc);
      }
    });

    const storeVacancyCountMap = new Map<string, number>();
    const seenVacancyIds = new Set<string>();
    allVacancies.forEach((v) => {
      const dedupeKey = (v.id || "").trim();
      if (dedupeKey) {
        if (seenVacancyIds.has(dedupeKey)) return;
        seenVacancyIds.add(dedupeKey);
      }
      const key = (v.storeName || "").toLowerCase().trim();
      if (key) {
        const remainingCapacity = getVacancyRemainingCapacity(v);
        const isRoving = Boolean(
          v.employmentType?.toLowerCase().includes("roving") ||
          v.cgCode ||
          v.vcode?.startsWith("CG-")
        );
        const assignedDetails = v.assignedStoreDetails ?? [];
        const assignedCount = assignedDetails.length || v.assignedStores?.length || 0;
        let rovingShare = 1;
        if (v.slotShare != null) {
          rovingShare = v.slotShare;
        } else if (isRoving && assignedCount > 1) {
          const storeIdx = assignedDetails.findIndex(
            (d) => (d.storeName || "").toLowerCase().trim() === key
          );
          rovingShare = computeAnchorHcShare(storeIdx >= 0 ? storeIdx + 1 : 1, assignedCount);
        }
        recordDeploymentType(key, isRoving ? "Roving" : "Stationary");
        storeVacancyCountMap.set(
          key,
          (storeVacancyCountMap.get(key) ?? 0) + remainingCapacity * rovingShare
        );
      }
    });

    const candidateStoreMap = new Map<
      string,
      {
        id: string;
        name: string;
        code: string | null;
        city: string | null;
        province: string | null;
        isActive?: boolean;
        isArchived?: boolean;
      }
    >();

    (storesUnderAccountQuery.data ?? []).forEach((st) => {
      candidateStoreMap.set(st.name.toLowerCase().trim(), {
        id: st.id,
        name: st.name,
        code: st.code,
        city: st.city,
        province: st.province,
        isActive: st.isActive,
        isArchived: st.isArchived,
      });
    });

    (unmappedStoresQuery.data ?? []).forEach((st) => {
      const key = st.name.toLowerCase().trim();
      if (!candidateStoreMap.has(key)) {
        candidateStoreMap.set(key, {
          id: st.id,
          name: st.name,
          code: st.code,
          city: st.city,
          province: st.province,
          isActive: true,
          isArchived: false,
        });
      }
    });

    // Ensure all stores with active allocations (for currently deployed employees only) are in candidateStoreMap
    activeAllocations.forEach((alloc) => {
      const emp =
        (alloc.plantillaId ? employeeMap.get(alloc.plantillaId) : null) ??
        (alloc.employeeNo ? employeeMap.get(alloc.employeeNo) : null);
      if (emp) {
        const s = (emp.plantillaStatus || "").toLowerCase();
        const isDeployed =
          (s === "active" && !isDeactivationRecord(emp) && !isFloatingRecord(emp)) ||
          s === "on leave" ||
          s === "on_leave" ||
          s === "on-leave" ||
          isOnLeaveRecord(emp);
        if (!isDeployed) return;
      }

      const rawName = alloc.storeName?.trim();
      if (rawName) {
        const key = rawName.toLowerCase();
        if (candidateStoreMap.has(key)) {
          const entry = candidateStoreMap.get(key)!;
          if (!entry.code && alloc.vcode) {
            entry.code = alloc.vcode;
          }
        } else {
          const info = effectiveStoreLookupMap.get(key);
          candidateStoreMap.set(key, {
            id: alloc.storeId || info?.id || `alloc-${key}`,
            name: rawName,
            code: alloc.vcode || info?.code || null,
            city: info?.city || null,
            province: info?.province || null,
            isActive: true,
            isArchived: false,
          });
        }
      }
    });

    allEmployees.forEach((emp) => {
      const s = (emp.plantillaStatus || "").toLowerCase();
      const isDeployed =
        (s === "active" && !isDeactivationRecord(emp) && !isFloatingRecord(emp)) ||
        s === "on leave" ||
        s === "on_leave" ||
        s === "on-leave" ||
        isOnLeaveRecord(emp);
      if (!isDeployed) return;

      const rawName = emp.primaryStoreName?.trim();
      if (rawName) {
        const key = rawName.toLowerCase();
        if (candidateStoreMap.has(key)) {
          const entry = candidateStoreMap.get(key)!;
          if (!entry.code && emp.vcode) {
            entry.code = emp.vcode;
          }
        } else {
          const info = effectiveStoreLookupMap.get(key);
          candidateStoreMap.set(key, {
            id: info?.id || `temp-emp-${key}`,
            name: rawName,
            code: emp.vcode || info?.code || null,
            city: info?.city || null,
            province: info?.province || null,
            isActive: true,
            isArchived: false,
          });
        }
      }
    });

    allVacancies.forEach((v) => {
      const rawName = v.storeName?.trim();
      if (rawName) {
        const key = rawName.toLowerCase();
        if (candidateStoreMap.has(key)) {
          const entry = candidateStoreMap.get(key)!;
          if (!entry.code && v.vcode) {
            entry.code = v.vcode;
          }
        } else {
          const info = effectiveStoreLookupMap.get(key);
          candidateStoreMap.set(key, {
            id: v.storeId || info?.id || `temp-vac-${key}`,
            name: rawName,
            code: v.vcode || info?.code || null,
            city: info?.city || null,
            province: info?.province || null,
            isActive: true,
            isArchived: false,
          });
        }
      }
    });

    // Map pipeline candidate counts by store branch name
    const storePipelineCountMap = new Map<string, number>();
    pipelineCandidates.forEach((cand) => {
      const rawStore = cand.store_name?.trim();
      if (rawStore) {
        rawStore
          .replace(/\s*\(Roving\)/i, "")
          .replace(/\s*\[Roving\]/i, "")
          .replace(/\s*\(For Requirements\)/i, "")
          .replace(/\s*\(Onboarded\)/i, "")
          .split("•")
          .forEach((part) => {
            const clean = part.toLowerCase().trim();
            if (clean) {
              storePipelineCountMap.set(clean, (storePipelineCountMap.get(clean) ?? 0) + 1);
            }
          });
      }
    });

    const rows: StoreCapacityRow[] = [];

    candidateStoreMap.forEach((storeObj, storeKey) => {
      const isArchivedStore = Boolean(storeObj.isArchived);

      // Archived stores are hidden in UI forever
      if (isArchivedStore) return;

      const rawActive = storeActiveCountMap.get(storeKey) ?? 0;
      const rawOnLeave = storeOnLeaveCountMap.get(storeKey) ?? 0;
      const rawVacancy = storeVacancyCountMap.get(storeKey) ?? 0;
      const rawPipeline = storePipelineCountMap.get(storeKey) ?? 0;

      const slotCounts = storeSlotCountsQuery.data?.get(storeObj.id);
      const isRovingStore = storeDeploymentTypes.get(storeKey)?.has("Roving") ?? false;

      const activeDeployed = Math.round(rawActive * 100) / 100;
      const onLeave = Math.round(rawOnLeave * 100) / 100;
      const openVacancy =
        !isRovingStore && rawVacancy === 0 && (slotCounts?.open ?? 0) > 0
          ? (slotCounts?.open ?? 0)
          : Math.round(rawVacancy * 100) / 100;
      const pipelineCount = Math.round(rawPipeline * 100) / 100;

      // ADR-001 & Rule #30: Required headcount = occupied (activeDeployed + onLeave) + open (openVacancy) + pipeline (pipelineCount)
      const derivedRequired = Math.round((activeDeployed + onLeave + openVacancy + pipelineCount) * 100) / 100;
      const staffing = staffingMap.get(storeObj.id);
      const baseRequired = derivedRequired > 0
        ? derivedRequired
        : (staffing?.requiredHeadcount ?? derivedRequired);
      const plantillaRequired =
        !isRovingStore && (slotCounts?.total ?? 0) > baseRequired
          ? (slotCounts?.total ?? baseRequired)
          : baseRequired;

      const totalFilledOrOnLeave = activeDeployed + onLeave;
      let statusBadge: StoreFulfillmentStatus;
      if (isArchivedStore) {
        statusBadge = "Archived";
      } else if (totalFilledOrOnLeave >= plantillaRequired - 0.01 && openVacancy === 0 && pipelineCount === 0 && plantillaRequired > 0) {
        statusBadge = "100% Fulfilled";
      } else if (pipelineCount > 0 && (totalFilledOrOnLeave + pipelineCount) >= plantillaRequired - 0.01) {
        statusBadge = "In Pipeline";
      } else {
        statusBadge = "Understaffed";
      }

      const isFulfilled = statusBadge === "100% Fulfilled";

      rows.push({
        id: storeObj.id,
        storeBranch: storeObj.name,
        code: storeObj.code,
        city: storeObj.city,
        province: storeObj.province,
        plantillaRequired,
        activeDeployed,
        onLeave,
        openVacancy,
        pipelineCount,
        isFulfilled,
        statusBadge,
        isArchived: isArchivedStore,
        deploymentTypes: Array.from(storeDeploymentTypes.get(storeKey) ?? ["Stationary"]),
      });
    });

    return rows.sort((a, b) => a.storeBranch.localeCompare(b.storeBranch));
  }, [
    storeStaffingQuery.data?.data,
    storeAllocationsQuery.data,
    storesUnderAccountQuery.data,
    unmappedStoresQuery.data,
    effectiveStoreLookupMap,
    allEmployees,
    allVacancies,
    storeSlotCountsQuery.data,
    pipelineCandidates,
  ]);

  const filteredStoreCapacityRows = useMemo(() => {
    return storeCapacityRows.filter((st) => {
      if (search.trim()) {
        const q = search.toLowerCase().trim();
        const branch = st.storeBranch.toLowerCase();
        const code = (st.code || "").toLowerCase();
        const city = (st.city || "").toLowerCase();
        const province = (st.province || "").toLowerCase();
        if (!branch.includes(q) && !code.includes(q) && !city.includes(q) && !province.includes(q)) {
          return false;
        }
      }

      if (areaCityFilter) {
        if (areaCityFilter.startsWith("area:")) {
          const area = areaCityFilter.replace("area:", "").toLowerCase().trim();
          const storeArea = (st.province || "").toLowerCase().trim();
          if (storeArea !== area) return false;
        } else if (areaCityFilter.startsWith("city:")) {
          const city = areaCityFilter.replace("city:", "").toLowerCase().trim();
          const storeCity = (st.city || "").toLowerCase().trim();
          if (storeCity !== city) return false;
        }
      }

      if (assignmentType) {
        const isRoving = st.deploymentTypes.includes("Roving");
        const isStationary = st.deploymentTypes.includes("Stationary");
        if (assignmentType === "roving" && !isRoving) return false;
        if (assignmentType === "stationary" && !isStationary) return false;
      }

      return true;
    });
  }, [storeCapacityRows, search, areaCityFilter, assignmentType]);

  // Auto-open store capacity details modal when storeId or vcode specified in URL (e.g. from Global Search)
  const urlStoreId = searchParams.get("storeId");
  const urlVCode = searchParams.get("vcode");
  const hasAutoOpenedStoreRef = useRef<string | null>(null);

  useEffect(() => {
    if (!urlStoreId && !urlVCode) return;
    if (selectedStoreCapacity) return;
    if (storeCapacityRows.length === 0) return;

    const targetKey = `${urlStoreId ?? ""}:${urlVCode ?? ""}`;
    if (hasAutoOpenedStoreRef.current === targetKey) return;

    const matchedStore = storeCapacityRows.find(
      (sc) =>
        (urlStoreId && (sc.id === urlStoreId || sc.id?.toLowerCase() === urlStoreId.toLowerCase())) ||
        (urlVCode && sc.code?.toLowerCase() === urlVCode.toLowerCase()) ||
        (urlStoreId && sc.code?.toLowerCase() === urlStoreId.toLowerCase())
    );

    if (matchedStore) {
      hasAutoOpenedStoreRef.current = targetKey;
      const timer = setTimeout(() => {
        setSelectedStoreCapacity(matchedStore);
      }, 0);
      return () => clearTimeout(timer);
    }
  }, [urlStoreId, urlVCode, storeCapacityRows, selectedStoreCapacity]);

  const storesWithAvailableSlots = useMemo<StoreWithAvailableSlots[]>(() => {
    const rawStores = storesUnderAccountQuery.data ?? [];
    const capacityMap = new Map<string, StoreCapacityRow>();
    storeCapacityRows.forEach((sc) => {
      capacityMap.set(sc.id, sc);
      capacityMap.set(sc.storeBranch.toLowerCase().trim(), sc);
    });

    const vacancySlotMap = new Map<string, { remaining: number; total: number }>();
    allVacancies.forEach((v) => {
      const remaining = getVacancyRemainingCapacity(v);
      const total = v.hcTotal ?? v.headcount ?? 1;
      if (v.storeId) {
        const curr = vacancySlotMap.get(v.storeId) ?? { remaining: 0, total: 0 };
        vacancySlotMap.set(v.storeId, {
          remaining: curr.remaining + remaining,
          total: curr.total + total,
        });
      }
      if (v.storeName) {
        const k = v.storeName.toLowerCase().trim();
        const curr = vacancySlotMap.get(k) ?? { remaining: 0, total: 0 };
        vacancySlotMap.set(k, {
          remaining: curr.remaining + remaining,
          total: curr.total + total,
        });
      }
    });

    const cgStoreIds = new Set(coverageGroupStoresQuery.data ?? []);
    const activeAllocations = storeAllocationsQuery.data ?? [];
    const fractionalRovingStoreMap = new Set<string>();

    activeAllocations.forEach((a) => {
      if (a.filledHc > 0 && a.filledHc < 1.0) {
        if (a.storeId) fractionalRovingStoreMap.add(a.storeId);
        if (a.storeName) fractionalRovingStoreMap.add(a.storeName.toLowerCase().trim());
      }
    });

    // Group open Roving Coverage Groups from allVacancies so they appear as 1 combined option
    const cgOptionMap = new Map<string, {
      id: string;
      name: string;
      city: string | null;
      province: string | null;
      code: string | null;
      hcFilled: number;
      hcTotal: number;
      openSlots: number;
      isRovingBlocked: boolean;
      rovingConflictReason: string | null;
      coverageGroupId: string;
      isCoverageGroup: boolean;
    }>();

    allVacancies.forEach((v) => {
      const isRoving = Boolean(
        v.employmentType?.toLowerCase() === "roving" ||
        v.cgCode ||
        v.vcode?.startsWith("CG-")
      );
      const cgLabel = v.cgCode || (v.vcode?.startsWith("CG-") ? v.vcode : null);
      if (!isRoving || !cgLabel) return;
      if (v.applicantName) return;

      const existing = cgOptionMap.get(cgLabel);
      if (existing) {
        existing.openSlots += 1;
        existing.hcTotal += 1;
        return;
      }

      const storeNames = v.assignedStoreDetails?.map((s) => s.storeName).filter(Boolean)
        ?? v.assignedStores?.filter(Boolean)
        ?? [v.storeName];
      const uniqueNames = Array.from(new Set(storeNames));
      cgOptionMap.set(cgLabel, {
        id: `cg:${cgLabel}`,
        name: `${cgLabel} • ${uniqueNames.join(", ")} (Roving • ${uniqueNames.length} stores)`,
        city: null,
        province: null,
        code: cgLabel,
        hcFilled: 0,
        hcTotal: 1,
        openSlots: 1,
        isRovingBlocked: false,
        rovingConflictReason: null,
        coverageGroupId: cgLabel,
        isCoverageGroup: true,
      });
    });

    const stationaryStores = rawStores
      .map((st) => {
        const vac = vacancySlotMap.get(st.id) || vacancySlotMap.get(st.name.toLowerCase().trim());

        const openSlots = vac ? vac.remaining : 0;
        const hcTotal = vac ? vac.total : 1;
        const hcFilled = Math.max(0, hcTotal - openSlots);

        const isCgCode = Boolean(st.code?.toUpperCase().startsWith("CG-"));
        const isInCoverageGroup = cgStoreIds.has(st.id) || cgStoreIds.has(st.name.toLowerCase().trim());
        const hasFractionalAlloc = fractionalRovingStoreMap.has(st.id) || fractionalRovingStoreMap.has(st.name.toLowerCase().trim()) || (hcFilled > 0 && hcFilled < 1.0);

        const isRovingBlocked = isCgCode || isInCoverageGroup || hasFractionalAlloc;
        const rovingConflictReason = isRovingBlocked
          ? `Roving Route • Exceeds capacity if stationary`
          : null;

        return {
          id: st.id,
          name: st.name,
          city: st.city,
          province: st.province,
          code: st.code,
          hcFilled,
          hcTotal,
          openSlots,
          isRovingBlocked,
          rovingConflictReason,
        };
      })
      .filter((st) => st.openSlots > 0);

    return [...stationaryStores, ...Array.from(cgOptionMap.values())];
  }, [storesUnderAccountQuery.data, storeCapacityRows, allVacancies, coverageGroupStoresQuery.data, storeAllocationsQuery.data]);

  // Derived counts for KPI cards and badges
  const summaryData = summaryQuery.data;
  const activeCount = activeEmployees.length;
  const onLeaveCount = onLeaveEmployees.length;
  const floatingCount = floatingEmployees.length;
  const deactivationCount = deactivationEmployees.length;
  const inactiveCount = inactiveEmployees.length;
  const vacancyHcSum = useMemo(() => {
    if (allVacancies.length === 0) return 0;
    const sum = allVacancies.reduce((acc, v) => {
      const isRoving = Boolean(
        v.employmentType?.toLowerCase() === "roving" ||
        v.cgCode ||
        v.vcode?.startsWith("CG-")
      );
      const assignedCount = v.assignedStoreDetails?.length || v.assignedStores?.length || 0;
      const share = isRoving && assignedCount > 1
        ? 1.0 / assignedCount
        : (v.slotShare ?? 1);
      return acc + share;
    }, 0);
    return Math.round(sum * 100) / 100;
  }, [allVacancies]);

  const vacancyCount = allVacancies.length > 0 ? vacancyHcSum : (summaryData?.vacant ?? 0);
  const pipelineCount = pipelineCandidates.length;

  // Active view pagination
  const currentTabRows =
    statusTab === "active"
      ? filteredActiveEmployees
      : statusTab === "on_leave"
      ? filteredOnLeaveEmployees
      : statusTab === "vacancy"
      ? filteredVacancies
      : statusTab === "pipeline"
      ? filteredPipelineCandidates
      : statusTab === "floating"
      ? filteredFloatingEmployees
      : statusTab === "deactivation"
      ? filteredDeactivationEmployees
      : filteredInactiveEmployees;

  const currentTotalCount =
    mainView === "store" ? filteredStoreCapacityRows.length : currentTabRows.length;

  const paginatedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return currentTabRows.slice(start, start + pageSize);
  }, [currentTabRows, page, pageSize]);

  const paginatedStoreRows = useMemo(() => {
    const start = (storePage - 1) * storePageSize;
    return filteredStoreCapacityRows.slice(start, start + storePageSize);
  }, [filteredStoreCapacityRows, storePage, storePageSize]);

  const hasActiveFilters = Boolean(
    search.trim() ||
    areaCityFilter ||
    assignmentType ||
    (mainView === "store" && storeStatusFilter !== "active")
  );

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  function getAccountSummary(accId: string) {
    if (accountMetricsQuery.data?.has(accId)) {
      return accountMetricsQuery.data.get(accId)!;
    }
    return { required: 0, actual: 0, hrProcess: 0, vacant: 0, fillRate: 0, leave: 0 };
  }

  function handleSwitchView(mode: PlantillaViewMode) {
    const params = new URLSearchParams(searchParams.toString());
    if (mode === "store") {
      params.delete("view");
      params.delete("tab");
    } else {
      params.set("view", mode);
    }
    router.push(`${pathname}?${params.toString()}`);
  }

  function handleSelectAccount(accId: string) {
    const acc = allowedAccountsQuery.data?.find((a) => a.id === accId);
    if (acc?.isPoolAccount || acc?.name.trim().toLowerCase() === "moses hq") {
      handleSwitchView("moses_pool");
      return;
    }

    setSearch("");
    setAreaCityFilter("");
    setAssignmentType("");
    setInternalStatusTab("active");
    setPage(1);
    setStorePage(1);
    setSelectorGroupId("");
    setAccountSearch("");

    const params = new URLSearchParams(searchParams.toString());
    params.set("accountId", accId);
    params.delete("view");
    params.delete("status");
    router.push(`${pathname}?${params.toString()}`);
  }

  function handleBackToSelection() {
    setSearch("");
    setAreaCityFilter("");
    setAssignmentType("");
    setInternalStatusTab("active");
    setPage(1);
    setStorePage(1);

    const params = new URLSearchParams(searchParams.toString());
    params.delete("accountId");
    params.delete("status");
    router.push(`${pathname}?${params.toString()}`);
  }

  function handleResetFilters() {
    setSearch("");
    setAreaCityFilter("");
    setAssignmentType("");
    setStoreStatusFilter("active");
    setPage(1);
    setStorePage(1);
  }

  // -------------------------------------------------------------------------
  // Workspace Guard & Module View Modes
  // -------------------------------------------------------------------------

  if (!currentUser) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <DataState
          kind="loading"
          title="Loading User Workspace"
          description="Resolving your authorization profile and scopes..."
        />
      </div>
    );
  }

  if (viewMode === "moses_pool") {
    return (
      <div className="flex h-full min-h-[calc(100vh-7rem)] flex-col gap-5 text-text-primary">
        <AdminPageHeader
          categoryTag="Admin panel"
          moduleName="Plantilla"
          title={
            <nav className="flex items-center gap-1.5 text-xs" aria-label="Breadcrumb">
              <button
                type="button"
                onClick={() => handleSwitchView("store")}
                className="inline-flex items-center gap-1 font-medium text-text-secondary hover:text-brand-600 transition-colors cursor-pointer"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>Plantilla Directory</span>
              </button>
              <span className="text-text-muted/60">/</span>
              <span className="text-sm font-semibold text-text-primary leading-tight">
                MOSES HQ Pool Management
              </span>
            </nav>
          }
          subtitle="Tracking, filtering, and managing non-plantilla pooled personnel (Relievers, Commandos, Seasonals)."
          icon={Users}
        />
        <MosesHqPoolView />
      </div>
    );
  }

  if (viewMode === "analytics") {
    return (
      <div className="flex h-full min-h-[calc(100vh-7rem)] flex-col gap-5 text-text-primary">
        <AdminPageHeader
          categoryTag="Admin panel"
          moduleName="Plantilla"
          title={
            <nav className="flex items-center gap-1.5 text-xs" aria-label="Breadcrumb">
              <button
                type="button"
                onClick={() => handleSwitchView("store")}
                className="inline-flex items-center gap-1 font-medium text-text-secondary hover:text-brand-600 transition-colors cursor-pointer"
              >
                <ArrowLeft className="h-3 w-3" />
                <span>Plantilla Directory</span>
              </button>
              <span className="text-text-muted/60">/</span>
              <span className="text-sm font-semibold text-text-primary leading-tight">
                Workforce Analytics Dashboard
              </span>
            </nav>
          }
          subtitle="7-Tab executive workforce analytics: Overview, Deployment, Coverage, Conversion, Slots, Health, Executive."
          icon={BarChart3}
        />
        <WorkforceAnalyticsView />
      </div>
    );
  }

  const selectedAccountName = allowedAccountsQuery.data?.find((a) => a.id === accountId)?.name ?? "Account";
  const showBackToSelection =
    hasAllScope || (allowedAccountsQuery.data && allowedAccountsQuery.data.length > 1);

  return (
    <div className="flex min-h-0 flex-col gap-2 text-text-primary lg:h-[calc(100vh-5.5rem)] lg:overflow-hidden">
      {!accountId ? (
        <div className="flex flex-col gap-5 overflow-y-auto">
          <PlantillaAccountSelection
            allowedAccounts={allowedAccountsQuery.data ?? []}
            isLoading={allowedAccountsQuery.isLoading}
            isError={allowedAccountsQuery.isError}
            onRetry={() => {
              allowedAccountsQuery.refetch();
              accountMetricsQuery.refetch();
            }}
            accountSearch={accountSearch}
            onAccountSearchChange={setAccountSearch}
            uniqueGroups={uniqueGroups}
            effectiveSelectorGroupId={effectiveSelectorGroupId}
            onSelectorGroupIdChange={setSelectorGroupId}
            hasAllScope={hasAllScope}
            getAccountSummary={getAccountSummary}
            onSelectAccount={handleSelectAccount}
            activeMenuAccountId={activeMenuAccountId}
            setActiveMenuAccountId={setActiveMenuAccountId}
            onAbsorbClick={(acc) => setAbsorbModalAccount(acc)}
            onArchiveClick={(acc) => setArchiveModalAccount(acc)}
            canTransferGroup={isHeadOrSuperAdmin(userRole)}
            onTransferGroupClick={(acc) => setTransferGroupModalAccount(acc)}
            canManagePositions={isHeadOrSuperAdmin(userRole) || isDataTeam(currentUser)}
            onManagePositionsClick={(acc) => setPositionManagerAccount(acc)}
            canAddAccount={isHeadOrSuperAdmin(userRole)}
            onAddAccountClick={() => setIsAddAccountOpen(true)}
          />
        </div>
      ) : !isAccountAuthorized ? (
        <div className="flex flex-col items-center justify-center gap-4 p-8">
          <DataState
            kind="access_denied"
            title="Access Denied"
            description="You do not have permission to access this account or its plantilla records."
          />
          {showBackToSelection && (
            <button
              type="button"
              onClick={handleBackToSelection}
              className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary hover:bg-surface-hover transition cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Return to Accounts</span>
            </button>
          )}
        </div>
      ) : (
        <>
          {/* 1. Header & Context Action Bar (Compact) */}
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 pb-1">
            <nav className="flex items-center gap-1.5 text-xs" aria-label="Breadcrumb">
              {showBackToSelection ? (
                <button
                  type="button"
                  onClick={handleBackToSelection}
                  className="inline-flex items-center gap-1 font-medium text-text-secondary hover:text-brand-600 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="h-3 w-3" />
                  <span>Accounts</span>
                </button>
              ) : (
                <span className="text-text-muted">Accounts</span>
              )}
              <span className="text-text-muted/60">/</span>
              <span className="text-sm font-semibold text-text-primary leading-tight truncate">
                {formatAccountName(selectedAccountName)}
              </span>
            </nav>
            <div className="flex flex-wrap items-center gap-2">
                  {/* Main View Segmented Toggle: [ Employee View | Store View ] */}
                  <div className="flex h-8 items-center rounded-lg border border-border-default bg-surface-muted p-0.5 shadow-2xs">
                    <button
                      type="button"
                      onClick={() => {
                        setMainView("employee");
                        setPage(1);
                      }}
                      className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                        mainView === "employee"
                          ? "bg-surface-base text-text-primary shadow-xs"
                          : "text-text-muted hover:text-text-primary"
                      }`}
                    >
                      <Users className="h-3.5 w-3.5" />
                      <span>Employee View</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMainView("store");
                        setStorePage(1);
                      }}
                      className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                        mainView === "store"
                          ? "bg-surface-base text-text-primary shadow-xs"
                          : "text-text-muted hover:text-text-primary"
                      }`}
                    >
                      <Building2 className="h-3.5 w-3.5" />
                      <span>Store View</span>
                    </button>
                  </div>

                  {/* Export Data Dropdown (Employee View) */}
                  {mainView === "employee" && (
                    <div className="relative">
                      <button
                        type="button"
                        disabled={isExporting}
                        onClick={() => setIsExportMenuOpen((prev) => !prev)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer disabled:opacity-60"
                      >
                        {isExporting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>{isExporting ? "Exporting..." : "Export Data"}</span>
                        <ChevronDown className="h-3 w-3 text-text-muted" />
                      </button>
                      {isExportMenuOpen && (
                        <div className="absolute right-0 z-30 mt-1 w-48 rounded-lg border border-border-default bg-surface-base py-1 shadow-lg">
                          <button
                            type="button"
                            onClick={() => handlePlantillaExport("current_tab")}
                            className="flex w-full items-center px-3 py-1.5 text-left text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                          >
                            Export Current Tab
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePlantillaExport("all_statuses")}
                            className="flex w-full items-center px-3 py-1.5 text-left text-xs font-medium text-text-primary hover:bg-surface-hover cursor-pointer"
                          >
                            Export All (5 Tabs)
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Primary button: + Request Roving HC (existing stores) */}
                  {canRequestAdjustment && (
                    <button
                      type="button"
                      onClick={() => setRequestHeadcountConfig({ mode: "roving_existing" })}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer"
                      title="Request a roving headcount across 2–20 existing stores (use Store View -> Request HC for stationary)"
                    >
                      <Plus className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                      <span>Request Roving HC</span>
                    </button>
                  )}

                  {/* Independent button: + Request New Store (Stationary or Roving Multi-Door) */}
                  {canRequestNewStore && (
                    <button
                      type="button"
                      onClick={() => setIsNewStoreModalOpen(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer"
                      title="Register a new opening store (Stationary or Roving multi-door)"
                    >
                      <Store className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                      <span>Request New Store</span>
                    </button>
                  )}

                  {/* Action button: Create Coverage Group */}
                  {(isHeadOrSuperAdmin(userRole) || isDataTeam(currentUser) || isOpsAmendmentRole(userRole)) && (
                    <button
                      type="button"
                      onClick={() => setIsCreateCoverageGroupOpen(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer"
                      title="Create a roving coverage group cluster for this account"
                    >
                      <Users2 className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                      <span>+ Coverage Group</span>
                    </button>
                  )}

                  {/* Action button: Absorb Employees */}
                  <button
                    type="button"
                    onClick={() =>
                      setAbsorbModalAccount({
                        id: accountId,
                        name: selectedAccountName,
                      })
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer"
                    title="Absorb and reassign employees to another billing account"
                  >
                    <ArrowRightLeft className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                    <span>Absorb Employees</span>
                  </button>

                  {/* Action button: Positions (Data Team) */}
                  {(isHeadOrSuperAdmin(userRole) || isDataTeam(currentUser)) && (
                    <button
                      type="button"
                      onClick={() =>
                        setPositionManagerAccount({
                          id: accountId,
                          name: selectedAccountName,
                        })
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border-default bg-surface-base px-3 py-1.5 text-xs font-semibold text-text-primary shadow-2xs hover:bg-surface-hover hover:border-border-strong transition cursor-pointer"
                      title="Manage job roles assigned to this account"
                    >
                      <Briefcase className="w-3.5 h-3.5 shrink-0 text-brand-600" />
                      <span>Positions</span>
                    </button>
                  )}
                </div>
          </div>

          {/* 2. Filter Bar & Data Views Container */}
          <div className="flex flex-1 min-h-0 flex-col gap-2">
            <PlantillaFilterToolbar
              mainView={mainView}
              statusTab={statusTab}
              onSelectStatusTab={handleSelectStatusTab}
              activeCount={activeCount}
              onLeaveCount={onLeaveCount}
              vacancyCount={vacancyCount}
              pipelineCount={pipelineCount}
              floatingCount={floatingCount}
              deactivationCount={deactivationCount}
              inactiveCount={inactiveCount}
              displayView={displayView}
              onSetDisplayView={handleSetDisplayView}
              search={search}
              onSearchChange={(val) => {
                setSearch(val);
                setPage(1);
              }}
              areaCityFilter={areaCityFilter}
              onAreaCityFilterChange={(val) => {
                setAreaCityFilter(val);
                setPage(1);
              }}
              hierarchicalAreaOptions={hierarchicalAreaOptions}
              assignmentType={assignmentType}
              onAssignmentTypeChange={(val) => {
                setAssignmentType(val);
                setPage(1);
                setStorePage(1);
              }}
              hasActiveFilters={hasActiveFilters}
              onResetFilters={handleResetFilters}
            />

            {/* 3. Main Data Area: Employee 5 Tabs View OR Store Capacity Table */}
            <div className="flex-1 min-h-0 flex flex-col">
              {employeeQuery.isLoading ? (
                <TablePageSkeleton rows={8} />
              ) : employeeQuery.isError ? (
                <div className="rounded-xl border border-border-default bg-surface-base p-8">
                  <DataState
                    kind="error"
                    title="Fetch Failed"
                    description={employeeQuery.error instanceof Error ? employeeQuery.error.message : "The plantilla query failed."}
                    onRetry={() => employeeQuery.refetch()}
                  />
                </div>
              ) : mainView === "store" ? (
                /* Store View: Store Capacity Table */
                filteredStoreCapacityRows.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="stores"
                  />
                ) : (
                  <StoreCapacityTable
                    rows={paginatedStoreRows}
                    totalRows={filteredStoreCapacityRows}
                    canRequestHeadcount={canRequestAdjustment}
                    canRequestReactivation={canRequestReactivation}
                    onRequestHeadcount={(store) =>
                      setRequestHeadcountConfig({ mode: "stationary_locked", store })
                    }
                    onRequestReactivate={setReactivateStoreTarget}
                    onWithdrawReactivate={(store, requestId) =>
                      setWithdrawReactivateTarget({ store, requestId })
                    }
                    pendingReactivationsMap={pendingReactivationsMap}
                    onSelectStore={setSelectedStoreCapacity}
                  />
                )
              ) : statusTab === "active" ? (
                /* Tab 1: Active */
                filteredActiveEmployees.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="active employees"
                  />
                ) : displayView === "table" ? (
                  <EmployeeActiveTable
                    rows={paginatedRows as PlantillaEmployeeListItem[]}
                    onRowClick={handleNavigateToEmployee}
                    storeLookupMap={storeLookupMap}
                    onUpdateStatus={(emp) => {
                      setUpdateStatusTargetEmployee({
                        id: emp.id,
                        displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                        employeeNo: emp.employeeNo,
                        currentStatus: emp.plantillaStatus || "Active",
                      });
                    }}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {(paginatedRows as PlantillaEmployeeListItem[]).map((row) => (
                        <EmployeeCard
                          key={row.id}
                          row={row}
                          onSelect={() => handleNavigateToEmployee(row.id)}
                          onUpdateStatus={() => {
                            setUpdateStatusTargetEmployee({
                              id: row.id,
                              displayName: formatPersonName(row.firstName, row.lastName, null, row.fullName) || row.employeeNo,
                              employeeNo: row.employeeNo,
                              currentStatus: row.plantillaStatus || "Active",
                            });
                          }}
                          storeLookupMap={storeLookupMap}
                        />
                      ))}
                    </div>
                  </div>
                )
              ) : statusTab === "on_leave" ? (
                /* Tab 2: On-Leave */
                filteredOnLeaveEmployees.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="on-leave employees"
                  />
                ) : displayView === "table" ? (
                  <EmployeeOnLeaveTable
                    rows={paginatedRows as PlantillaEmployeeListItem[]}
                    activeCoverageMap={activeCoverageMap}
                    onRowClick={handleNavigateToEmployee}
                    storeLookupMap={storeLookupMap}
                    onAssignReliever={(emp) => {
                      const storeInfo = emp.primaryStoreName ? storeLookupMap.get(emp.primaryStoreName.toLowerCase().trim()) : null;
                      setRelieverTargetEmployee({
                        id: emp.id,
                        displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                        employeeNo: emp.employeeNo,
                        storeId: storeInfo?.id ?? null,
                        storeName: emp.primaryStoreName,
                      });
                    }}
                    onReturnToActive={(emp, reliever) => {
                      setReturnToActiveTarget({
                        employee: {
                          id: emp.id,
                          displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                          employeeNo: emp.employeeNo,
                          storeName: emp.primaryStoreName,
                        },
                        reliever: reliever
                          ? {
                              id: reliever.employeeId,
                              name: reliever.employeeName,
                              employeeNumber: reliever.employeeNumber,
                            }
                          : null,
                      });
                    }}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {(paginatedRows as PlantillaEmployeeListItem[]).map((row) => (
                        <EmployeeOnLeaveCard
                          key={row.id}
                          row={row}
                          coverageItem={activeCoverageMap.get(row.id)}
                          onSelect={() => handleNavigateToEmployee(row.id)}
                          storeLookupMap={storeLookupMap}
                          onAssignReliever={(emp) => {
                            const storeInfo = emp.primaryStoreName ? storeLookupMap.get(emp.primaryStoreName.toLowerCase().trim()) : null;
                            setRelieverTargetEmployee({
                              id: emp.id,
                              displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                              employeeNo: emp.employeeNo,
                              storeId: storeInfo?.id ?? null,
                              storeName: emp.primaryStoreName,
                            });
                          }}
                          onReturnToActive={(emp, reliever) => {
                            setReturnToActiveTarget({
                              employee: {
                                id: emp.id,
                                displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                                employeeNo: emp.employeeNo,
                                storeName: emp.primaryStoreName,
                              },
                              reliever: reliever
                                ? {
                                    id: reliever.employeeId,
                                    name: reliever.employeeName,
                                    employeeNumber: reliever.employeeNumber,
                                  }
                                : null,
                            });
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )
              ) : statusTab === "vacancy" ? (
                /* Tab 3: Vacancy */
                filteredVacancies.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="vacancies"
                  />
                ) : displayView === "table" ? (
                  <StoreVacancyTable
                    rows={paginatedRows as VacancyListItem[]}
                    onSelectVacancy={(v) => setSelectedVacancyId(v.parentVacancyId || v.id.replace(/-slot-\d+$/, ""))}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <VacancyCardList
                      rows={paginatedRows as VacancyListItem[]}
                      status="open"
                      footerBadgeText="Vacancy - Open"
                      onSelect={(v) => setSelectedVacancyId(v.parentVacancyId || v.id.replace(/-slot-\d+$/, ""))}
                      onAddApplicant={(row) => {
                        setAddApplicantTarget({
                          vcode: row.vcode,
                          positionTitle: row.position_title,
                          storeName: row.storeName,
                          accountName: row.accountName,
                          groupName: row.groupName,
                          hrcoName: row.hrcoName,
                          vacancyId: row.parentVacancyId || row.id.replace(/-slot-\d+$/, ""),
                        });
                      }}
                    />
                  </div>
                )
              ) : statusTab === "pipeline" ? (
                /* Tab 4: Pipeline (Recruitment / Onboarding Before Plantilla) */
                filteredPipelineCandidates.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="pipeline candidates"
                  />
                ) : displayView === "table" ? (
                  <EmployeePipelineTable
                    rows={paginatedRows as PipelineCandidateItem[]}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {(paginatedRows as PipelineCandidateItem[]).map((row) => (
                        <PipelineCard
                          key={row.id}
                          row={row}
                        />
                      ))}
                    </div>
                  </div>
                )
              ) : statusTab === "floating" ? (
                /* Tab 4: Floating */
                filteredFloatingEmployees.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="floating personnel"
                  />
                ) : displayView === "table" ? (
                  <EmployeeFloatingTable
                    rows={paginatedRows as PlantillaEmployeeListItem[]}
                    onRowClick={handleNavigateToEmployee}
                    storeLookupMap={storeLookupMap}
                    onAssignStore={(emp) => {
                      setAssignStoreTargetEmployee({
                        id: emp.id,
                        displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                        employeeNo: emp.employeeNo,
                      });
                    }}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {(paginatedRows as PlantillaEmployeeListItem[]).map((row) => (
                        <EmployeeFloatingCard
                          key={row.id}
                          row={row}
                          onSelect={() => handleNavigateToEmployee(row.id)}
                          storeLookupMap={storeLookupMap}
                          onAssignStore={(emp) => {
                            setAssignStoreTargetEmployee({
                              id: emp.id,
                              displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                              employeeNo: emp.employeeNo,
                            });
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )
              ) : statusTab === "deactivation" ? (
                /* Tab 5: Deactivation */
                filteredDeactivationEmployees.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="deactivation records"
                  />
                ) : displayView === "table" ? (
                  <EmployeeDeactivationTable
                    rows={paginatedRows as PlantillaEmployeeListItem[]}
                    onRowClick={handleNavigateToEmployee}
                    storeLookupMap={storeLookupMap}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {(paginatedRows as PlantillaEmployeeListItem[]).map((row) => (
                        <EmployeeDeactivationCard
                          key={row.id}
                          row={row}
                          onSelect={() => handleNavigateToEmployee(row.id)}
                          storeLookupMap={storeLookupMap}
                        />
                      ))}
                    </div>
                  </div>
                )
              ) : (
                /* Tab 6: Inactive (Resigned / AWOL / Terminated) */
                filteredInactiveEmployees.length === 0 ? (
                  <EmptyTabState
                    hasActiveFilters={hasActiveFilters}
                    onResetFilters={handleResetFilters}
                    tabLabel="inactive or separated personnel"
                  />
                ) : displayView === "table" ? (
                  <EmployeeInactiveTable
                    rows={paginatedRows as PlantillaEmployeeListItem[]}
                    onRowClick={handleNavigateToEmployee}
                    storeLookupMap={storeLookupMap}
                    onRequestDeactivation={(emp) => {
                      setDeactivationTargetEmployee({
                        id: emp.id,
                        displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                        employeeNo: emp.employeeNo,
                        currentStatus: emp.plantillaStatus || emp.separationType || "Inactive",
                      });
                    }}
                  />
                ) : (
                  <div className="flex-1 min-h-0 overflow-y-auto pr-1">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                      {(paginatedRows as PlantillaEmployeeListItem[]).map((row) => (
                        <EmployeeInactiveCard
                          key={row.id}
                          row={row}
                          onSelect={() => handleNavigateToEmployee(row.id)}
                          storeLookupMap={storeLookupMap}
                          onRequestDeactivation={(emp) => {
                            setDeactivationTargetEmployee({
                              id: emp.id,
                              displayName: formatPersonName(emp.firstName, emp.lastName, null, emp.fullName) || emp.employeeNo,
                              employeeNo: emp.employeeNo,
                              currentStatus: emp.plantillaStatus || emp.separationType || "Inactive",
                            });
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )
              )}
            </div>

            {/* Pagination Controls */}
            {currentTotalCount > 0 && (
              <TablePagination
                page={mainView === "store" ? storePage : page}
                pageSize={mainView === "store" ? storePageSize : pageSize}
                totalCount={currentTotalCount}
                pageSizeOptions={mainView === "store" ? [15, 30, 50] : [10, 15, 25, 50]}
                onPageChange={(newPage) => {
                  if (mainView === "store") {
                    setStorePage(newPage);
                  } else {
                    handlePageChange(newPage);
                  }
                }}
                onPageSizeChange={(newPageSize) => {
                  if (mainView === "store") {
                    setStorePageSize(newPageSize);
                    setStorePage(1);
                  } else {
                    setPageSize(newPageSize);
                    setPage(1);
                  }
                }}
                isLoading={mainView === "store" ? (storesUnderAccountQuery.isLoading || employeeQuery.isLoading) : employeeQuery.isLoading}
                className="mt-2 pt-2 border-t border-border-default px-0 shrink-0"
              />
            )}
          </div>
        </>
      )}

      {/* Drawers & Modals Hub */}
      <PlantillaModalsHub
            selectedVacancyId={selectedVacancyId}
            onCloseVacancyDrawer={() => {
              setSelectedVacancyId(null);
              vacancyListQuery.refetch();
              pipelineCandidatesQuery.refetch();
              summaryQuery.refetch();
            }}
            requestHeadcountConfig={requestHeadcountConfig}
            onCloseRequestHeadcount={() => setRequestHeadcountConfig(null)}
            accountId={accountId}
            selectedAccountName={selectedAccountName}
            onRequestHeadcountSuccess={() => {
              employeeQuery.refetch();
              summaryQuery.refetch();
              vacancyListQuery.refetch();
              pipelineCandidatesQuery.refetch();
              showToast("Headcount requisition submitted for approval.", "success");
            }}
            isNewStoreModalOpen={isNewStoreModalOpen}
            onCloseNewStoreModal={() => setIsNewStoreModalOpen(false)}
            onNewStoreSuccess={(res) => {
              showToast(
                `New Store request submitted for "${res.storeName}" (pending review).`,
                "success"
              );
            }}
            relieverTargetEmployee={relieverTargetEmployee}
            onCloseAssignReliever={() => setRelieverTargetEmployee(null)}
            onAssignRelieverSuccess={() => {
              employeeQuery.refetch();
              coverageQuery.refetch();
              summaryQuery.refetch();
            }}
            returnToActiveTarget={returnToActiveTarget}
            onCloseReturnToActive={() => setReturnToActiveTarget(null)}
            onReturnToActiveSuccess={() => {
              employeeQuery.refetch();
              coverageQuery.refetch();
              summaryQuery.refetch();
            }}
            assignStoreTargetEmployee={assignStoreTargetEmployee}
            onCloseAssignStore={() => setAssignStoreTargetEmployee(null)}
            storesWithAvailableSlots={storesWithAvailableSlots}
            vacantStoreIds={vacantStoreIds}
            onAssignStoreSuccess={() => {
              employeeQuery.refetch();
              summaryQuery.refetch();
              vacancyListQuery.refetch();
              pipelineCandidatesQuery.refetch();
            }}
            updateStatusTargetEmployee={updateStatusTargetEmployee}
            onCloseUpdateStatus={() => setUpdateStatusTargetEmployee(null)}
            onUpdateStatusSuccess={() => {
              employeeQuery.refetch();
              summaryQuery.refetch();
              vacancyListQuery.refetch();
              pipelineCandidatesQuery.refetch();
            }}
            onNavigateStatusTab={(tab) => {
              handleSelectStatusTab(tab);
            }}
            deactivationTargetEmployee={deactivationTargetEmployee}
            onCloseDeactivation={() => setDeactivationTargetEmployee(null)}
            onDeactivationSuccess={() => {
              employeeQuery.refetch();
              summaryQuery.refetch();
            }}
            isAddAccountOpen={isAddAccountOpen}
            onCloseAddAccount={() => setIsAddAccountOpen(false)}
            onAddAccountSuccess={(createdName) =>
              showToast(`Account "${createdName}" created successfully.`, "success")
            }
            isCreateCoverageGroupOpen={isCreateCoverageGroupOpen}
            onCloseCreateCoverageGroup={() => setIsCreateCoverageGroupOpen(false)}
            onCreateCoverageGroupSuccess={(code) =>
              showToast(`Coverage Group "${code || "Cluster"}" created successfully.`, "success")
            }
            archiveModalAccount={archiveModalAccount}
            onCloseArchiveModal={() => setArchiveModalAccount(null)}
            onRouteArchiveToAbsorption={(acc) => {
              setArchiveModalAccount(null);
              setAbsorbModalAccount(acc);
            }}
            onArchiveSuccess={(name) =>
              showToast(
                `Archive request submitted for "${name}". Pending Super Admin approval.`,
                "success",
              )
            }
            absorbModalAccount={absorbModalAccount}
            onCloseAbsorbModal={() => setAbsorbModalAccount(null)}
            onAbsorbSuccess={(result) => {
              if (result.direct) {
                showToast(
                  `Successfully absorbed ${result.count} employee${
                    result.count === 1 ? "" : "s"
                  } into ${result.targetAccountName}.`,
                  "success",
                );
              } else {
                showToast(
                  `Absorption request for ${result.count} employee${
                    result.count === 1 ? "" : "s"
                  } submitted for SA/HA approval.`,
                  "info",
                );
              }
            }}
            transferGroupModalAccount={transferGroupModalAccount}
            onCloseTransferGroupModal={() => setTransferGroupModalAccount(null)}
            onTransferGroupSuccess={(accountName, targetGroupName) =>
              showToast(
                `Account "${accountName}" successfully transferred to ${targetGroupName}.`,
                "success",
              )
            }
            uniqueGroups={uniqueGroups}
            reactivateStoreTarget={reactivateStoreTarget}
            onCloseReactivateStore={() => setReactivateStoreTarget(null)}
            onReactivateStoreSuccess={() => {
              setReactivateStoreTarget(null);
              pendingReactivationsQuery.refetch();
              showToast("Store reactivation request submitted to Data Team for review.", "success");
            }}
            withdrawReactivateTarget={withdrawReactivateTarget}
            onCloseWithdrawReactivate={() => setWithdrawReactivateTarget(null)}
            onWithdrawReactivateSuccess={() => {
              setWithdrawReactivateTarget(null);
              pendingReactivationsQuery.refetch();
              showToast("Store reactivation request withdrawn.", "success");
            }}
            toastMessage={toastMessage}
            toastVariant={toastVariant}
            onCloseToast={() => setToastMessage(null)}
          />
          <StoreDetailsModal
            isOpen={Boolean(selectedStoreCapacity)}
            onClose={() => setSelectedStoreCapacity(null)}
            store={selectedStoreCapacity}
            accountName={selectedAccountName}
            allEmployees={allEmployees}
            allocations={storeAllocationsQuery.data ?? []}
            onInspectSlot={setSelectedStoreSlotId}
          />
          <SlotDetailDrawer slotId={selectedStoreSlotId} onClose={() => setSelectedStoreSlotId(null)} />
          {addApplicantTarget && (
            <AddApplicantModal
              isOpen={Boolean(addApplicantTarget)}
              onClose={() => setAddApplicantTarget(null)}
              vacancy={addApplicantTarget}
              onSuccess={() => {
                setAddApplicantTarget(null);
              }}
            />
          )}
          <AccountPositionManagerModal
            isOpen={Boolean(positionManagerAccount)}
            onClose={() => setPositionManagerAccount(null)}
            initialAccountId={positionManagerAccount?.id}
            initialAccountName={positionManagerAccount?.name}
          />
          <div className="my-1 border-t border-border-subtle" />
    </div>
  );
}
