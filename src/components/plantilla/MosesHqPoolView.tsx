"use client";

import { useState, useMemo } from "react";
import {
  BarChart3,
  CheckCircle2,
  ChevronRight,
  Download,
  Filter,
  History,
  Layers,
  LayoutGrid,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Table2,
  UserCheck,
  Users,
} from "lucide-react";
import { MetricCard } from "@/components/shared/MetricCard";
import { TablePagination } from "@/components/shared/TablePagination";
import { DataState } from "@/components/shared/DataState";
import { StatusBadge, type BadgeVariant } from "@/components/ui/StatusBadge";
import { Modal } from "@/components/shared/Modal";
import { WorkforceAnalyticsView } from "@/components/plantilla/WorkforceAnalyticsView";
import { exportToXlsx } from "@/lib/utils/reports_export";
import {
  useWorkforcePoolTypes,
  useWorkforcePoolSummaries,
  useWorkforcePoolEmployees,
  type WorkforcePoolEmployee,
} from "@/lib/queries/workforcePool";
import { PoolEmployeeDetailDrawer } from "@/components/plantilla/PoolEmployeeDetailDrawer";
import { PoolOpenSlotsDrawer } from "@/components/plantilla/PoolOpenSlotsDrawer";
import { PoolReviewQueueDrawer } from "@/components/plantilla/PoolReviewQueueDrawer";
import { PoolRequestHistoryDrawer } from "@/components/plantilla/PoolRequestHistoryDrawer";
import { RequestPoolHeadcountModal } from "@/components/plantilla/RequestPoolHeadcountModal";
import { useCurrentUser } from "@/lib/auth";
import {
  isOpsTeam,
  isDataTeam,
  hasFullAccess,
  normalizeRole,
  AppRole,
} from "@/lib/rbac";

function getAvailabilityVariant(status: string): BadgeVariant {
  switch (status.toLowerCase().trim()) {
    case "available":
      return "success";
    case "deployed":
      return "info";
    case "review":
      return "warning";
    case "inactive":
    case "resigned":
    case "terminated":
    case "suspended":
      return "danger";
    default:
      return "neutral";
  }
}

function getLoadLevelIndicator(level?: string | null) {
  if (!level) return null;
  const l = level.toLowerCase();
  if (l === "critical") {
    return <span className="h-2.5 w-2.5 rounded-full bg-pct-bad-text ring-2 ring-pct-bad-border" title="Critical Load" />;
  }
  if (l === "high") {
    return <span className="h-2.5 w-2.5 rounded-full bg-pct-warn-text ring-2 ring-pct-warn-border" title="High Load" />;
  }
  if (l === "medium") {
    return <span className="h-2.5 w-2.5 rounded-full bg-pct-warn-text ring-2 ring-pct-warn-border" title="Medium Load" />;
  }
  return <span className="h-2.5 w-2.5 rounded-full bg-pct-good-text ring-2 ring-pct-good-border" title="Low Load" />;
}

