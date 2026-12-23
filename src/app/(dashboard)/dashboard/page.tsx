"use client";

import { useState, useMemo } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";

import {
  DashboardDataError,
  getDashboardMetrics,
  getDashboardOperationalAnalytics,
  useDashboardSlaBreaches,
  useDashboardUnderstaffedStores,
  usePoolAccountId,
} from "@/lib/queries/dashboard";
import { useRequestCategoryCounts } from "@/lib/queries/requests";
import { useCencomGroupKpi } from "@/lib/queries/cencom";
import { fetchUnacknowledgedUrgentAnnouncement } from "@/lib/queries/announcements";
import {
  ScopeDropdown,
  type ScopeOption,
} from "@/components/shared/ScopeDropdown";
import { Toast } from "@/components/shared/Toast";
import { DataState } from "@/components/shared/DataState";
import { useCurrentUser } from "@/lib/auth";
import {
  AppRole,
  canViewApprovalsHub,
  hasFullAccess,
  isEncoder,
  isOpsTeam,
  isOwner,
  normalizeRole,
} from "@/lib/rbac";
import { AnnouncementBannerStrip } from "@/components/dashboard/AnnouncementBannerStrip";
import { UrgentAnnouncementModal } from "@/components/dashboard/UrgentAnnouncementModal";
import { LegacyCommandCenterView } from "@/components/dashboard/LegacyCommandCenterView";
import { DataTeamExecutiveDashboard } from "@/components/dashboard/data_team/DataTeamExecutiveDashboard";
import { EncoderDashboardView } from "@/components/dashboard/data_team/EncoderDashboardView";
import { OperationsDashboardView } from "@/components/dashboard/operations/OperationsDashboardView";
import { RecruitmentDashboardView } from "@/components/dashboard/recruitment/RecruitmentDashboardView";
import { BackofficeDashboardView } from "@/components/dashboard/backoffice/BackofficeDashboardView";
import { HrPersonnelDashboardView } from "@/components/dashboard/hr_personnel/HrPersonnelDashboardView";
import { ViewerDashboardView } from "@/components/dashboard/viewer/ViewerDashboardView";
import {
  evaluateGroupMfrStatus,
  type GroupWorkforceRow,
} from "@/components/dashboard/data_team/types";

