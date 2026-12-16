import type { PostgrestError } from "@supabase/supabase-js";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { getWebHrEmplocSummary, type HrEmplocSummary } from "@/lib/queries/hr_emploc";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * Operational KPIs returned by fn_dashboard_metrics().
 * Security-gated fields are null when the backend role check restricts access.
 */
export type DashboardMetrics = {
  // Operational (all authorized web roles)
  totalOpenVacancies: number;
  unassignedVacancies: number;
  assignedVacancies: number;
  totalHrEmplocPending: number;
  totalActivePlantilla: number;
  understaffedStores: number;
  activeSlaBreaches: number;
  // Security KPIs — null when backend gates by caller role
  pendingApprovals: number | null;
  adminSecurityApprovals: number | null;
  securityEventCount: number | null;
  ghostEmployeeCount: number;
};

/**
 * Operational analytics returned by fn_dashboard_operational_analytics().
 */
export type DashboardOperationalAnalytics = {
  pipelineTotal: number;
  hiresThisMonth: number;
  separationsThisMonth: number;
  avgFillRate: number | null;
};

// ---------------------------------------------------------------------------
// Error class
// ---------------------------------------------------------------------------

export type DashboardDataErrorKind = "access_denied" | "retryable";

export class DashboardDataError extends Error {
  kind: DashboardDataErrorKind;