export function MosesHqPoolView() {
  // Navigation & Sub-views State
  const [selectedPoolType, setSelectedPoolType] = useState<string>("all");
  const [availabilityFilter, setAvailabilityFilter] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [page, setPage] = useState<number>(1);
  const [viewMode, setViewMode] = useState<"table" | "cards">(() => {
    if (typeof window === "undefined") return "table";
    try {
      const saved = window.localStorage.getItem("ohm_moses_hq_pool_view_mode");
      return saved === "cards" ? "cards" : "table";
    } catch {
      return "table";
    }
  });
  const [pageSize, setPageSize] = useState<number>(() => (viewMode === "cards" ? 12 : 10));

  const handleViewModeChange = (mode: "table" | "cards") => {
    setViewMode(mode);
    setPageSize(mode === "cards" ? 12 : 10);
    setPage(1);
    try {
      window.localStorage.setItem("ohm_moses_hq_pool_view_mode", mode);
    } catch {
      // ignore storage errors
    }
  };

  // Detail & Drawer states
  const [selectedEmployee, setSelectedEmployee] = useState<WorkforcePoolEmployee | null>(null);
  const [isOpenSlotsOpen, setIsOpenSlotsOpen] = useState<boolean>(false);
  const [isReviewQueueOpen, setIsReviewQueueOpen] = useState<boolean>(false);
  const [isRequestHistoryOpen, setIsRequestHistoryOpen] = useState<boolean>(false);
  const [isHeadcountModalOpen, setIsHeadcountModalOpen] = useState<boolean>(false);
  const [isAnalyticsOpen, setIsAnalyticsOpen] = useState<boolean>(false);

  const currentUser = useCurrentUser();
  const canMutatePool = Boolean(
    currentUser &&
      (isOpsTeam(currentUser) || isDataTeam(currentUser) || hasFullAccess(currentUser)) &&
      normalizeRole(currentUser.roleKey || currentUser.roleName) !== AppRole.VIEWER
  );

  const canExportPool = Boolean(
    currentUser &&
      (isOpsTeam(currentUser) || isDataTeam(currentUser) || hasFullAccess(currentUser))
  );

  // Queries
  const poolTypesQuery = useWorkforcePoolTypes();
  const summariesQuery = useWorkforcePoolSummaries();
  const employeesQuery = useWorkforcePoolEmployees({
    poolTypeId: selectedPoolType === "all" ? undefined : selectedPoolType,
    availability: availabilityFilter === "all" ? undefined : availabilityFilter,
    search: search.trim() || undefined,
  });

  const poolTypes = poolTypesQuery.data ?? [];
  const summaries = useMemo(() => summariesQuery.data ?? [], [summariesQuery.data]);
  const employees = useMemo(() => employeesQuery.data ?? [], [employeesQuery.data]);

  // Summary aggregation
  const overallSummary = useMemo(() => {
    return summaries.reduce(
      (acc, s) => ({
        budgeted: acc.budgeted + s.requiredHc,
        active: acc.active + s.totalCount,
        deployed: acc.deployed + s.deployedCount,
        available: acc.available + s.availableCount,
        review: acc.review + s.reviewCount,
        vacant: acc.vacant + s.vacantHc,
      }),
      { budgeted: 0, active: 0, deployed: 0, available: 0, review: 0, vacant: 0 }
    );
  }, [summaries]);

  // Pagination slice
  const paginatedEmployees = useMemo(() => {
    const start = (page - 1) * pageSize;
    return employees.slice(start, start + pageSize);
  }, [employees, page, pageSize]);

  const handleExport = () => {
    const exportData = employees.map((e) => ({
      "Employee No": e.employeeNo,
      "Employee Name": e.employeeName,
      "Pool Type": e.poolTypeName,
      "Availability Status": e.availabilityStatus,
      "Has Pending Req": e.hasPendingRequest ? "Yes" : "No",
      "Needs Review": e.needsReview ? "Yes" : "No",
      "Active Stores": e.activeStoreCount,
      "Current Store": e.primaryDeploymentStore || "—",
      "Load Level": e.deploymentLoadLevel || "Normal",
      Position: e.position || "—",
      "Date Hired": e.dateHired || "—",
      "Home Account": e.homeAccount || "—",
      VCode: e.vcode || "—",
    }));
    exportToXlsx(exportData, `Moses_HQ_Pool_${new Date().toISOString().substring(0, 10)}`);
  };

  return (
    <div className="space-y-4">
      {/* Top Banner / Actions Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-4 rounded-xl border border-border-default bg-surface text-text-primary shadow-xs">
        <div>
          <h2 className="text-base font-bold tracking-tight">Moses HQ Workforce Pool</h2>
          <p className="text-xs text-text-secondary">
            Manage non-plantilla mobile workforce, temporary store coverage, and slot replenishment.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canMutatePool && (
            <button
              type="button"
              onClick={() => setIsHeadcountModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-semibold text-brand-button-text bg-brand-button rounded-lg hover:bg-brand-secondary transition-colors cursor-pointer shadow-xs"
            >
              <Plus className="h-3.5 w-3.5" /> Request Headcount
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsOpenSlotsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text-primary bg-surface-muted hover:bg-surface-hover border border-border-default rounded-lg transition-colors cursor-pointer"
          >
            <Layers className="h-3.5 w-3.5" /> Approved Slots
          </button>
          <button
            type="button"
            onClick={() => setIsReviewQueueOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text-primary bg-surface-muted hover:bg-surface-hover border border-border-default rounded-lg transition-colors cursor-pointer"
          >
            <ShieldAlert className="h-3.5 w-3.5" /> Review Queue
          </button>
          <button
            type="button"
            onClick={() => setIsRequestHistoryOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text-primary bg-surface-muted hover:bg-surface-hover border border-border-default rounded-lg transition-colors cursor-pointer"
          >
            <History className="h-3.5 w-3.5" /> History
          </button>
          {canExportPool && (
            <button
              type="button"
              onClick={handleExport}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text-primary bg-surface-muted hover:bg-surface-hover border border-border-default rounded-lg transition-colors cursor-pointer"
              title="Export pool personnel to Excel"
            >
              <Download className="h-3.5 w-3.5" /> Export
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsAnalyticsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-text-primary bg-surface-muted hover:bg-surface-hover border border-border-default rounded-lg transition-colors cursor-pointer"
            title="Open Workforce Analytics"
          >
            <BarChart3 className="h-3.5 w-3.5 text-brand-primary" /> Analytics
          </button>
        </div>
      </div>

      {/* KPI Metrics Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <MetricCard
          label="Budgeted Slots"
          value={overallSummary.budgeted}
          variant="neutral"
          icon={Layers}
        />
        <MetricCard
          label="Active Personnel"
          value={overallSummary.active}
          variant="neutral"
          icon={Users}
        />
        <MetricCard
          label="Deployed"
          value={overallSummary.deployed}
          variant="positive"
          icon={UserCheck}
        />
        <MetricCard
          label="Available"
          value={overallSummary.available}
          variant="positive"
          icon={CheckCircle2}
        />
        <MetricCard
          label="Under Review"
          value={overallSummary.review}
          variant={overallSummary.review > 0 ? "warning" : "neutral"}
          icon={ShieldAlert}
        />
        <MetricCard
          label="Vacant Slots"
          value={overallSummary.vacant}
          variant={overallSummary.vacant > 0 ? "warning" : "positive"}
          icon={Sparkles}
        />
      </div>

      {/* Filter and Tab Section */}
      <div className="p-3.5 rounded-xl border border-border-default bg-surface shadow-xs space-y-3">
        {/* Pool Type Tabs + View Toggle */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle pb-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setSelectedPoolType("all");
                setPage(1);
              }}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                selectedPoolType === "all"
                  ? "bg-brand-button text-brand-button-text shadow-xs"
                  : "bg-surface-muted text-text-secondary hover:bg-surface-hover hover:text-text-primary"
              }`}
            >
              All Pools ({summaries.reduce((acc, s) => acc + s.totalCount, 0)})
            </button>

            {poolTypes.map((pt) => {
              const sum = summaries.find((s) => s.poolType.id === pt.id);
              return (
                <button
                  key={pt.id}
                  type="button"
                  onClick={() => {
                    setSelectedPoolType(pt.id);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                    selectedPoolType === pt.id
                      ? "bg-brand-button text-brand-button-text shadow-xs"
                      : "bg-surface-muted text-text-secondary hover:bg-surface-hover hover:text-text-primary"
                  }`}
                >
                  {pt.name} ({sum?.totalCount ?? 0})
                </button>
              );
            })}
          </div>

          {/* Segmented Table / Cards Toggle */}
          <div className="inline-flex items-center rounded-lg border border-border-default bg-surface-muted p-0.5">
            <button
              type="button"
              onClick={() => handleViewModeChange("table")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                viewMode === "table"
                  ? "bg-surface text-text-primary shadow-xs"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <Table2 className="h-3.5 w-3.5" /> Table
            </button>
            <button
              type="button"
              onClick={() => handleViewModeChange("cards")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-md transition-colors cursor-pointer ${
                viewMode === "cards"
                  ? "bg-surface text-text-primary shadow-xs"
                  : "text-text-secondary hover:text-text-primary"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5" /> Cards
            </button>
          </div>
        </div>

        {/* Search & Availability Filters */}
        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="relative flex-1 w-full">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-text-muted" />
            <input
              type="text"
              placeholder="Search pooled employee name, number, VCode, store, or position..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-border-default bg-surface text-text-primary placeholder:text-text-muted focus:border-brand-primary focus:outline-hidden"
            />
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Filter className="h-4 w-4 text-text-muted shrink-0" />
            <select
              value={availabilityFilter}
              onChange={(e) => {
                setAvailabilityFilter(e.target.value);
                setPage(1);
              }}
              className="w-full sm:w-auto text-xs rounded-lg border border-border-default py-2 px-3 bg-surface text-text-primary focus:border-brand-primary focus:outline-hidden font-medium"
            >
              <option value="all">All Statuses</option>
              <option value="available">Available</option>
              <option value="deployed">Deployed</option>
              <option value="review">Review Queue</option>
              <option value="inactive">Inactive / Resigned</option>
            </select>

            <button
              type="button"
              onClick={() => {
                employeesQuery.refetch();
                summariesQuery.refetch();
              }}
              className="p-2 text-text-secondary hover:text-text-primary rounded-lg hover:bg-surface-hover transition-colors cursor-pointer"
              title="Refresh"
            >
              <RefreshCw className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Main Employee Table */}
      <div className="rounded-xl border border-border-default bg-surface shadow-xs overflow-hidden">
        {employeesQuery.isLoading ? (
          <div className="p-12">
            <DataState kind="loading" title="Loading workforce pool personnel..." />
          </div>
        ) : employees.length === 0 ? (
          <div className="p-12">
            <DataState
              kind="empty"
              title="No pool personnel found"
              description="No pooled personnel matched the selected pool type, status, or search query."
            />
          </div>
        ) : (
          <>
            {viewMode === "table" ? (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="bg-table-header border-b border-table-rule text-table-text-muted font-bold text-xs">
                    <tr>
                      <th className="py-3 px-4">Employee</th>
                      <th className="py-3 px-4">Pool Type</th>
                      <th className="py-3 px-4">Availability</th>
                      <th className="py-3 px-4">Current Deployment</th>
                      <th className="py-3 px-4">Load</th>
                      <th className="py-3 px-4">Position</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-table-rule text-table-text">
                    {paginatedEmployees.map((emp) => {
                      const initials = emp.employeeName
                        .split(" ")
                        .map((p) => p[0])
                        .slice(0, 2)
                        .join("")
                        .toUpperCase();

                      return (
                        <tr
                          key={emp.id}
                          onClick={() => setSelectedEmployee(emp)}
                          className="hover:bg-table-row-hover cursor-pointer transition-colors"
                        >
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-3">
                              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface-muted text-brand-primary font-bold text-xs border border-border-default">
                                {initials || "EM"}
                              </div>
                              <div>
                                <div className="font-semibold text-table-text hover:text-brand-primary transition-colors text-sm">
                                  {emp.employeeName}
                                </div>
                                <div className="text-xs text-table-text-muted mt-0.5">
                                  {emp.employeeNo} {emp.vcode ? `• ${emp.vcode}` : ""}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="py-3 px-4">
                            <span className="font-medium text-text-primary bg-surface-muted px-2 py-0.5 rounded text-xs border border-border-default">
                              {emp.poolTypeName}
                            </span>
                          </td>

                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <StatusBadge variant={getAvailabilityVariant(emp.availabilityStatus)}>
                                {emp.availabilityStatus}
                              </StatusBadge>
                              {emp.hasPendingRequest && (
                                <span className="text-[10px] font-bold text-pct-warn-text bg-pct-warn-bg px-1.5 py-0.5 rounded border border-pct-warn-border">
                                  Req
                                </span>
                              )}
                            </div>
                          </td>

                          <td className="py-3 px-4">
                            {emp.primaryDeploymentStore ? (
                              <div className="flex items-center gap-1.5 text-text-primary font-medium text-sm">
                                <MapPin className="h-3.5 w-3.5 text-brand-primary shrink-0" />
                                <span className="truncate max-w-[180px]">
                                  {emp.primaryDeploymentStore}
                                </span>
                              </div>
                            ) : (
                              <span className="text-text-muted italic text-xs">Not deployed</span>
                            )}
                          </td>

                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              {getLoadLevelIndicator(emp.deploymentLoadLevel)}
                              <span className="capitalize text-text-secondary text-xs">
                                {emp.deploymentLoadLevel || "Normal"}
                              </span>
                            </div>
                          </td>

                          <td className="py-3 px-4 text-text-secondary text-sm">
                            {emp.position || "Pooled Staff"}
                          </td>

                          <td className="py-3 px-4 text-right">
                            <span className="inline-flex items-center text-brand-primary font-semibold gap-1 hover:underline text-xs">
                              Manage <ChevronRight className="h-3.5 w-3.5" />
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                {paginatedEmployees.map((emp) => (
                  <div
                    key={emp.id}
                    onClick={() => setSelectedEmployee(emp)}
                    className="group flex flex-col justify-between gap-3 p-3.5 rounded-xl border border-border-default bg-surface hover:border-brand-primary/50 hover:shadow-sm transition-all cursor-pointer"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold text-sm text-text-primary group-hover:text-brand-primary transition-colors line-clamp-1">
                            {emp.employeeName}
                          </div>
                          <div className="text-[11px] text-text-muted mt-0.5">
                            {emp.employeeNo} {emp.vcode ? `• ${emp.vcode}` : ""}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <StatusBadge variant={getAvailabilityVariant(emp.availabilityStatus)}>
                            {emp.availabilityStatus}
                          </StatusBadge>
                          {emp.hasPendingRequest && (
                            <span className="text-[10px] font-bold text-pct-warn-text bg-pct-warn-bg px-1.5 py-0.5 rounded border border-pct-warn-border">
                              Req
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="font-medium text-text-primary bg-surface-muted px-2 py-0.5 rounded text-[11px] border border-border-default">
                          {emp.poolTypeName}
                        </span>
                        <span className="text-text-secondary text-[11px] truncate">
                          {emp.position || "Pooled Staff"}
                        </span>
                      </div>

                      <div className="pt-1 text-xs">
                        {emp.primaryDeploymentStore ? (
                          <div className="flex items-center gap-1.5 text-text-primary font-medium">
                            <MapPin className="h-3.5 w-3.5 text-brand-primary shrink-0" />
                            <span className="truncate">{emp.primaryDeploymentStore}</span>
                          </div>
                        ) : (
                          <span className="text-text-muted italic text-xs">Not deployed</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-border-subtle text-xs">
                      <div className="flex items-center gap-1.5">
                        {getLoadLevelIndicator(emp.deploymentLoadLevel)}
                        <span className="capitalize text-text-secondary text-[11px]">
                          {emp.deploymentLoadLevel || "Normal"}
                        </span>
                      </div>
                      <span className="inline-flex items-center text-brand-primary font-semibold gap-0.5 group-hover:underline text-xs">
                        Manage <ChevronRight className="h-3.5 w-3.5" />
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="border-t border-border-default px-4 py-3">
              <TablePagination
                totalCount={employees.length}
                page={page}
                pageSize={pageSize}
                onPageChange={setPage}
                onPageSizeChange={(newSize) => {
                  setPageSize(newSize);
                  setPage(1);
                }}
              />
            </div>
          </>
        )}
      </div>

      {/* Drawers & Modals */}
      {selectedEmployee && (
        <PoolEmployeeDetailDrawer
          employee={selectedEmployee}
          isOpen={Boolean(selectedEmployee)}
          onClose={() => setSelectedEmployee(null)}
          onUpdated={() => {
            employeesQuery.refetch();
            summariesQuery.refetch();
          }}
        />
      )}

      {isOpenSlotsOpen && (
        <PoolOpenSlotsDrawer
          isOpen={isOpenSlotsOpen}
          onClose={() => setIsOpenSlotsOpen(false)}
        />
      )}

      {isReviewQueueOpen && (
        <PoolReviewQueueDrawer
          isOpen={isReviewQueueOpen}
          onClose={() => setIsReviewQueueOpen(false)}
        />
      )}

      {isRequestHistoryOpen && (
        <PoolRequestHistoryDrawer
          isOpen={isRequestHistoryOpen}
          onClose={() => setIsRequestHistoryOpen(false)}
        />
      )}

      {isHeadcountModalOpen && (
        <RequestPoolHeadcountModal
          isOpen={isHeadcountModalOpen}
          onClose={() => setIsHeadcountModalOpen(false)}
          onSuccess={() => {
            summariesQuery.refetch();
            employeesQuery.refetch();
          }}
        />
      )}

      {isAnalyticsOpen && (
        <Modal
          isOpen={isAnalyticsOpen}
          onClose={() => setIsAnalyticsOpen(false)}
          title="Workforce Analytics Dashboard"
          subtitle="7-Tab executive workforce analytics: Overview, Deployment, Coverage, Conversion, Slots, Health, Executive."
          icon={BarChart3}
          maxWidthClass="max-w-7xl"
        >
          <div className="pt-2 text-text-primary">
            <WorkforceAnalyticsView />
          </div>
        </Modal>
      )}
    </div>
  );
}