export default function DashboardPage() {
  const [selectedGroupScope, setSelectedGroupScope] = useState<string>(() => {
    if (typeof window !== "undefined") {
      return window.sessionStorage.getItem("ohm_dashboard_group_scope") || "all";
    }
    return "all";
  });
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const currentUser = useCurrentUser();
  const canViewApprovals = Boolean(
    currentUser && (hasFullAccess(currentUser) || canViewApprovalsHub(currentUser))
  );
  const isDataTeamExecutive = Boolean(
    currentUser && (isOwner(currentUser) || hasFullAccess(currentUser))
  );

  // Live Group KPI from CENCOM view (used for scope matching + Group Matrix)
  const { data: groupKpiData, isLoading: isGroupKpiLoading } = useCencomGroupKpi();

  // Dynamic pool account resolution (extracted out of UI into query layer)
  const { data: poolAccount } = usePoolAccountId();

  const matchedGroup = useMemo(() => {
    if (selectedGroupScope === "all" || selectedGroupScope === "MOSES HQ") {
      return null;
    }
    return (
      groupKpiData?.find(
        (g) => g.groupName.toLowerCase() === selectedGroupScope.toLowerCase()
      ) ??
      groupKpiData?.find((g) =>
        g.groupName.toLowerCase().includes(selectedGroupScope.toLowerCase())
      ) ??
      null
    );
  }, [selectedGroupScope, groupKpiData]);

  // Derived scope parameters using real UUIDs
  const activeActivityScope = useMemo(() => {
    if (selectedGroupScope === "all") {
      return { groupId: null, accountId: null };
    }
    if (selectedGroupScope === "MOSES HQ") {
      return { groupId: null, accountId: poolAccount?.id ?? null };
    }
    return { groupId: matchedGroup?.groupId ?? null, accountId: null };
  }, [selectedGroupScope, matchedGroup, poolAccount]);

  const selectedGroupAccountNames = useMemo<string[] | null>(() => {
    if (selectedGroupScope === "all") return null;
    if (selectedGroupScope === "MOSES HQ") {
      return poolAccount?.accountName
        ? [poolAccount.accountName]
        : ["MOSES HQ", "Moses HQ"];
    }
    return matchedGroup?.accountNames ?? null;
  }, [selectedGroupScope, matchedGroup, poolAccount]);

  const scopeParams = useMemo(
    () => ({
      groupId: activeActivityScope.groupId,
      accountId: activeActivityScope.accountId,
    }),
    [activeActivityScope.groupId, activeActivityScope.accountId]
  );

  const metricsQuery = useQuery({
    queryKey: ["dashboard", "metrics", scopeParams.groupId, scopeParams.accountId],
    queryFn: () => getDashboardMetrics(scopeParams),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const analyticsQuery = useQuery({
    queryKey: [
      "dashboard",
      "operational-analytics",
      scopeParams.groupId,
      scopeParams.accountId,
    ],
    queryFn: () => getDashboardOperationalAnalytics(scopeParams),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  const { data: requestCounts } = useRequestCategoryCounts({ enabled: canViewApprovals });
  const { data: slaBreachesData, isLoading: isSlaBreachesLoading } =
    useDashboardSlaBreaches();
  const { data: understaffedStoresData, isLoading: isUnderstaffedStoresLoading } =
    useDashboardUnderstaffedStores();

  const { data: unacknowledgedUrgent, refetch: refetchUrgent } = useQuery({
    queryKey: ["dashboard", "urgent-announcement-ack", currentUser?.profileId],
    queryFn: () => fetchUnacknowledgedUrgentAnnouncement(currentUser?.profileId),
    enabled: !!currentUser?.profileId,
    staleTime: 30 * 1000,
  });

  const metrics = metricsQuery.data;
  const analytics = analyticsQuery.data;

  const totalHrEmplocPending = metrics?.totalHrEmplocPending ?? 0;
  const totalActivePlantilla = metrics?.totalActivePlantilla ?? 0;

  const totalReconciledApprovals = useMemo(() => {
    if (!requestCounts) return metrics?.pendingApprovals ?? 0;
    return Object.values(requestCounts).reduce((acc, c) => acc + c, 0);
  }, [requestCounts, metrics?.pendingApprovals]);

  const coverageRelieverCount = useMemo(() => {
    if (!requestCounts) return 0;
    return (requestCounts.coverage || 0) + (requestCounts.relievers || 0);
  }, [requestCounts]);

  const cencomTotalPlantilla = useMemo(() => {
    if (!groupKpiData) return 0;
    return groupKpiData.reduce((acc, g) => acc + g.actual, 0);
  }, [groupKpiData]);

  const cencomTotalPipeline = useMemo(() => {
    if (!groupKpiData) return 0;
    return groupKpiData.reduce((acc, g) => acc + g.pipeline, 0);
  }, [groupKpiData]);

  const mosesPlantilla = useMemo(() => {
    if (totalActivePlantilla > 0 && cencomTotalPlantilla > 0) {
      const diff = totalActivePlantilla - cencomTotalPlantilla;
      return diff >= 0 ? diff : 0;
    }
    return 0;
  }, [totalActivePlantilla, cencomTotalPlantilla]);

  const mosesHrEmploc = useMemo(() => {
    if (totalHrEmplocPending > 0 && cencomTotalPipeline > 0) {
      const diff = totalHrEmplocPending - cencomTotalPipeline;
      return diff >= 0 ? diff : 0;
    }
    return 0;
  }, [totalHrEmplocPending, cencomTotalPipeline]);

  // Canonical Group matrix rows: Group 1-5 + MOSES HQ pinned below (Option A MFR scale)
  const displayedGroupRows: GroupWorkforceRow[] = useMemo(() => {
    const canonical = [
      { name: "Group 1", code: "G1" },
      { name: "Group 2", code: "G2" },
      { name: "Group 3", code: "G3" },
      { name: "Group 4", code: "G4" },
      { name: "Group 5", code: "G5" },
    ];

    const result: GroupWorkforceRow[] = [];

    for (const cg of canonical) {
      const match = groupKpiData?.find(
        (g) =>
          (g.groupCode && g.groupCode.toUpperCase() === cg.code) ||
          g.groupName.toLowerCase().includes(cg.name.toLowerCase())
      );

      if (match) {
        const fillPct =
          match.required > 0
            ? Math.round((match.actual / match.required) * 1000) / 10
            : null;
        const slaStatus = evaluateGroupMfrStatus({
          required: match.required,
          actual: match.actual,
          vacant: match.vacant,
          fillRatePct: fillPct,
        });

        result.push({
          groupId: match.groupId,
          groupName: match.groupName || match.groupCode || cg.name,
          plantilla: match.actual,
          pipeline: match.pipeline,
          pip: match.pip ?? 0,
          hr: match.hr ?? 0,
          vacancy: match.vacant,
          required: match.required,
          understaffedCount: match.vacant > 0 ? 1 : 0,
          fillRatePct: fillPct,
          slaStatus,
          isActiveGroup:
            match.required > 0 || match.actual > 0 || match.vacant > 0,
        });
      } else {
        result.push({
          groupName: cg.name,
          plantilla: "—",
          pipeline: "—",
          pip: "—",
          hr: "—",
          vacancy: "—",
          required: 0,
          understaffedCount: 0,
          fillRatePct: null,
          slaStatus: "Standby",
          isActiveGroup: false,
        });
      }
    }

    const mosesGroupMatch = groupKpiData?.find(
      (g) => g.groupCode?.toUpperCase() === "GHQ"
    );
    const mosesRequired = mosesGroupMatch?.required ?? 0;
    const mosesActual = mosesGroupMatch?.actual ?? mosesPlantilla;
    const mosesVacant = mosesGroupMatch?.vacant ?? 0;
    const mosesPipeline = mosesGroupMatch?.pipeline ?? mosesHrEmploc;
    const mosesPip = mosesGroupMatch?.pip ?? 0;
    const mosesHr = mosesGroupMatch?.hr ?? mosesHrEmploc;
    const mosesFillPct =
      mosesRequired > 0
        ? Math.round((mosesActual / mosesRequired) * 1000) / 10
        : null;
    const mosesSlaStatus =
      mosesRequired > 0
        ? evaluateGroupMfrStatus({
            required: mosesRequired,
            actual: mosesActual,
            vacant: mosesVacant,
            fillRatePct: mosesFillPct,
          })
        : "Standby";

    result.push({
      groupName: "MOSES HQ",
      plantilla: mosesActual,
      pipeline: mosesPipeline,
      pip: mosesPip,
      hr: mosesHr,
      vacancy: mosesVacant,
      required: mosesRequired,
      understaffedCount: 0,
      fillRatePct: mosesFillPct,
      slaStatus: mosesSlaStatus,
      isActiveGroup: mosesActual > 0 || mosesPipeline > 0 || mosesVacant > 0 || mosesRequired > 0,
      isMosesHq: true,
    });

    return result;
  }, [groupKpiData, mosesPlantilla, mosesHrEmploc]);

  const scopeOptions: ScopeOption[] = useMemo(() => {
    return [
      {
        value: "all",
        label: "All Retail Groups",
        badge: `${displayedGroupRows.length}`,
      },
      ...displayedGroupRows.map((g) => ({
        value: g.groupName,
        label: g.groupName,
        badge:
          g.fillRatePct !== null
            ? `${g.fillRatePct.toFixed(1)}% MFR`
            : typeof g.plantilla === "number" && g.plantilla > 0
            ? `${g.plantilla} Active`
            : "Standby",
      })),
    ];
  }, [displayedGroupRows]);

  const handleScopeChange = (val: string) => {
    setSelectedGroupScope(val);
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("ohm_dashboard_group_scope", val);
    }
    setToastMessage(
      `Dashboard scoped to: ${val === "all" ? "All Retail Groups" : val}`
    );
  };

  if (
    metricsQuery.error instanceof DashboardDataError &&
    metricsQuery.error.kind === "access_denied"
  ) {
    return <DataState kind="access_denied" />;
  }

  if (metricsQuery.error && !metrics) {
    return (
      <DataState
        kind="error"
        title="Failed to load dashboard telemetry"
        description={metricsQuery.error.message}
        onRetry={() => {
          void metricsQuery.refetch();
          void analyticsQuery.refetch();
        }}
      />
    );
  }

  const sharedProps = {
    currentUser,
    selectedGroupScope,
    scopeOptions,
    onScopeChange: handleScopeChange,
    activeActivityScope,
    selectedGroupAccountNames,
    metrics,
    analytics,
    isMetricsLoading: metricsQuery.isLoading,
    displayedGroupRows,
    isGroupKpiLoading,
    requestCounts,
    totalReconciledApprovals,
    coverageRelieverCount,
    slaBreachesData,
    isSlaBreachesLoading,
    understaffedStoresData,
    isUnderstaffedStoresLoading,
  };

  const renderRoleDashboard = () => {
    if (isOwner(currentUser)) {
      return <DataTeamExecutiveDashboard variant="super_admin" {...sharedProps} />;
    }
    if (hasFullAccess(currentUser)) {
      return <DataTeamExecutiveDashboard variant="head_admin" {...sharedProps} />;
    }
    if (isEncoder(currentUser)) {
      return <EncoderDashboardView {...sharedProps} />;
    }
    if (isOpsTeam(currentUser)) {
      return <OperationsDashboardView {...sharedProps} />;
    }
    const normalizedRole = normalizeRole(
      currentUser?.roleKey ?? currentUser?.roleName
    );
    if (normalizedRole === AppRole.RECRUITMENT) {
      return <RecruitmentDashboardView {...sharedProps} />;
    }
    if (normalizedRole === AppRole.BACKOFFICE_PERSONNEL) {
      return <BackofficeDashboardView {...sharedProps} />;
    }
    if (normalizedRole === AppRole.HR_PERSONNEL) {
      return <HrPersonnelDashboardView {...sharedProps} />;
    }
    if (normalizedRole === AppRole.VIEWER) {
      return <ViewerDashboardView {...sharedProps} />;
    }
    return <LegacyCommandCenterView {...sharedProps} />;
  };

  return (
    <div className="flex flex-col gap-6 text-text-primary pb-8 sm:pb-12">
      {toastMessage && (
        <Toast
          isOpen={true}
          message={toastMessage}
          onClose={() => setToastMessage(null)}
        />
      )}

      {/* Announcements Strip & Mandatory Urgent Acknowledgement */}
      <AnnouncementBannerStrip
        currentUser={currentUser}
        leadingControl={
          isDataTeamExecutive ? (
            <ScopeDropdown
              label="Scope:"
              value={selectedGroupScope}
              options={scopeOptions}
              onChange={handleScopeChange}
            />
          ) : undefined
        }
      />
      <UrgentAnnouncementModal
        announcement={unacknowledgedUrgent ?? null}
        profileId={currentUser?.profileId}
        onAcknowledged={() => refetchUrgent()}
      />

      {renderRoleDashboard()}
    </div>
  );
}