  constructor(kind: DashboardDataErrorKind, message: string) {
    super(message);
    this.name = "DashboardDataError";
    this.kind = kind;
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

type DashboardRpcRow = Record<string, unknown>;

function asNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asCount(value: unknown): number {
  return Math.max(0, Math.trunc(asNumber(value) ?? 0));
}

function asNullableCount(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = asNumber(value);
  return n === null ? null : Math.max(0, Math.trunc(n));
}

function asNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return asNumber(value);
}

function asObject(value: unknown): DashboardRpcRow {
  return value && !Array.isArray(value) && typeof value === "object"
    ? (value as DashboardRpcRow)
    : {};
}

function getErrorKind(error: PostgrestError): DashboardDataErrorKind {
  const combined = `${error.code ?? ""} ${error.message ?? ""} ${error.details ?? ""}`
    .toLowerCase()
    .trim();

  if (
    combined.includes("permission denied") ||
    combined.includes("not authorized") ||
    combined.includes("unauthorized") ||
    combined.includes("forbidden") ||
    combined.includes("rls") ||
    error.code === "42501"
  ) {
    return "access_denied";
  }

  return "retryable";
}

function throwDashboardError(error: PostgrestError): never {
  throw new DashboardDataError(getErrorKind(error), error.message);
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

function normalizeMetrics(data: unknown): DashboardMetrics {
  const row = Array.isArray(data) ? asObject(data[0]) : asObject(data);

  return {
    totalOpenVacancies: asCount(row.total_open_vacancies),
    unassignedVacancies: asCount(row.unassigned_vacancies),
    assignedVacancies: asCount(row.assigned_vacancies),
    totalHrEmplocPending: asCount(row.total_hr_emploc_pending),
    totalActivePlantilla: asCount(row.total_active_plantilla),
    understaffedStores: asCount(row.understaffed_stores),
    activeSlaBreaches: asCount(row.active_sla_breaches),
    // Security KPIs gated by backend role check
    pendingApprovals: asNullableCount(row.pending_approvals),
    adminSecurityApprovals: asNullableCount(row.admin_security_approvals),
    securityEventCount: asNullableCount(row.security_event_count),
    ghostEmployeeCount: asCount(row.ghost_employee_count),
  };
}

function normalizeOperationalAnalytics(data: unknown): DashboardOperationalAnalytics {
  const row = Array.isArray(data) ? asObject(data[0]) : asObject(data);

  return {
    pipelineTotal: asCount(row.pipeline_total),
    hiresThisMonth: asCount(row.hires_this_month),
    separationsThisMonth: asCount(row.separations_this_month),
    avgFillRate: asNullableNumber(row.avg_fill_rate),
  };
}

// ---------------------------------------------------------------------------
// Public RPC wrappers
// ---------------------------------------------------------------------------

export type DashboardFilterParams = {
  accountId?: string | null;
  groupId?: string | null;
};

export async function getDashboardMetrics(
  params?: DashboardFilterParams
): Promise<DashboardMetrics> {
  const supabase = createClient();
  const rpcArgs = params
    ? {
        p_account_id: params.accountId ?? null,
        p_group_id: params.groupId ?? null,
      }
    : undefined;
  const { data, error } = await supabase.rpc("fn_dashboard_metrics", rpcArgs);

  if (error) {
    throwDashboardError(error);
  }

  return normalizeMetrics(data);
}

export async function getDashboardOperationalAnalytics(
  params?: DashboardFilterParams
): Promise<DashboardOperationalAnalytics> {
  const supabase = createClient();
  const rpcArgs = params
    ? {
        p_account_id: params.accountId ?? null,
        p_group_id: params.groupId ?? null,
      }
    : undefined;
  const { data, error } = await supabase.rpc("fn_dashboard_operational_analytics", rpcArgs);

  if (error) {
    throwDashboardError(error);
  }

  return normalizeOperationalAnalytics(data);
}

// ---------------------------------------------------------------------------
// React Query hooks
// ---------------------------------------------------------------------------

export function useDashboardMetrics(
  params?: DashboardFilterParams
): UseQueryResult<DashboardMetrics, DashboardDataError> {
  return useQuery({
    queryKey: ["dashboard", "metrics", params?.accountId ?? null, params?.groupId ?? null],
    queryFn: () => getDashboardMetrics(params),
  });
}

export function useDashboardOperationalAnalytics(
  params?: DashboardFilterParams
): UseQueryResult<DashboardOperationalAnalytics, DashboardDataError> {
  return useQuery({
    queryKey: [
      "dashboard",
      "operational-analytics",
      params?.accountId ?? null,
      params?.groupId ?? null,
    ],
    queryFn: () => getDashboardOperationalAnalytics(params),
  });
}

// ---------------------------------------------------------------------------
// SLA Breaches & Understaffed Stores Live Queries
// ---------------------------------------------------------------------------

export interface DashboardSlaBreachItem {
  id: string;
  storeName: string;
  category: "Vacancy SLA" | "Movement SLA" | "Deactivation SLA";
  group: string;
  owner: string;
  breachCount: number;
  aging: string;
  actionLabel: string;
  actionHref: string;
}

export async function fetchDashboardSlaBreaches(): Promise<DashboardSlaBreachItem[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("sla_breach_logs")
    .select("id, account, breach_type, days_elapsed, vcode, created_at")
    .or("is_archived.is.null,is_archived.eq.false")
    .is("suppressed_by_batch_id", null)
    .order("days_elapsed", { ascending: false })
    .limit(30);

  if (error || !data) return [];

  return data.map((b) => {
    const isMovement =
      b.breach_type?.includes("movement") || b.breach_type?.includes("transfer");
    const isDeac =
      b.breach_type?.includes("deactivation") || b.breach_type?.includes("inactive");
    const category: "Vacancy SLA" | "Movement SLA" | "Deactivation SLA" = isMovement
      ? "Movement SLA"
      : isDeac
      ? "Deactivation SLA"
      : "Vacancy SLA";
    const days = b.days_elapsed ?? 0;

    return {
      id: b.id,
      storeName: `${b.account ?? "Store"} (${b.vcode ?? "General Staff"})`,
      category,
      group: b.account ?? "Retail Scope",
      owner: "Operations OM",
      breachCount: 1,
      aging: `${days}d`,
      actionLabel: isDeac ? "Review Deactivations" : isMovement ? "Review Movements" : "Inspect Lane",
      actionHref: isDeac || isMovement ? "/approvals" : "/vacancy",
    };
  });
}

export function useDashboardSlaBreaches(enabled = true) {
  return useQuery({
    queryKey: ["dashboard", "sla-breaches"],
    queryFn: fetchDashboardSlaBreaches,
    enabled,
    staleTime: 30000,
  });
}

export interface DashboardUnderstaffedStoreItem {
  id: string;
  storeName: string;
  group: string;
  actualHc: number;
  budgetedHc: number;
  openVacancies: number;
  assignedHrco: string;
  coveragePct: number;
}

export async function fetchDashboardUnderstaffedStores(): Promise<DashboardUnderstaffedStoreItem[]> {
  const supabase = createClient();
  const { data: vacancies, error } = await supabase
    .from("vacancies")
    .select(`
      id,
      store_id,
      hrco_name,
      stores (
        id,
        store_name,
        account_id,
        accounts (
          account_name,
          groups (
            group_name
          )
        )
      )
    `)
    .eq("status", "Open")
    .eq("is_archived", false)
    .is("suppressed_by_batch_id", null)
    .is("deleted_at", null)
    .not("store_id", "is", null);

  if (error || !vacancies) return [];

  const storeMap = new Map<string, DashboardUnderstaffedStoreItem>();

  type StoreRelation = {
    id?: string;
    store_name?: string | null;
    accounts?: {
      account_name?: string | null;
      groups?: {
        group_name?: string | null;
      } | null;
    } | null;
  } | null;

  for (const v of vacancies) {
    const s = v.stores as StoreRelation;
    if (!s || !s.id) continue;
    const storeId = s.id;
    const storeName = s.store_name ?? "Store";
    const acc = s.accounts;
    const groupName =
      acc?.groups?.group_name ?? acc?.account_name ?? "Retail Group";
    const hrco = v.hrco_name && v.hrco_name.trim().length > 0 ? v.hrco_name.trim() : "Unassigned";

    if (!storeMap.has(storeId)) {
      storeMap.set(storeId, {
        id: storeId,
        storeName,
        group: groupName,
        actualHc: 0,
        budgetedHc: 0,
        openVacancies: 0,
        assignedHrco: hrco,
        coveragePct: 0,
      });
    }

    const item = storeMap.get(storeId)!;
    item.openVacancies += 1;
    item.budgetedHc = item.actualHc + item.openVacancies;
    item.coveragePct =
      item.budgetedHc > 0 ? Math.round((item.actualHc / item.budgetedHc) * 100) : 0;
  }

  return Array.from(storeMap.values());
}

export function useDashboardUnderstaffedStores(enabled = true) {
  return useQuery({
    queryKey: ["dashboard", "understaffed-stores"],
    queryFn: fetchDashboardUnderstaffedStores,
    enabled,
    staleTime: 30000,
  });
}

// ---------------------------------------------------------------------------
// Data Team Executive & Encoder Queries (Phase 1 Web Parity)
// ---------------------------------------------------------------------------

export async function fetchPoolAccountId(): Promise<{
  id: string;
  accountName: string | null;
} | null> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("accounts")
    .select("id, account_name")
    .or("is_pool_account.eq.true,account_name.ilike.%moses hq%")
    .eq("is_active", true)
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("[PostgREST Schema Error] fetchPoolAccountId:", error);
    return null;
  }

