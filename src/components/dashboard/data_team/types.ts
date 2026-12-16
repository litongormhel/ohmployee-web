import type { WebCurrentUserContext } from "@/lib/auth";
import type {
  DashboardMetrics,
  DashboardOperationalAnalytics,
  DashboardSlaBreachItem,
  DashboardUnderstaffedStoreItem,
} from "@/lib/queries/dashboard";
import type { RequestCategoryKey } from "@/lib/queries/requests";
import type { ScopeOption } from "@/components/shared/ScopeDropdown";

export type GroupSlaStatus = "Healthy" | "At Risk" | "Critical" | "Standby";

export interface GroupWorkforceRow {
  groupId?: string | null;
  groupName: string;
  plantilla: number | string;
  pipeline: number | string;
  pip: number | string;
  hr: number | string;
  vacancy: number | string;
  required: number;
  understaffedCount: number;
  fillRatePct: number | null;
  slaStatus: GroupSlaStatus;
  isActiveGroup: boolean;
  isMosesHq?: boolean;
}

/**
 * Option A (ADR-001 Web/CENCOM Scale):
 * - Standby: MOSES HQ or 0 required / 0 actual / 0 vacant (or null fillRate)
 * - Healthy: >= 100%
 * - At Risk: 95% - 99.9%
 * - Critical: < 95%
 */
export function evaluateGroupMfrStatus(params: {
  required: number;
  actual: number;
  vacant: number;
  fillRatePct: number | null;
  isMosesHq?: boolean;
}): GroupSlaStatus {
  const { required, actual, vacant, fillRatePct, isMosesHq } = params;
  if (isMosesHq || (required === 0 && actual === 0 && vacant === 0) || fillRatePct === null) {
    return "Standby";
  }
  if (fillRatePct >= 100) return "Healthy";
  if (fillRatePct >= 95) return "At Risk";
  return "Critical";
}

export interface DataTeamSharedProps {
  currentUser: WebCurrentUserContext | null;
  selectedGroupScope: string;
  scopeOptions: ScopeOption[];
  onScopeChange: (value: string) => void;
  activeActivityScope: {
    groupId: string | null;
    accountId: string | null;
  };
  selectedGroupAccountNames: string[] | null;
  metrics: DashboardMetrics | undefined;
  analytics: DashboardOperationalAnalytics | undefined;
  isMetricsLoading: boolean;
  displayedGroupRows: GroupWorkforceRow[];
  isGroupKpiLoading: boolean;
  requestCounts: Record<RequestCategoryKey, number> | undefined;
  totalReconciledApprovals: number;
  coverageRelieverCount: number;
  slaBreachesData: DashboardSlaBreachItem[] | undefined;
  isSlaBreachesLoading: boolean;
  understaffedStoresData: DashboardUnderstaffedStoreItem[] | undefined;
  isUnderstaffedStoresLoading: boolean;
}