  return data && typeof data.id === "string"
    ? {
        id: data.id,
        accountName: typeof data.account_name === "string" ? data.account_name : null,
      }
    : null;
}

export function usePoolAccountId() {
  return useQuery({
    queryKey: ["dashboard", "pool-account-id"],
    queryFn: fetchPoolAccountId,
    staleTime: 1000 * 60 * 30,
  });
}

export interface DashboardStoreAgingItem {
  store: string;
  daysOpen: number;
}

export async function fetchDashboardStoreAging(
  accountNames?: string[] | null,
  limit = 5
): Promise<DashboardStoreAgingItem[]> {
  if (Array.isArray(accountNames) && accountNames.length === 0) {
    return [];
  }

  const supabase = createClient();
  let query = supabase
    .from("v_dashboard_store_aging")
    .select("store, days_open");

  if (accountNames && accountNames.length > 0) {
    query = query.in("store", accountNames);
  }

  const { data, error } = await query.limit(limit);

  if (error) {
    console.error("[PostgREST Schema Error] fetchDashboardStoreAging:", error);
    return [];
  }

  return (data ?? []).map((row) => ({
    store: String(row.store ?? "Unknown").trim() || "Unknown",
    daysOpen: asCount(row.days_open),
  }));
}

export function useDashboardStoreAging(accountNames?: string[] | null, limit = 5) {
  return useQuery({
    queryKey: ["dashboard", "store-aging", accountNames ?? null, limit],
    queryFn: () => fetchDashboardStoreAging(accountNames, limit),
    staleTime: 30000,
  });
}

export interface DashboardAgingVacancyItem {
  vcode: string;
  status: string;
  accountName: string;
  hrcoName: string;
  daysOpen: number;
}

export async function fetchDashboardAgingVacancies(
  accountNames?: string[] | null
): Promise<DashboardAgingVacancyItem[]> {
  if (Array.isArray(accountNames) && accountNames.length === 0) {
    return [];
  }

  const supabase = createClient();
  let query = supabase
    .from("v_dashboard_aging_vacancies")
    .select("vcode, status, account_name, hrco_name, days_open");

  if (accountNames && accountNames.length > 0) {
    query = query.in("account_name", accountNames);
  }

  const { data, error } = await query.limit(100);

  if (error) {
    console.error("[PostgREST Schema Error] fetchDashboardAgingVacancies:", error);
    return [];
  }

  return (data ?? []).map((row) => ({
    vcode: String(row.vcode ?? "").trim(),
    status: String(row.status ?? "Open").trim() || "Open",
    accountName: String(row.account_name ?? "Unknown").trim() || "Unknown",
    hrcoName: String(row.hrco_name ?? "").trim() || "Unassigned",
    daysOpen: asCount(row.days_open),
  }));
}

export function useDashboardAgingVacancies(accountNames?: string[] | null) {
  return useQuery({
    queryKey: ["dashboard", "aging-vacancies", accountNames ?? null],
    queryFn: () => fetchDashboardAgingVacancies(accountNames),
    staleTime: 30000,
  });
}

export interface DashboardWorkforceDynamics {
  attritionRatePct: number;
  onLeaveCount: number;
  forDeactivationCount: number;
  resignedCount: number;
}

export async function fetchDashboardWorkforceDynamics(
  accountNames?: string[] | null
): Promise<DashboardWorkforceDynamics> {
  if (Array.isArray(accountNames) && accountNames.length === 0) {
    return {
      attritionRatePct: 0,
      onLeaveCount: 0,
      forDeactivationCount: 0,
      resignedCount: 0,
    };
  }

  const supabase = createClient();

  let onLeaveQuery = supabase
    .from("v_plantilla_safe")
    .select("id", { count: "exact", head: true })
    .eq("status", "On-Leave");

  let forDeacQuery = supabase
    .from("v_plantilla_safe")
    .select("id", { count: "exact", head: true })
    .eq("status", "For Deactivation");

  let resignedQuery = supabase
    .from("v_plantilla_safe")
    .select("id", { count: "exact", head: true })
    .eq("status", "Resigned");

  if (accountNames && accountNames.length > 0) {
    onLeaveQuery = onLeaveQuery.in("account", accountNames);
    forDeacQuery = forDeacQuery.in("account", accountNames);
    resignedQuery = resignedQuery.in("account", accountNames);
  }

  const [attritionRes, onLeaveRes, forDeacRes, resignedRes] = await Promise.all([
    supabase.from("vw_attrition_rate").select("*").maybeSingle(),
    onLeaveQuery,
    forDeacQuery,
    resignedQuery,
  ]);

  if (attritionRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardWorkforceDynamics(vw_attrition_rate):", attritionRes.error);
  }
  if (onLeaveRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardWorkforceDynamics(onLeave):", onLeaveRes.error);
  }
  if (forDeacRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardWorkforceDynamics(forDeactivation):", forDeacRes.error);
  }
  if (resignedRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardWorkforceDynamics(resigned):", resignedRes.error);
  }

  let attritionRatePct = 0;
  if (attritionRes.data && typeof attritionRes.data === "object") {
    const row = attritionRes.data as Record<string, unknown>;
    const candidate =
      asNumber(row.attrition_rate) ??
      asNumber(row.rate) ??
      Object.values(row).map(asNumber).find((v) => v !== null) ??
      null;
    if (candidate !== null) {
      attritionRatePct = Math.max(0, candidate);
    }
  }

  return {
    attritionRatePct,
    onLeaveCount: onLeaveRes.count ?? 0,
    forDeactivationCount: forDeacRes.count ?? 0,
    resignedCount: resignedRes.count ?? 0,
  };
}

export function useDashboardWorkforceDynamics(accountNames?: string[] | null) {
  return useQuery({
    queryKey: ["dashboard", "workforce-dynamics", accountNames ?? null],
    queryFn: () => fetchDashboardWorkforceDynamics(accountNames),
    staleTime: 60000,
  });
}

// ---------------------------------------------------------------------------
// Phase 2 Queries: Operations (OM, TL, ATL, HRCO) & Recruitment
// ---------------------------------------------------------------------------

export interface DashboardHrcoBreakdownItem {
  hrco: string;
  vacant: number;
  active: number;
  required: number;
  mfr: number;
  mfrPct: number;
}

export async function fetchDashboardHrcoBreakdown(): Promise<DashboardHrcoBreakdownItem[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("v_dashboard_hrco_breakdown")
    .select("hrco, vacant, active, required, mfr");

  if (error) {
    console.error("[PostgREST Schema Error] fetchDashboardHrcoBreakdown:", error);
    return [];
  }

  return (data ?? []).map((row) => {
    const active = asCount(row.active);
    const vacant = asCount(row.vacant);
    const required = asCount(row.required);
    const rawMfr = asNumber(row.mfr);
    const mfr = rawMfr ?? (required > 0 ? active / required : 1.0);
    const clampedMfr = Math.min(1, Math.max(0, mfr));
    const mfrPct = Math.round(clampedMfr * 1000) / 10;

    return {
      hrco: String(row.hrco ?? "Unassigned").trim() || "Unassigned",
      vacant,
      active,
      required,
      mfr: clampedMfr,
      mfrPct,
    };
  });
}

export function useDashboardHrcoBreakdown(enabled = true) {
  return useQuery({
    queryKey: ["dashboard", "hrco-breakdown"],
    queryFn: fetchDashboardHrcoBreakdown,
    staleTime: 30000,
    enabled,
  });
}

export interface DashboardAccountMfrItem {
  account: string;
  active: number;
  pipeline: number;
  vacancies: number;
  required: number;
  mfr: number;
  mfrPct: number;
}

export async function fetchDashboardAccountMfrBreakdown(
  accountNames?: string[] | null
): Promise<DashboardAccountMfrItem[]> {
  if (Array.isArray(accountNames) && accountNames.length === 0) {
    return [];
  }

  const supabase = createClient();
  let query = supabase
    .from("v_dashboard_account_mfr_breakdown")
    .select("account, active, pipeline, vacancies, required, mfr");

  if (accountNames && accountNames.length > 0) {
    query = query.in("account", accountNames);
  }

  const { data, error } = await query;

  if (error) {
    console.error("[PostgREST Schema Error] fetchDashboardAccountMfrBreakdown:", error);
    return [];
  }

  return (data ?? []).map((row) => {
    const active = asCount(row.active);
    const pipeline = asCount(row.pipeline);
    const vacancies = asCount(row.vacancies);
    const required = asCount(row.required);
    const rawMfr = asNumber(row.mfr);
    const mfr = rawMfr ?? (required > 0 ? (active + pipeline) / required : 1.0);
    const clampedMfr = Math.min(1, Math.max(0, mfr));
    const mfrPct = Math.round(clampedMfr * 1000) / 10;

    return {
      account: String(row.account ?? "Unknown").trim() || "Unknown",
      active,
      pipeline,
      vacancies,
      required,
      mfr: clampedMfr,
      mfrPct,
    };
  });
}

export function useDashboardAccountMfrBreakdown(
  accountNames?: string[] | null,
  enabled = true
) {
  return useQuery({
    queryKey: ["dashboard", "account-mfr-breakdown", accountNames ?? null],
    queryFn: () => fetchDashboardAccountMfrBreakdown(accountNames),
    staleTime: 30000,
    enabled,
  });
}

export interface DashboardApplicantFunnel {
  newApplicants: number;
  forInterview: number;
  endorsedToOps: number;
  confirmedOnboard: number;
  backoutApplicants: number;
}

export async function fetchDashboardApplicantFunnel(): Promise<DashboardApplicantFunnel> {
  const supabase = createClient();

  const buildBase = () =>
    supabase
      .from("applicants")
      .select("id", { count: "exact", head: true })
      .eq("is_archived", false)
      .is("suppressed_by_batch_id", null);

  const [newRes, interviewRes, endorsedRes, onboardRes, backoutRes] =
    await Promise.all([
      buildBase().eq("status", "New"),
      buildBase().eq("status", "For Interview"),
      buildBase().in("status", ["Endorsed to Ops", "Endorsed"]),
      buildBase().in("status", ["Confirmed Onboard", "Hired"]),
      buildBase().eq("status", "Backout"),
    ]);

  if (newRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardApplicantFunnel(New):", newRes.error);
  }
  if (interviewRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardApplicantFunnel(For Interview):", interviewRes.error);
  }
  if (endorsedRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardApplicantFunnel(Endorsed to Ops):", endorsedRes.error);
  }
  if (onboardRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardApplicantFunnel(Confirmed Onboard):", onboardRes.error);
  }
  if (backoutRes.error) {
    console.error("[PostgREST Schema Error] fetchDashboardApplicantFunnel(Backout):", backoutRes.error);
  }

  return {
    newApplicants: newRes.count ?? 0,
    forInterview: interviewRes.count ?? 0,
    endorsedToOps: endorsedRes.count ?? 0,
    confirmedOnboard: onboardRes.count ?? 0,
    backoutApplicants: backoutRes.count ?? 0,
  };
}

export function useDashboardApplicantFunnel(enabled = true) {
  return useQuery({
    queryKey: ["dashboard", "applicant-funnel"],
    queryFn: fetchDashboardApplicantFunnel,
    staleTime: 30000,
    enabled,
  });
}

export function useDashboardHrEmplocSummary(
  params?: { groupId?: string | null; accountId?: string | null },
  enabled = true
): UseQueryResult<HrEmplocSummary, Error> {
  return useQuery({
    queryKey: [
      "dashboard",
      "hr-emploc-summary",
      params?.groupId ?? null,
      params?.accountId ?? null,
    ],
    queryFn: () =>
      getWebHrEmplocSummary({
        groupId: params?.groupId ?? undefined,
        accountId: params?.accountId ?? undefined,
      }),
    staleTime: 30000,
    enabled,
  });
}

