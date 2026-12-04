import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createClient } from "@/lib/supabase/client";
import { formatPersonName } from "@/lib/utils/formatName";
import { formatPosition } from "@/lib/utils/displayText";
import {
  approvePlantillaImportRollback,
  rejectPlantillaImportRollback,
  approveVacancyImportRollback,
  fetchPlantillaImportBatches,
  fetchVacancyImportBatches,
} from "@/lib/queries/dataControl";

export type RequestCategoryKey =
  | "new_stores"
  | "headcount"
  | "account_requests"
  | "coverage"
  | "vacancy_closures"
  | "hr_emploc_deletions"
  | "deactivations"
  | "applicant_movements"
  | "relievers"
  | "account_archives"
  | "rollbacks"
  | "position_requests";

export interface RequestCategoryConfig {
  key: RequestCategoryKey;
  label: string;
  description: string;
  tableName: string;
}

export const REQUEST_CATEGORIES: RequestCategoryConfig[] = [
  {
    key: "account_archives",
    label: "Account Archives",
    description: "Billing account retirement and archive approval queue",
    tableName: "notifications",
  },
  {
    key: "account_requests",
    label: "Account Sign-Ups",
    description: "Staff and user registration approval and access provisioning queue",
    tableName: "account_requests",
  },
  {
    key: "applicant_movements",
    label: "Applicant Movements",
    description: "Cross-store applicant transfers, swap approvals, and slot reassignment",
    tableName: "applicant_movement_requests",
  },
  {
    key: "coverage",
    label: "Coverage",
    description: "Roving store allocation groups and roving schedule requests",
    tableName: "coverage_requests",
  },
  {
    key: "deactivations",
    label: "Deactivations",
    description: "Employee separation clearance, backouts, and deactivation requests",
    tableName: "v_deactivation_requests",
  },
  {
    key: "headcount",
    label: "Headcount",
    description: "Quota amendments, replacements, relievers, and capacity expansions",
    tableName: "headcount_requests",
  },
  {
    key: "hr_emploc_deletions",
    label: "HR Emploc Deletions",
    description: "Employee location link and assignment expungement requests",
    tableName: "hr_emploc_deletion_requests",
  },
  {
    key: "new_stores",
    label: "New Stores",
    description: "Store registry additions and branch onboarding requests",
    tableName: "new_store_requests",
  },
  {
    key: "position_requests",
    label: "Position Requests",
    description: "Account-specific unlisted position master-data requests and standardization",
    tableName: "account_position_requests",
  },
  {
    key: "relievers",
    label: "Relievers",
    description: "Temporary reliever pool deployments and workforce coverage",
    tableName: "v_workforce_assignment_request_queue",
  },
  {
    key: "rollbacks",
    label: "Rollbacks",
    description: "Import batch rollback requests and operational reversal queue",
    tableName: "plantilla_import_batches",
  },
  {
    key: "vacancy_closures",
    label: "Vacancy Closures",
    description: "Position requisition retirement and closed-slot clearance requests",
    tableName: "vacancy_closure_requests",
  },
];

export type RequestCategoryCounts = Record<RequestCategoryKey, number>;

export type ApprovalStatusTab = "pending" | "approved" | "rejected";

export type RequestStatusCounts = {
  pending: number;
  approved: number;
  rejected: number;
};

export interface RequestPaginationParams {
  page?: number;
  limit?: number;
}

function applyPagination<T extends { range: (from: number, to: number) => T }>(
  query: T,
  pagination?: RequestPaginationParams
): T {
  if (pagination?.page && pagination?.limit) {
    const page = Math.max(1, Math.trunc(pagination.page));
    const limit = Math.max(1, Math.trunc(pagination.limit));
    const offset = (page - 1) * limit;
    return query.range(offset, offset + limit - 1);
  }
  return query;
}

export type HeadcountRequestItem = {
  id: string;
  requestType: string;
  isQuotaAmendment: boolean;
  targetVcode: string | null;
  previousTarget: number | null;
  proposedTarget: number | null;
  delta: number | null;
  isExpansion: boolean;
  isReduction: boolean;
  headcountNeeded: number;
  reason: string | null;
  urgency: string | null;
  status: string;
  accountId: string | null;
  storeId: string | null;
  positionId: string | null;
  proposedPositionTitle: string | null;
  storeName: string | null;
  accountName: string | null;
  positionName: string | null;
  groupName: string | null;
  requestedByName: string | null;
  requestedByRole: string | null;
  requestedAt: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewerRemarks: string | null;
  createdAt: string;
  workforceType: string | null;
  employmentType: string | null;
  createdVcode: string | null;
  createdVcodes: string[] | null;
  vacancyCreated: boolean;
};

export type RequestErrorKind = "unauthorized" | "validation" | "not_found" | "generic";

export class RequestDataError extends Error {
  kind: RequestErrorKind;

  constructor(kind: RequestErrorKind, message: string) {
    super(message);
    this.name = "RequestDataError";
    this.kind = kind;
  }
}

/**
 * Fetches live pending request counts across all 8 module categories.
 * Fails safely per category so blocked tables return 0 rather than crashing.
 */
export async function fetchRequestCategoryCounts(): Promise<RequestCategoryCounts> {
  const supabase = createClient();

  const results: RequestCategoryCounts = {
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
    position_requests: 0,
  };

  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) {
    return results;
  }

  const countItem = async (
    key: RequestCategoryKey,
    queryPromise: PromiseLike<{ count: number | null }>
  ): Promise<{ key: RequestCategoryKey; count: number }> => {
    try {
      const res = await queryPromise;
      return { key, count: res.count ?? 0 };
    } catch {
      return { key, count: 0 };
    }
  };

  const countPromises = [
    // 1. New Stores (Option 1: includes roving requisitions with new doors)
    countItem(
      "new_stores",
      fetchNewStoreCounts().then((c) => ({ count: c.pending }))
    ),

    // 2. Headcount (Option 1: standard headcount requests excluding new door clusters)
    countItem(
      "headcount",
      fetchHeadcountCounts().then((c) => ({ count: c.pending }))
    ),

    // 3. Account Sign-Up Requests (Preserved across QA Reset)
    countItem(
      "account_requests",
      supabase
        .from("account_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 4. Coverage (Roving Coverage Groups)
    countItem(
      "coverage",
      supabase
        .from("coverage_requests")
        .select("id", { count: "exact", head: true })
        .is("archived_at", null)
        .in("status", ["pending", "draft"])
    ),

    // 5. Relievers (Workforce Pool Reliever Endorsements)
    countItem(
      "relievers",
      supabase
        .from("v_workforce_assignment_request_queue")
        .select("request_id", { count: "exact", head: true })
        .in("status", ["Pending", "pending", "For Review", "for review"])
    ),

    // 6. Vacancy Closures
    countItem(
      "vacancy_closures",
      supabase
        .from("vacancy_closure_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 7. HR Emploc Deletions
    countItem(
      "hr_emploc_deletions",
      supabase
        .from("hr_emploc_deletion_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 8. Deactivations
    countItem(
      "deactivations",
      supabase
        .from("v_deactivation_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 9. Applicant Movements
    countItem(
      "applicant_movements",
      supabase
        .from("applicant_movement_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 10. Account Archives
    countItem(
      "account_archives",
      supabase
        .from("notifications")
        .select("id", { count: "exact", head: true })
        .eq("event_type", "account_archive_request")
        .eq("is_archived", false)
    ),

    // 12. Position Requests (Data Team standardization queue)
    countItem(
      "position_requests",
      supabase
        .from("account_position_requests")
        .select("id", { count: "exact", head: true })
        .ilike("status", "pending")
    ),

    // 11. Rollbacks
    countItem(
      "rollbacks",
      (async () => {
        try {
          const [pRes, vRes] = await Promise.all([
            supabase
              .from("plantilla_import_batches")
              .select("id", { count: "exact", head: true })
              .eq("rollback_status", "requested"),
            supabase
              .from("vacancy_import_batches")
              .select("id", { count: "exact", head: true })
              .eq("rollback_status", "requested"),
          ]);
          return { count: (pRes.count ?? 0) + (vRes.count ?? 0) };
        } catch {
          return { count: 0 };
        }
      })()
    ),
  ];

  const settled = await Promise.all(countPromises);
  for (const item of settled) {
    results[item.key] = item.count;
  }

  return results;

  return results;
}

export const getRequestSummaryCounters = fetchRequestCategoryCounts;

/**
 * Fetches headcount requests including quota amendment requests, filtered by status tab.
 */
export async function fetchHeadcountRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<HeadcountRequestItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("headcount_requests")
    .select(`
      id,
      request_type,
      status,
      target_vcode,
      previous_target,
      proposed_target,
      headcount_needed,
      reason,
      urgency,
      account_id,
      store_id,
      position_id,
      proposed_position_title,
      account_name_snapshot,
      store_name_snapshot,
      position_name_snapshot,
      group_name_snapshot,
      requested_by_name,
      requested_by_role,
      requested_at,
      reviewed_by_name,
      reviewed_at,
      reviewer_remarks,
      created_at,
      workforce_type,
      employment_type,
      created_vcode,
      created_vcodes,
      vacancy_created,
      hc_request_stores (
        id,
        is_new_store,
        store_name,
        store_name_snapshot
      )
    `)
    .eq("is_archived", false);

  if (tab === "pending") {
    query = query.or("status.ilike.pending,status.ilike.under_review");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed,status.ilike.approved_pending_vcode");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.cancelled");
  }

  const { data, error } = await query
    .eq("is_archived", false)
    .order("created_at", { ascending: false });

  if (error) {
    console.error("[fetchHeadcountRequests] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  // Filter out requests that carry new doors (routed to New Stores queue under Option 1)
  const filteredRows = (data ?? []).filter((row) => {
    const stores = (row.hc_request_stores || []) as Array<{ is_new_store?: boolean }>;
    return !stores.some((s) => s.is_new_store);
  });

  const pagedRows = pagination
    ? filteredRows.slice(
        ((pagination.page ?? 1) - 1) * (pagination.limit ?? 10),
        ((pagination.page ?? 1) - 1) * (pagination.limit ?? 10) + (pagination.limit ?? 10)
      )
    : filteredRows;

  return pagedRows.map((row) => {
    const rawType = (row.request_type ?? "").trim();
    const isQuotaAmendment =
      rawType.toLowerCase().includes("quota") ||
      rawType.toLowerCase().includes("amendment") ||
      !!row.target_vcode;

    const previousTarget =
      row.previous_target !== null && row.previous_target !== undefined
        ? Number(row.previous_target)
        : null;

    const proposedTarget =
      row.proposed_target !== null && row.proposed_target !== undefined
        ? Number(row.proposed_target)
        : null;

    let delta: number | null = null;
    let isExpansion = false;
    let isReduction = false;

    if (previousTarget !== null && proposedTarget !== null) {
      delta = proposedTarget - previousTarget;
      isExpansion = delta > 0;
      isReduction = delta < 0;
    }

    const rovingStores = (row.hc_request_stores || []) as Array<{
      id: string;
      store_name?: string | null;
      store_name_snapshot?: string | null;
      is_new_store?: boolean;
    }>;
    const existingStores = rovingStores
      .map((s) => s.store_name || s.store_name_snapshot)
      .filter(Boolean)
      .join(", ");

    return {
      id: row.id,
      requestType: rawType || (isQuotaAmendment ? "Quota Amendment" : "Additional Headcount"),
      isQuotaAmendment,
      targetVcode: row.target_vcode ?? null,
      previousTarget,
      proposedTarget,
      delta,
      isExpansion,
      isReduction,
      headcountNeeded: Number(row.headcount_needed ?? 1),
      reason: row.reason ?? null,
      urgency: row.urgency ?? null,
      status: row.status ?? "pending",
      accountId: row.account_id ?? null,
      storeId: row.store_id ?? null,
      positionId: row.position_id ?? null,
      proposedPositionTitle: row.proposed_position_title ?? null,
      storeName: row.store_name_snapshot || existingStores || null,
      accountName: row.account_name_snapshot ?? null,
      positionName: row.position_name_snapshot ?? null,
      groupName: row.group_name_snapshot ?? null,
      requestedByName: row.requested_by_name ?? null,
      requestedByRole: row.requested_by_role ?? null,
      requestedAt: row.requested_at ?? row.created_at,
      reviewedByName: row.reviewed_by_name ?? null,
      reviewedAt: row.reviewed_at ?? null,
      reviewerRemarks: row.reviewer_remarks ?? null,
      createdAt: row.created_at,
      workforceType: row.workforce_type ?? null,
      employmentType: row.employment_type ?? null,
      createdVcode: row.created_vcode ?? null,
      createdVcodes: Array.isArray(row.created_vcodes) ? row.created_vcodes : null,
      vacancyCreated: Boolean(row.vacancy_created),
      rovingStores: rovingStores.map((s) => ({
        id: s.id,
        store_name: s.store_name || s.store_name_snapshot || null,
        is_new_store: Boolean(s.is_new_store),
      })),
    };
  });
}

export const fetchPendingHeadcountRequests = () => fetchHeadcountRequests("pending");

export async function fetchHeadcountCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("headcount_requests")
    .select("status, hc_request_stores(id, is_new_store)")
    .eq("is_archived", false);
  if (error) {
    console.error("[fetchHeadcountCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    // Exclude requests that carry new doors (routed to New Stores queue under Option 1)
    const stores = (row.hc_request_stores || []) as Array<{ is_new_store?: boolean }>;
    if (stores.some((s) => s.is_new_store)) continue;

    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "under_review") pending++;
    else if (s === "approved" || s === "completed" || s === "approved_pending_vcode") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }
  return { pending, approved, rejected };
}

export type ApproveHeadcountParams = {
  requestId: string;
  remarks?: string;
  isQuotaAmendment?: boolean;
};

export type RejectHeadcountParams = {
  requestId: string;
  remarks?: string;
};

/**
 * Approves a headcount request in-place.
 * For Quota Amendments, executes approve_headcount_amendment_request which triggers authoritative quota revision.
 * For standard requests, executes approve_headcount_request.
 */
export async function approveHeadcountRequest({
  requestId,
  remarks,
  isQuotaAmendment,
}: ApproveHeadcountParams) {
  const supabase = createClient();
  const trimmedRemarks = remarks?.trim() || "";

  if (isQuotaAmendment) {
    const { data, error } = await supabase.rpc("approve_headcount_amendment_request", {
      p_request_id: requestId,
      p_remarks: trimmedRemarks,
    });

    if (error) {
      if (error.code === "42501") {
        throw new RequestDataError(
          "unauthorized",
          error.message || "Unauthorized: Only Data Team and Admin roles may approve quota amendments.",
        );
      }
      if (error.code === "22023") {
        throw new RequestDataError("validation", error.message);
      }
      if (error.code === "P0002") {
        throw new RequestDataError("not_found", error.message || "Headcount request not found.");
      }
      throw new RequestDataError("generic", error.message);
    }

    return data;
  }

  // Standard Headcount request approval
  // Phase 1: approve_headcount_request
  const { data: phase1Data, error: phase1Error } = await supabase.rpc("approve_headcount_request", {
    p_request_id: requestId,
    p_remarks: trimmedRemarks,
  });

  if (phase1Error) {
    if (phase1Error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        phase1Error.message || "Unauthorized: Only Administrators may approve headcount requests.",
      );
    }
    throw new RequestDataError("generic", phase1Error.message);
  }

  if (phase1Data && typeof phase1Data === "object" && (phase1Data as { ok?: boolean }).ok === false) {
    const errPayload = phase1Data as { message?: string; error?: string };
    throw new RequestDataError(
      "generic",
      errPayload.message || errPayload.error || "Failed to approve headcount request",
    );
  }

  // Phase 2: create_plantilla_slot_from_request immediately for standard headcount requests
  const { data: phase2Data, error: phase2Error } = await supabase.rpc("create_plantilla_slot_from_request", {
    p_request_id: requestId,
  });

  if (phase2Error) {
    console.error("[approveHeadcountRequest] Phase 2 slot creation error:", phase2Error);
    if (phase2Error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        phase2Error.message || "Unauthorized: Only Administrators may create plantilla slots.",
      );
    }
    throw new RequestDataError("generic", phase2Error.message);
  }

  if (phase2Data && typeof phase2Data === "object" && (phase2Data as { ok?: boolean }).ok === false) {
    console.error("[approveHeadcountRequest] Phase 2 returned error:", phase2Data);
    throw new RequestDataError(
      "generic",
      (phase2Data as { error?: string }).error || "Failed to create plantilla slot from request",
    );
  }

  return {
    phase1: phase1Data,
    phase2: phase2Data,
  };
}

/**
 * Creates plantilla slot(s) and mints VCodes for an approved headcount request.
 * Resolves legacy or pending-vcode approved headcount requests in one click.
 */
export async function generateVcodeFromHeadcountRequest(requestId: string) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("create_plantilla_slot_from_request", {
    p_request_id: requestId,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Administrators may create plantilla slots.",
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  if (data && typeof data === "object" && (data as { ok?: boolean }).ok === false) {
    throw new RequestDataError(
      "generic",
      (data as { error?: string }).error || "Failed to create plantilla slot from request",
    );
  }

  return data;
}

/**
 * Rejects a headcount request in-place.
 * Executes reject_headcount_request RPC.
 */
export async function rejectHeadcountRequest({
  requestId,
  remarks,
}: RejectHeadcountParams) {
  const supabase = createClient();
  const trimmedRemarks = remarks?.trim() || "";

  const { data, error } = await supabase.rpc("reject_headcount_request", {
    p_request_id: requestId,
    p_remarks: trimmedRemarks,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Administrators may reject requests.",
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

// ─── React Query Hooks ───────────────────────────────────────────────────────

export function useRequestCategoryCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["request-category-counts"],
    queryFn: () => fetchRequestCategoryCounts(),
    enabled: options?.enabled ?? true,
    refetchInterval: 120000, // 2m polling
  });
}

export function useHeadcountRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["headcount-requests", tab, pagination],
    queryFn: () => fetchHeadcountRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingHeadcountRequests = () => useHeadcountRequests("pending");

export function useHeadcountCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["headcount-counts"],
    queryFn: () => fetchHeadcountCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useApproveHeadcountRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ApproveHeadcountParams) => approveHeadcountRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-detail"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["quota-details"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export function useGenerateVcodeFromHeadcountRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (requestId: string) => generateVcodeFromHeadcountRequest(requestId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-detail"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["quota-details"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
    },
  });
}

export function useRejectHeadcountRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: RejectHeadcountParams) => rejectHeadcountRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["quota-details"] });
    },
  });
}

export interface HeadcountStoreInput {
  store_id?: string | null;
  store_name?: string;
  area_province?: string;
  area_city?: string;
  island_group?: string;
  is_new_store?: boolean;
}

export interface SubmitHeadcountRequestInput {
  account_id: string | null;
  proposed_mother_account_name?: string | null;
  account_name?: string;
  position_id: string | null;
  proposed_position_title?: string | null;
  position_name?: string;
  workforce_type: "stationary" | "roving" | "floating";
  employment_type: "Stationary" | "Roving" | "Floating";
  request_type:
    | "Additional Headcount"
    | "Replacement"
    | "Reliever"
    | "Commando"
    | "HC Reduction";
  headcount_needed: number;
  reason: string;
  vacant_date?: string | null;
  target_fill_date?: string | null;
  urgency?: "Low" | "Medium" | "High" | "Critical";
  store_id?: string | null;
  store_name?: string | null;
  area_province?: string | null;
  area_city?: string | null;
  store_ids?: string[];
  stores?: (string | HeadcountStoreInput)[];
  source_new_store_request_id?: string | null;
  coverage_group_id?: string | null;
}

export interface HcRequestStoreItem {
  id: string;
  store_id: string | null;
  store_name: string;
  province: string | null;
  city: string | null;
  island_group: string | null;
  is_new_store: boolean;
  created_store_id: string | null;
  sort_order: number;
}

export interface SubmitHeadcountRequestResult {
  ok: boolean;
  request_id: string;
  status: string;
  workforce_type?: string;
  store_count?: number;
  island_group?: string | null;
  error?: string;
  message?: string;
}

export async function submitHeadcountRequest(
  input: SubmitHeadcountRequestInput
): Promise<SubmitHeadcountRequestResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("submit_headcount_request", {
    p_input: input,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Operations roles and Admins may submit headcount requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  if (!data?.ok) {
    const errorMsg =
      data?.message ||
      (data?.error === "invalid_reference" && data?.field
        ? `Invalid reference: ${data.field}`
        : data?.error) ||
      "Submission rejected.";
    throw new RequestDataError("validation", errorMsg);
  }

  return data as SubmitHeadcountRequestResult;
}

export function useSubmitHeadcountRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SubmitHeadcountRequestInput) => submitHeadcountRequest(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["store-staffing"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
    },
  });
}

export interface ActivePositionOption {
  id: string;
  name: string;
}

export async function fetchActivePositions(): Promise<ActivePositionOption[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("positions")
    .select("id, position_name")
    .eq("is_active", true)
    .order("position_name", { ascending: true });

  if (error) {
    console.error("[PostgREST Schema Error] fetchActivePositions failed:", error);
    throw new RequestDataError("generic", error.message);
  }

  return (data ?? []).map((p) => ({
    id: p.id,
    name: formatPosition(p.position_name),
  }));
}

export function useActivePositions(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["active-positions"],
    queryFn: fetchActivePositions,
    staleTime: 1000 * 60 * 5,
    enabled: options?.enabled ?? true,
  });
}

export interface ResolveProposedMasterDataInput {
  requestType: "headcount_request" | "new_store_request";
  requestId: string;
  officialName: string;
}

export interface ResolveProposedMasterDataResult {
  request_type: "headcount_request" | "new_store_request";
  request_id: string;
  resolved_id: string;
  resolved_name: string;
}

export async function resolveProposedMasterData({
  requestType,
  requestId,
  officialName,
}: ResolveProposedMasterDataInput): Promise<ResolveProposedMasterDataResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("resolve_proposed_master_data", {
    p_request_type: requestType,
    p_request_id: requestId,
    p_official_name: officialName,
  });

  if (error) {
    console.error("[PostgREST Schema Error] resolve_proposed_master_data failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", error.message);
    }
    if (error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    if (error.code === "P0002") {
      throw new RequestDataError("not_found", error.message);
    }
    throw new RequestDataError("generic", error.message);
  }

  return data as ResolveProposedMasterDataResult;
}

export function useResolveProposedMasterData() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: ResolveProposedMasterDataInput) =>
      resolveProposedMasterData(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["my-requests"] });
      queryClient.invalidateQueries({ queryKey: ["active-positions"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-modal-master-data"] });
      queryClient.invalidateQueries({ queryKey: ["requests", "headcount-master-data"] });
    },
  });
}

/**
 * Fetch roving stores associated with a headcount request.
 */
export async function fetchHcRequestStores(requestId: string): Promise<HcRequestStoreItem[]> {
  if (!requestId?.trim()) return [];
  const supabase = createClient();
  const { data, error } = await supabase.rpc("get_hc_request_stores", {
    p_request_id: requestId,
  });

  if (error) {
    console.error("[PostgREST Schema Error] get_hc_request_stores failed:", error);
    throw new RequestDataError("generic", error.message);
  }

  return (data as HcRequestStoreItem[]) || [];
}

export function useHcRequestStores(
  requestId?: string | null,
  options?: { enabled?: boolean }
) {
  const cleanId = requestId?.trim() || null;
  return useQuery({
    queryKey: ["hc-request-stores", cleanId],
    queryFn: () => (cleanId ? fetchHcRequestStores(cleanId) : Promise.resolve([])),
    enabled: (options?.enabled ?? true) && Boolean(cleanId),
    staleTime: 1000 * 60 * 5,
  });
}

export interface HeadcountAccountOption {
  id: string;
  name: string;
}

export interface HeadcountStoreOption {
  id: string;
  store_name: string;
  area_city?: string | null;
  area_province?: string | null;
  province?: string | null;
  island_group?: string | null;
  account_id?: string | null;
  is_active?: boolean;
}

export interface HeadcountPositionOption {
  id: string;
  position_name: string;
  position_code?: string | null;
}

export interface HeadcountRecentRequestOption {
  id: string;
  store_id?: string | null;
  store_name_snapshot?: string | null;
  position_id?: string | null;
  position_name_snapshot?: string | null;
  headcount_needed?: number;
  employment_type?: string | null;
  vacant_date?: string | null;
  status?: string | null;
  request_type?: string | null;
}

export interface HeadcountModalMasterData {
  stores: HeadcountStoreOption[];
  positions: HeadcountPositionOption[];
  provinces: string[];
  isRecruitmentFreezeActive: boolean;
  recentRequests: HeadcountRecentRequestOption[];
}

export async function fetchAvailableHeadcountAccounts(): Promise<HeadcountAccountOption[]> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("accounts")
    .select("id, account_name")
    .eq("is_active", true)
    .order("account_name");

  if (error) {
    console.error("[PostgREST Schema Error] fetchAvailableHeadcountAccounts failed:", error);
    throw error;
  }

  return (data ?? []).map((d) => ({ id: d.id, name: d.account_name }));
}

export function useAvailableHeadcountAccounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["accounts", "headcount-available"],
    queryFn: fetchAvailableHeadcountAccounts,
    staleTime: 1000 * 60 * 10,
    enabled: options?.enabled ?? true,
  });
}

export async function fetchHeadcountModalMasterData(
  accountId: string
): Promise<HeadcountModalMasterData> {
  if (!accountId) {
    return {
      stores: [],
      positions: [],
      provinces: [],
      isRecruitmentFreezeActive: false,
      recentRequests: [],
    };
  }

  const supabase = createClient();

  // 1. Fetch stores (hardened with strict 3-way active + non-archived guard)
  const storesQuery = supabase
    .from("stores")
    .select("id, store_name, area_city, area_province, province, island_group, is_active, account_id, status, is_archived")
    .eq("account_id", accountId)
    .eq("is_active", true)
    .eq("status", "active")
    .or("is_archived.is.null,is_archived.eq.false")
    .order("store_name");

  // 2. Fetch positions via RPC
  const positionsRpc = supabase.rpc("get_positions_by_account", {
    p_account_id: accountId,
  });

  // 3. Fetch provinces
  const provincesQuery = supabase
    .from("ref_locations")
    .select("province")
    .eq("is_active", true)
    .order("province", { ascending: true });

  // 4. Check recruitment freeze
  const freezeRpc = supabase.rpc("fn_check_freeze_active", {
    p_freeze_key: "recruitment_freeze",
  });

  // 5. Fetch recent requests for duplicate warning
  const recentRequestsQuery = supabase
    .from("headcount_requests")
    .select(
      "id, store_id, store_name_snapshot, position_id, position_name_snapshot, headcount_needed, employment_type, vacant_date, status, request_type"
    )
    .eq("account_id", accountId)
    .order("created_at", { ascending: false })
    .limit(30);

  const [storesRes, positionsRes, provincesRes, freezeRes, recentRes] =
    await Promise.allSettled([
      storesQuery,
      positionsRpc,
      provincesQuery,
      freezeRpc,
      recentRequestsQuery,
    ]);

  let loadedStores: HeadcountStoreOption[] = [];
  if (storesRes.status === "fulfilled" && !storesRes.value.error && storesRes.value.data) {
    loadedStores = storesRes.value.data as HeadcountStoreOption[];
  }

  const loadedPositions: HeadcountPositionOption[] = [];
  if (positionsRes.status === "fulfilled" && !positionsRes.value.error && positionsRes.value.data) {
    const rows = positionsRes.value.data as {
      position_id: string;
      position_name: string;
      position_code?: string;
    }[];
    const seenPos = new Set<string>();
    for (const r of rows) {
      const formatted = formatPosition(r.position_name);
      const key = formatted.toLowerCase();
      if (!seenPos.has(key)) {
        seenPos.add(key);
        loadedPositions.push({
          id: r.position_id,
          position_name: formatted,
          position_code: r.position_code,
        });
      }
    }
  } else {
    // Fallback to table query
    const { data: posData } = await supabase
      .from("positions")
      .select("id, position_name")
      .eq("is_active", true)
      .order("position_name");
    if (posData && posData.length > 0) {
      const seenPos = new Set<string>();
      for (const p of posData) {
        const formatted = formatPosition(p.position_name);
        const key = formatted.toLowerCase();
        if (!seenPos.has(key)) {
          seenPos.add(key);
          loadedPositions.push({
            id: p.id,
            position_name: formatted,
          });
        }
      }
    }
  }

  let loadedProvinces: string[] = [];
  if (provincesRes.status === "fulfilled" && !provincesRes.value.error && provincesRes.value.data) {
    const rawProvinces = provincesRes.value.data.map(
      (p: { province: string | null }) => p.province?.trim() || ""
    );
    const uniqueProvincesMap = new Map<string, string>();
    rawProvinces.filter(Boolean).forEach((p: string) => {
      const key = p.toLowerCase();
      if (!uniqueProvincesMap.has(key)) {
        uniqueProvincesMap.set(key, p);
      }
    });
    const uniqueProvinces = Array.from(uniqueProvincesMap.values()).sort((a, b) =>
      a.localeCompare(b)
    );
    const mmIndex = uniqueProvinces.findIndex(
      (p) => p.toLowerCase() === "metro manila"
    );
    if (mmIndex > 0) {
      const mm = uniqueProvinces.splice(mmIndex, 1)[0];
      uniqueProvinces.unshift(mm);
    }
    loadedProvinces = uniqueProvinces;
  } else {
    const storeProvincesMap = new Map<string, string>();
    loadedStores.forEach((s) => {
      const p = (s.province || s.area_province || "").trim();
      if (p && !storeProvincesMap.has(p.toLowerCase())) {
        storeProvincesMap.set(p.toLowerCase(), p);
      }
    });
    loadedProvinces = Array.from(storeProvincesMap.values()).sort((a, b) =>
      a.localeCompare(b)
    );
  }

  const isRecruitmentFreezeActive =
    freezeRes.status === "fulfilled" && !freezeRes.value.error
      ? freezeRes.value.data === true
      : false;

  const recentRequests =
    recentRes.status === "fulfilled" && !recentRes.value.error && recentRes.value.data
      ? (recentRes.value.data as HeadcountRecentRequestOption[])
      : [];

  return {
    stores: loadedStores,
    positions: loadedPositions,
    provinces: loadedProvinces,
    isRecruitmentFreezeActive,
    recentRequests,
  };
}

export function useHeadcountModalMasterData(
  accountId?: string | null,
  options?: { enabled?: boolean }
) {
  const cleanAccountId = accountId || null;
  return useQuery({
    queryKey: ["requests", "headcount-master-data", cleanAccountId],
    queryFn: () =>
      cleanAccountId
        ? fetchHeadcountModalMasterData(cleanAccountId)
        : Promise.resolve({
            stores: [],
            positions: [],
            provinces: [],
            isRecruitmentFreezeActive: false,
            recentRequests: [],
          }),
    staleTime: 1000 * 60 * 5, // 5 minutes
    enabled: (options?.enabled ?? true) && Boolean(cleanAccountId),
  });
}

// ─── New Store Requests ──────────────────────────────────────────────────────

export type NewStoreRequestItem = {
  id: string;
  storeName: string;
  province: string;
  city: string;
  accountId: string | null;
  accountName: string;
  proposedMotherAccountName?: string | null;
  groupId: string | null;
  groupName: string | null;
  position: string | null;
  requestedHc: number | null;
  reason: string;
  status: string;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  reviewedBy: string | null;
  reviewedByName: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  createdAt: string;
  requestType?: "new_store" | "reactivation" | null;
  storeId?: string | null;
  existingVcode?: string | null;
  isHeadcountRovingCluster?: boolean;
  rovingStores?: Array<{
    store_name: string;
    area_province?: string;
    area_city?: string;
    island_group?: string;
  }>;
};

export type ApproveNewStoreParams = {
  requestId: string;
};

export type ForwardNewStoreParams = {
  requestId: string;
  notes?: string | null;
};

export type RejectNewStoreParams = {
  requestId: string;
  reason: string;
};

export function resolveRequesterDisplayName(
  rawName: string | null | undefined,
  profile?: {
    full_name?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
  } | null
): string {
  if (profile) {
    const fn = (profile.first_name || "").trim();
    const ln = (profile.last_name || "").trim();
    if (ln && fn) {
      return `${ln}, ${fn}`;
    }
    if (fn) return fn;
    if (ln) return ln;

    const full = (profile.full_name || "").trim();
    if (
      full &&
      full !== "," &&
      full.replace(/[,\s]/g, "") !== "" &&
      full.toLowerCase() !== "unknown"
    ) {
      return full;
    }

    if (profile.email && profile.email.trim()) {
      const emailPrefix = profile.email.split("@")[0].trim();
      if (emailPrefix) return emailPrefix;
    }
  }

  const raw = (rawName || "").trim();
  if (
    raw &&
    raw !== "," &&
    raw.replace(/[,\s]/g, "") !== "" &&
    raw.toLowerCase() !== "unknown"
  ) {
    return raw;
  }

  return "Admin / Ops";
}

interface NewStoreDbRow {
  id: string;
  store_name: string;
  province: string;
  city: string;
  account_id: string | null;
  account_name: string;
  proposed_mother_account_name?: string | null;
  group_id: string | null;
  position: string | null;
  requested_hc: number | null;
  reason: string;
  status: string;
  requested_by: string;
  requested_by_name: string;
  requested_at: string;
  reviewed_by: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_reason: string | null;
  created_at: string;
  request_type?: string | null;
  store_id?: string | null;
  existing_vcode?: string | null;
  groups?: {
    id?: string;
    group_name: string | null;
  } | null;
  accounts?: {
    id?: string;
    account_name?: string | null;
    group_id?: string | null;
    groups?: {
      id?: string;
      group_name: string | null;
    } | null;
  } | null;
  users_profile?: {
    id?: string;
    full_name?: string | null;
    first_name?: string | null;
    last_name?: string | null;
    email?: string | null;
  } | null;
}

export async function fetchNewStoreRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<NewStoreRequestItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("new_store_requests")
    .select(`
      id,
      store_name,
      province,
      city,
      account_id,
      account_name,
      proposed_mother_account_name,
      group_id,
      position,
      requested_hc,
      reason,
      status,
      requested_by,
      requested_by_name,
      requested_at,
      reviewed_by,
      reviewed_by_name,
      reviewed_at,
      review_reason,
      created_at,
      request_type,
      store_id,
      existing_vcode,
      groups:groups!group_id (
        id,
        group_name
      ),
      accounts:accounts!account_id (
        id,
        account_name,
        group_id,
        groups:groups!group_id (
          id,
          group_name
        )
      ),
      users_profile:users_profile!requested_by (
        id,
        full_name,
        first_name,
        last_name,
        email
      )
    `)
    .eq("is_archived", false);

  if (tab === "pending") {
    query = query.or("status.ilike.pending,status.ilike.pending_super_admin");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.cancelled");
  }

  // Also query headcount_requests that contain newly proposed doors in hc_request_stores
  let hcQuery = supabase
    .from("headcount_requests")
    .select(`
      id,
      request_type,
      proposed_target,
      headcount_needed,
      reason,
      status,
      created_at,
      updated_at,
      reviewed_at,
      reviewed_by_name,
      reviewer_remarks,
      requested_by_name,
      account_id,
      store_id,
      position_id,
      store_name_snapshot,
      account_name_snapshot,
      position_name_snapshot,
      group_name_snapshot,
      employment_type,
      created_vcode,
      created_vcodes,
      vacancy_created,
      hc_request_stores (
        id,
        is_new_store,
        store_name,
        store_name_snapshot,
        area_province,
        area_city,
        island_group
      )
    `)
    .eq("is_archived", false);

  if (tab === "pending") {
    hcQuery = hcQuery.or("status.ilike.pending,status.ilike.under_review");
  } else if (tab === "approved") {
    hcQuery = hcQuery.or("status.ilike.approved,status.ilike.completed,status.ilike.approved_pending_vcode");
  } else if (tab === "rejected") {
    hcQuery = hcQuery.or("status.ilike.rejected,status.ilike.cancelled");
  }

  const [
    { data: nsrData, error: nsrError },
    { data: hcData, error: hcError },
  ] = await Promise.all([
    query.order("requested_at", { ascending: false }),
    hcQuery.order("created_at", { ascending: false }),
  ]);

  if (nsrError) {
    console.error("[fetchNewStoreRequests] nsrQuery failed:", nsrError);
    if (nsrError.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", nsrError.message);
  }

  if (hcError) {
    console.error("[fetchNewStoreRequests] hcQuery failed:", hcError);
    if (hcError.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", hcError.message);
  }

  const nsrItems: NewStoreRequestItem[] = ((nsrData as unknown as NewStoreDbRow[]) ?? []).map((row: NewStoreDbRow) => {
    const resolvedGroupId = row.group_id ?? row.accounts?.group_id ?? null;
    const resolvedGroupName =
      row.groups?.group_name ||
      row.accounts?.groups?.group_name ||
      null;

    return {
      id: row.id,
      storeName: row.store_name,
      province: row.province,
      city: row.city,
      accountId: row.account_id ?? null,
      accountName: row.account_name,
      proposedMotherAccountName: row.proposed_mother_account_name ?? null,
      groupId: resolvedGroupId,
      groupName: resolvedGroupName,
      position: row.position ?? null,
      requestedHc: row.requested_hc ?? null,
      reason: row.reason,
      status: row.status,
      requestedBy: row.requested_by,
      requestedByName: resolveRequesterDisplayName(
        row.requested_by_name,
        row.users_profile
      ),
      requestedAt: row.requested_at,
      reviewedBy: row.reviewed_by ?? null,
      reviewedByName: row.reviewed_by_name ?? null,
      reviewedAt: row.reviewed_at ?? null,
      reviewReason: row.review_reason ?? null,
      createdAt: row.created_at,
      requestType: (row.request_type as "new_store" | "reactivation") || "new_store",
      storeId: row.store_id ?? null,
      existingVcode: row.existing_vcode ?? null,
    };
  });

  const hcItems: NewStoreRequestItem[] = [];
  for (const row of (hcData ?? [])) {
    const stores = (row.hc_request_stores || []) as Array<{
      id: string;
      is_new_store?: boolean;
      store_name?: string | null;
      store_name_snapshot?: string | null;
      area_province?: string | null;
      area_city?: string | null;
      island_group?: string | null;
    }>;
    const newStores = stores.filter((s) => s.is_new_store);
    if (newStores.length === 0) continue;

    const storeNames = newStores
      .map((s) => s.store_name || s.store_name_snapshot)
      .filter(Boolean)
      .join(", ") || "New Store";
    const primaryLoc = newStores[0] || {};
    const province = primaryLoc.area_province || "—";
    const city = primaryLoc.area_city || "—";
    hcItems.push({
      id: row.id,
      storeName: storeNames,
      province,
      city,
      accountId: row.account_id ?? "",
      accountName: row.account_name_snapshot ?? "—",
      groupId: null,
      groupName: row.group_name_snapshot ?? null,
      position: row.position_name_snapshot ?? "Roving",
      requestedHc: row.headcount_needed ?? row.proposed_target ?? 1,
      reason: row.reason || "New store addition",
      status: row.status,
      requestedBy: row.requested_by_name || "Admin / Ops",
      requestedByName: row.requested_by_name || "Admin / Ops",
      requestedAt: row.created_at,
      reviewedBy: null,
      reviewedByName: row.reviewed_by_name || null,
      reviewedAt: row.reviewed_at ?? null,
      reviewReason: row.reviewer_remarks ?? null,
      createdAt: row.created_at,
      isHeadcountRovingCluster: true,
      rovingStores: newStores.map((s) => ({
        store_name: s.store_name || s.store_name_snapshot || "New Store",
        area_province: s.area_province || undefined,
        area_city: s.area_city || undefined,
        island_group: s.island_group || undefined,
      })),
    });
  }

  const allItems = [...nsrItems, ...hcItems].sort((a, b) => {
    const timeA = new Date(a.requestedAt || a.createdAt).getTime();
    const timeB = new Date(b.requestedAt || b.createdAt).getTime();
    return timeB - timeA;
  });

  if (pagination) {
    const page = pagination.page ?? 1;
    const limit = pagination.limit ?? 10;
    return allItems.slice((page - 1) * limit, page * limit);
  }

  return allItems;
}

export const fetchPendingNewStoreRequests = () => fetchNewStoreRequests("pending");

export async function fetchNewStoreCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const [
    { data: nsrData, error: nsrError },
    { data: hcData, error: hcError },
  ] = await Promise.all([
    supabase
      .from("new_store_requests")
      .select("status")
      .eq("is_archived", false),
    supabase
      .from("headcount_requests")
      .select("status, hc_request_stores(id, is_new_store)")
      .eq("is_archived", false),
  ]);

  if (nsrError) {
    console.error("[fetchNewStoreCounts] nsr query failed:", nsrError.code, nsrError.message);
    if (nsrError.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", nsrError.message);
  }

  if (hcError) {
    console.error("[fetchNewStoreCounts] hc query failed:", hcError.code, hcError.message);
    if (hcError.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", hcError.message);
  }

  let pending = 0;
  let approved = 0;
  let rejected = 0;

  for (const row of (nsrData || [])) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "pending_super_admin") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }

  for (const row of (hcData || [])) {
    const stores = (row.hc_request_stores || []) as Array<{ is_new_store?: boolean }>;
    if (!stores.some((s) => s.is_new_store)) continue;

    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "under_review") pending++;
    else if (s === "approved" || s === "completed" || s === "approved_pending_vcode") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }

  return { pending, approved, rejected };
}

export async function approveNewStoreRequest({ requestId }: ApproveNewStoreParams) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("approve_new_store_request", {
    p_request_id: requestId,
  });

  if (error) {
    if (error.code === "P0002") {
      // Option 1 fallback: check if this is a headcount requisition introducing new doors
      const { data: hcData, error: hcError } = await supabase.rpc("approve_headcount_request", {
        p_request_id: requestId,
        p_remarks: "Approved via New Stores review queue",
      });
      if (!hcError) return hcData;
      throw new RequestDataError("not_found", error.message || "New store request not found.");
    }
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Data Team, Head Admin, or Super Admin may approve new store requests."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export async function forwardNewStoreRequest({ requestId, notes }: ForwardNewStoreParams) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("forward_new_store_request_to_super_admin", {
    p_request_id: requestId,
    p_notes: notes?.trim() || null,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Data Team, Head Admin, or Super Admin may forward new store requests."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    if (error.code === "P0002") {
      throw new RequestDataError("not_found", error.message || "New store request not found.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export async function rejectNewStoreRequest({ requestId, reason }: RejectNewStoreParams) {
  const supabase = createClient();
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  const { data, error } = await supabase.rpc("reject_new_store_request", {
    p_request_id: requestId,
    p_reason: trimmedReason,
  });

  if (error) {
    if (error.code === "P0002") {
      // Option 1 fallback: check if this is a headcount requisition introducing new doors
      const { data: hcData, error: hcError } = await supabase.rpc("reject_headcount_request", {
        p_request_id: requestId,
        p_reason: trimmedReason,
      });
      if (!hcError) return hcData;
      throw new RequestDataError("not_found", error.message || "New store request not found.");
    }
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Data Team, Head Admin, or Super Admin may reject new store requests."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export function useNewStoreRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["new-store-requests", tab, pagination],
    queryFn: () => fetchNewStoreRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingNewStoreRequests = () => useNewStoreRequests("pending");

export function useNewStoreCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["new-store-counts"],
    queryFn: () => fetchNewStoreCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useApproveNewStoreRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ApproveNewStoreParams) => approveNewStoreRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export function useForwardNewStoreRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ForwardNewStoreParams) => forwardNewStoreRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
    },
  });
}

export function useRejectNewStoreRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: RejectNewStoreParams) => rejectNewStoreRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-requests"] });
      queryClient.invalidateQueries({ queryKey: ["headcount-counts"] });
    },
  });
}

export interface SubmitNewStoreRequestInput {
  store_name: string;
  province: string;
  city: string;
  account_id: string | null;
  proposed_mother_account_name?: string | null;
  account_name: string;
  reason: string;
  position?: string | null;
  requested_hc?: number | null;
  group_id?: string | null;
}

export interface SubmitNewStoreRequestResult {
  request_id: string;
  status: string;
  notifications_sent?: number;
}

export async function submitNewStoreRequest(
  input: SubmitNewStoreRequestInput
): Promise<SubmitNewStoreRequestResult> {
  const supabase = createClient();

  // 1. Resolve group_id from accounts if omitted
  let resolvedGroupId = input.group_id;
  if (!resolvedGroupId && input.account_id) {
    const { data: acc } = await supabase
      .from("accounts")
      .select("group_id")
      .eq("id", input.account_id)
      .maybeSingle();
    if (acc?.group_id) {
      resolvedGroupId = acc.group_id;
    }
  }

  // 2. Explicitly supply authenticated user's ID
  const { data: authData } = await supabase.auth.getUser();
  const authUserId = authData?.user?.id;

  const payload = {
    ...input,
    group_id: resolvedGroupId || null,
    p_requested_by: authUserId || undefined,
    requested_by: authUserId || undefined,
  };

  const { data, error } = await supabase.rpc("submit_new_store_request", {
    p_input: payload,
  });

  if (error) {
    throw new Error(error.message || "Failed to submit new store request");
  }

  return data as SubmitNewStoreRequestResult;
}

export function useSubmitNewStoreRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SubmitNewStoreRequestInput) => submitNewStoreRequest(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
    },
  });
}

// ─── Store Reactivation Requests ──────────────────────────────────────────

export interface SubmitStoreReactivationInput {
  store_id: string;
  position: string;
  reason: string;
}

export interface SubmitStoreReactivationResult {
  request_id: string;
  status: string;
  notifications_sent?: number;
}

export async function submitStoreReactivation(
  input: SubmitStoreReactivationInput
): Promise<SubmitStoreReactivationResult> {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("submit_store_reactivation_request", {
    p_input: input,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message ||
          "Unauthorized: Only Ops (OM, TL, ATL, HRCO) or Super Admin may request store reactivation."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    throw new RequestDataError(
      "generic",
      error.message || "Failed to submit store reactivation request."
    );
  }

  return data as SubmitStoreReactivationResult;
}

export function useSubmitStoreReactivation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: SubmitStoreReactivationInput) => submitStoreReactivation(input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-store-reactivations"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export interface WithdrawStoreReactivationParams {
  requestId: string;
  reason?: string | null;
}

export async function withdrawStoreReactivation({
  requestId,
  reason,
}: WithdrawStoreReactivationParams) {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("withdraw_store_reactivation_request", {
    p_request_id: requestId,
    p_reason: reason?.trim() || null,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message ||
          "Unauthorized: Only requester, Ops, or Super Admin may withdraw reactivation request."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    throw new RequestDataError(
      "generic",
      error.message || "Failed to withdraw store reactivation request."
    );
  }

  return data;
}

export function useWithdrawStoreReactivation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: WithdrawStoreReactivationParams) =>
      withdrawStoreReactivation(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-requests"] });
      queryClient.invalidateQueries({ queryKey: ["new-store-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-store-reactivations"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export interface PendingStoreReactivationItem {
  id: string;
  storeId: string;
  status: string;
  requestedAt: string;
  requestedByName: string;
  reason: string;
  existingVcode: string | null;
}

export async function fetchPendingStoreReactivations(
  accountId?: string | null
): Promise<PendingStoreReactivationItem[]> {
  const supabase = createClient();
  let query = supabase
    .from("new_store_requests")
    .select("id, store_id, status, requested_at, requested_by_name, reason, existing_vcode, account_id")
    .eq("request_type", "reactivation")
    .in("status", ["pending", "pending_super_admin"])
    .eq("is_archived", false);

  if (accountId) {
    query = query.eq("account_id", accountId);
  }

  const { data, error } = await query;
  if (error) {
    console.error("[fetchPendingStoreReactivations] error:", error);
    return [];
  }
  return (data || []).map((r) => ({
    id: r.id,
    storeId: r.store_id,
    status: r.status,
    requestedAt: r.requested_at,
    requestedByName: r.requested_by_name || "Ops",
    reason: r.reason,
    existingVcode: r.existing_vcode,
  }));
}

export function usePendingStoreReactivations(accountId?: string | null) {
  return useQuery({
    queryKey: ["pending-store-reactivations", accountId],
    queryFn: () => fetchPendingStoreReactivations(accountId),
    enabled: true,
  });
}

export async function fetchAccountGroupId(accountId: string): Promise<string | null> {
  if (!accountId) return null;
  const supabase = createClient();
  const { data, error } = await supabase
    .from("accounts")
    .select("group_id")
    .eq("id", accountId)
    .maybeSingle();

  if (error) {
    console.error(`[PostgREST Schema Error] fetchAccountGroupId for ${accountId} failed:`, error);
    return null;
  }

  return (data?.group_id as string | null) ?? null;
}

export function useAccountGroupId(
  accountId?: string | null,
  options?: { enabled?: boolean }
) {
  const cleanAccountId = accountId || null;
  return useQuery({
    queryKey: ["accounts", "group_id", cleanAccountId],
    queryFn: () => (cleanAccountId ? fetchAccountGroupId(cleanAccountId) : Promise.resolve(null)),
    enabled: (options?.enabled ?? true) && Boolean(cleanAccountId),
  });
}


// ─── Vacancy Closures ────────────────────────────────────────────────────────

export type VacancyClosureRequestItem = {
  id: string;
  vacancyVcode: string;
  reason: string;
  details: string | null;
  requestedBy: string;
  requestedByUserId: string | null;
  status: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewerRemarks: string | null;
  createdAt: string;
  storeName: string | null;
  storeBranch: string | null;
  position: string | null;
  account: string | null;
};

export type ReviewVacancyClosureParams = {
  requestId: string;
  status: "Approved" | "Rejected";
  reviewedBy: string;
  remarks?: string;
};

interface VacancyClosureDbRow {
  id: string;
  vacancy_vcode: string;
  reason: string;
  details: string | null;
  requested_by: string;
  requested_by_user_id: string | null;
  status: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
  reviewer_remarks: string | null;
  created_at: string;
  vacancies?: {
    store_name: string | null;
    store_branch: string | null;
    position: string | null;
    account: string | null;
  } | null;
}

export async function fetchVacancyClosureRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<VacancyClosureRequestItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("vacancy_closure_requests")
    .select(`
      id,
      vacancy_vcode,
      reason,
      details,
      requested_by,
      requested_by_user_id,
      status,
      reviewed_by,
      reviewed_at,
      reviewer_remarks,
      created_at,
      vacancies:vacancies!vacancy_vcode!left (
        store_name,
        store_branch,
        position,
        account
      )
    `);

  if (tab === "pending") {
    query = query.ilike("status", "pending");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.withdrawn");
  }

  const { data, error } = await applyPagination(
    query
      .order("created_at", { ascending: false }),
    pagination
  );

  if (error) {
    console.error("[fetchVacancyClosureRequests] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return ((data as unknown as VacancyClosureDbRow[]) ?? []).map((row: VacancyClosureDbRow) => {
    const vac = row.vacancies;
    return {
      id: row.id,
      vacancyVcode: row.vacancy_vcode,
      reason: row.reason,
      details: row.details ?? null,
      requestedBy: row.requested_by,
      requestedByUserId: row.requested_by_user_id ?? null,
      status: row.status,
      reviewedBy: row.reviewed_by ?? null,
      reviewedAt: row.reviewed_at ?? null,
      reviewerRemarks: row.reviewer_remarks ?? null,
      createdAt: row.created_at,
      storeName: vac?.store_name ?? null,
      storeBranch: vac?.store_branch ?? null,
      position: vac?.position ?? null,
      account: vac?.account ?? null,
    };
  });
}

export const fetchPendingVacancyClosureRequests = () => fetchVacancyClosureRequests("pending");

export async function fetchVacancyClosureCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase.from("vacancy_closure_requests").select("status");
  if (error) {
    console.error("[fetchVacancyClosureCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "withdrawn") rejected++;
  }
  return { pending, approved, rejected };
}

export async function reviewVacancyClosureRequest({
  requestId,
  status,
  reviewedBy,
  remarks,
}: ReviewVacancyClosureParams) {
  const supabase = createClient();
  const trimmedRemarks = remarks?.trim() || null;

  const { data, error } = await supabase.rpc("review_vacancy_closure_request", {
    p_request_id: requestId,
    p_status: status,
    p_reviewed_by: reviewedBy,
    p_remarks: trimmedRemarks,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Insufficient permissions to review closure request."
      );
    }
    if (error.code === "P0001" || error.code === "22023" || error.code === "23514") {
      throw new RequestDataError("validation", error.message);
    }
    if (error.code === "P0002") {
      throw new RequestDataError("not_found", error.message || "Vacancy closure request not found.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export async function approveAllVacancyClosureRequests() {
  const supabase = createClient();
  const { data, error } = await supabase.rpc("approve_all_vacancy_closure_requests");

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only Super Admin, Head Admin, or Encoder can bulk approve closure requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  return data as { approved_count: number; skipped_count: number };
}

export function useVacancyClosureRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["vacancy-closure-requests", tab, pagination],
    queryFn: () => fetchVacancyClosureRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingVacancyClosureRequests = () => useVacancyClosureRequests("pending");

export function useVacancyClosureCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["vacancy-closure-counts"],
    queryFn: () => fetchVacancyClosureCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useReviewVacancyClosureRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ReviewVacancyClosureParams) => reviewVacancyClosureRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-vacancy-closure-requests"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-closure-requests"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-closure-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["quota-details"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
    },
  });
}

export function useApproveAllVacancyClosures() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => approveAllVacancyClosureRequests(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["pending-vacancy-closure-requests"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-closure-requests"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-closure-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-list"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-summary"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["quota-details"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
    },
  });
}

// ─── Applicant Movement Requests (AMR) ───────────────────────────────────────

export type ApplicantMovementType = "TRANSFER" | "SWAP";
export type ApplicantMovementStatus = "pending" | "approved" | "rejected" | "withdrawn";

export interface ApplicantMovementRequestItem {
  id: string;
  requestNumber: string;
  movementType: ApplicantMovementType;
  status: ApplicantMovementStatus;
  approvalStage: string | null;
  // Source info
  sourceApplicantId: string;
  sourceApplicantName: string;
  sourceApplicantStatus: string | null;
  sourceVacancyVcode: string;
  sourceStoreName: string | null;
  sourcePosition: string | null;
  sourceAccountName: string | null;
  // Target info
  targetVacancyVcode: string;
  targetStoreName: string | null;
  targetPosition: string | null;
  targetAccountName: string | null;
  // SWAP target applicant
  targetApplicantId: string | null;
  targetApplicantName: string | null;
  targetApplicantStatus: string | null;
  // Metadata & Justification
  reason: string;
  remarks: string | null;
  rejectionReason: string | null;
  requestedBy: string;
  requestedByName: string;
  requestedByRole: string;
  requestedAt: string;
  createdAt: string;
  effectiveDate: string | null;
  hasActiveReservation: boolean;
  executionError: string | null;
}

export type ApproveApplicantMovementParams = {
  requestId: string;
  note?: string;
};

export type RejectApplicantMovementParams = {
  requestId: string;
  reason: string;
};

interface AmrDbRow {
  id: string;
  request_number: string;
  movement_type: string;
  status: string;
  approval_stage: string | null;
  source_applicant_id: string;
  source_applicant_name: string;
  source_applicant_status: string | null;
  source_vacancy_vcode: string;
  source_account_name: string | null;
  target_applicant_id: string | null;
  target_applicant_name: string | null;
  target_applicant_status: string | null;
  target_vacancy_vcode: string;
  target_account_name: string | null;
  reason: string;
  remarks: string | null;
  rejection_reason?: string | null;
  requested_by: string;
  requested_by_name: string;
  requested_by_role: string;
  requested_at: string;
  created_at: string;
  reservation_reserved_at: string | null;
  has_active_reservation: boolean | null;
  execution_error: string | null;
}

export async function fetchApplicantMovementRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<ApplicantMovementRequestItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("vw_amr_list")
    .select(`
      id,
      request_number,
      movement_type,
      status,
      approval_stage,
      source_applicant_id,
      source_applicant_name,
      source_applicant_status,
      source_vacancy_vcode,
      source_account_name,
      target_applicant_id,
      target_applicant_name,
      target_applicant_status,
      target_vacancy_vcode,
      target_account_name,
      reason,
      remarks,
      rejection_reason,
      requested_by,
      requested_by_name,
      requested_by_role,
      requested_at,
      created_at,
      reservation_reserved_at,
      has_active_reservation,
      execution_error
    `);

  if (tab === "pending") {
    query = query.ilike("status", "pending");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.withdrawn");
  }

  const { data, error } = await applyPagination(
    query.order("created_at", { ascending: false }),
    pagination
  );

  if (error) {
    console.error("[fetchApplicantMovementRequests] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  const rows = (data as unknown as AmrDbRow[]) ?? [];
  if (rows.length === 0) return [];

  // Extract unique vcodes to resolve store and position metadata
  const vcodes = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.source_vacancy_vcode, r.target_vacancy_vcode])
        .filter((v): v is string => Boolean(v && v.trim()))
    )
  );

  let vacancyMap: Record<string, { storeName: string | null; position: string | null; account: string | null }> = {};
  if (vcodes.length > 0) {
    try {
      const { data: vData } = await supabase
        .from("vacancies")
        .select("vcode, store_name, position, account")
        .in("vcode", vcodes);

      if (vData) {
        vacancyMap = vData.reduce(
          (acc, v) => {
            acc[v.vcode] = {
              storeName: v.store_name ?? null,
              position: v.position ?? null,
              account: v.account ?? null,
            };
            return acc;
          },
          {} as Record<string, { storeName: string | null; position: string | null; account: string | null }>
        );
      }
    } catch {
      // Non-blocking metadata enrichment
    }
  }

  return rows.map((r) => {
    const srcVac = vacancyMap[r.source_vacancy_vcode];
    const tgtVac = vacancyMap[r.target_vacancy_vcode];

    return {
      id: r.id,
      requestNumber: r.request_number,
      movementType: (r.movement_type === "SWAP" ? "SWAP" : "TRANSFER") as ApplicantMovementType,
      status: (r.status.toLowerCase() as ApplicantMovementStatus) || "pending",
      approvalStage: r.approval_stage ?? null,
      sourceApplicantId: r.source_applicant_id,
      sourceApplicantName: formatPersonName(null, null, null, r.source_applicant_name || "—") || "—",
      sourceApplicantStatus: r.source_applicant_status ?? null,
      sourceVacancyVcode: r.source_vacancy_vcode,
      sourceStoreName: srcVac?.storeName ?? null,
      sourcePosition: srcVac?.position ?? null,
      sourceAccountName: srcVac?.account ?? r.source_account_name ?? null,
      targetVacancyVcode: r.target_vacancy_vcode,
      targetStoreName: tgtVac?.storeName ?? null,
      targetPosition: tgtVac?.position ?? null,
      targetAccountName: tgtVac?.account ?? r.target_account_name ?? null,
      targetApplicantId: r.target_applicant_id ?? null,
      targetApplicantName: r.target_applicant_name ? formatPersonName(null, null, null, r.target_applicant_name) : null,
      targetApplicantStatus: r.target_applicant_status ?? null,
      reason: r.reason || "Operational Requirement",
      remarks: r.remarks ?? null,
      rejectionReason: r.rejection_reason ?? null,
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name || "—",
      requestedByRole: r.requested_by_role || "Requester",
      requestedAt: r.requested_at || r.created_at,
      createdAt: r.created_at,
      effectiveDate: r.reservation_reserved_at || r.requested_at || r.created_at,
      hasActiveReservation: Boolean(r.has_active_reservation),
      executionError: r.execution_error ?? null,
    };
  });
}

export const fetchPendingApplicantMovementRequests = () => fetchApplicantMovementRequests("pending");

export async function fetchApplicantMovementCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase.from("applicant_movement_requests").select("status");
  if (error) {
    console.error("[fetchApplicantMovementCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "withdrawn") rejected++;
  }
  return { pending, approved, rejected };
}

export async function approveApplicantMovementRequest({
  requestId,
  note,
}: ApproveApplicantMovementParams) {
  const supabase = createClient();
  const trimmedNote = note?.trim() || null;

  const { data, error } = await supabase.rpc("approve_applicant_movement_request", {
    p_request_id: requestId,
    p_note: trimmedNote,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only authorized approvers can approve applicant movements."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    if (error.code === "P0002") {
      throw new RequestDataError("not_found", error.message || "Applicant movement request not found.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export async function rejectApplicantMovementRequest({
  requestId,
  reason,
}: RejectApplicantMovementParams) {
  const supabase = createClient();
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  const { data, error } = await supabase.rpc("reject_applicant_movement_request", {
    p_request_id: requestId,
    p_reason: trimmedReason,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        error.message || "Unauthorized: Only authorized approvers can reject applicant movements."
      );
    }
    if (error.code === "P0001" || error.code === "22023") {
      throw new RequestDataError("validation", error.message);
    }
    if (error.code === "P0002") {
      throw new RequestDataError("not_found", error.message || "Applicant movement request not found.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return data;
}

export function useApplicantMovementRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["applicant-movement-requests", tab, pagination],
    queryFn: () => fetchApplicantMovementRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingApplicantMovements = () => useApplicantMovementRequests("pending");

export function useApplicantMovementCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["applicant-movement-counts"],
    queryFn: () => fetchApplicantMovementCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useApproveApplicantMovement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: ApproveApplicantMovementParams) =>
      approveApplicantMovementRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["applicant-movement-requests"] });
      queryClient.invalidateQueries({ queryKey: ["applicant-movement-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-detail"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["store-vacancies"] });
    },
  });
}

export function useRejectApplicantMovement() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: RejectApplicantMovementParams) =>
      rejectApplicantMovementRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["applicant-movement-requests"] });
      queryClient.invalidateQueries({ queryKey: ["applicant-movement-counts"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
    },
  });
}

// ─── Account Deactivations ───────────────────────────────────────────────────

export type DeactivationStatusTab = "pending" | "approved" | "rejected" | "all";

export interface DeactivationRequestItem {
  id: string;
  plantillaId: string;
  employeeName: string;
  employeeNo: string | null;
  accountName: string;
  accountId: string;
  groupName: string | null;
  groupId: string | null;
  status: string;
  batchId: string | null;
  resubmitCount: number;
  createdAt: string;
  requestedAt: string;
  requestedByName: string;
  requestedByProfileId: string;
  processedAt: string | null;
  processedByName: string | null;
  processedByProfileId: string | null;
  // Enriched from plantilla
  storeName: string | null;
  positionTitle: string | null;
  separationStatus: string;
  remarks: string | null;
  rejectionReason: string | null;
}

export type CompleteDeactivationParams = {
  requestId: string;
  plantillaId: string;
  remarks?: string;
};

export type RejectDeactivationParams = {
  requestId: string;
  plantillaId: string;
  reason: string;
  remarks?: string;
};

interface DeactivationDbRow {
  id: string;
  plantilla_id: string;
  employee_name: string;
  employee_no: string | null;
  account_name: string;
  account_id: string;
  group_name: string | null;
  group_id: string | null;
  status: string;
  batch_id: string | null;
  resubmit_count: number;
  created_at: string;
  processed_at: string | null;
  requestor_display_name: string | null;
  requestor_profile_id: string;
  processor_display_name: string | null;
  processed_by_profile_id: string | null;
}

export interface DeactivationStatusCounts {
  pending: number;
  approved: number;
  rejected: number;
}

export async function fetchDeactivationCounts(): Promise<DeactivationStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from("v_deactivation_requests")
    .select("status");

  if (error) {
    console.error("[fetchDeactivationCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) {
    return { pending: 0, approved: 0, rejected: 0 };
  }

  let pending = 0;
  let approved = 0;
  let rejected = 0;

  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "under_review") {
      pending++;
    } else if (s === "approved" || s === "completed") {
      approved++;
    } else if (s === "rejected" || s === "cancelled") {
      rejected++;
    }
  }

  return { pending, approved, rejected };
}

export async function fetchDeactivationRequests(
  tabOrFilter: DeactivationStatusTab | { status?: DeactivationStatusTab } = "pending",
  pagination?: RequestPaginationParams
): Promise<DeactivationRequestItem[]> {
  const supabase = createClient();
  const statusTab = typeof tabOrFilter === "string" ? tabOrFilter : tabOrFilter?.status ?? "pending";

  let query = supabase
    .from("v_deactivation_requests")
    .select(`
      id,
      plantilla_id,
      employee_name,
      employee_no,
      account_name,
      account_id,
      group_name,
      group_id,
      status,
      batch_id,
      resubmit_count,
      created_at,
      processed_at,
      requestor_display_name,
      requestor_profile_id,
      processor_display_name,
      processed_by_profile_id
    `);

  if (statusTab === "pending") {
    query = query.in("status", ["Pending", "pending", "under_review"]);
  } else if (statusTab === "approved") {
    query = query.in("status", ["Approved", "approved", "completed"]);
  } else if (statusTab === "rejected") {
    query = query.in("status", ["Rejected", "rejected", "cancelled"]);
  }

  const { data, error } = await applyPagination(
    query
      .eq("is_archived", false)
      .order("created_at", { ascending: false }),
    pagination
  );

  if (error) {
    console.error("[fetchDeactivationRequests] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  const rows = (data as unknown as DeactivationDbRow[]) ?? [];
  if (rows.length === 0) return [];

  // Batch-fetch plantilla metadata for store, position, separation status, remarks
  const plantillaIds = Array.from(
    new Set(rows.map((r) => r.plantilla_id).filter((id): id is string => Boolean(id)))
  );

  let plantillaMap: Record<
    string,
    {
      storeName: string | null;
      position: string | null;
      separationStatus: string;
      remarks: string | null;
      deactivationReason: string | null;
    }
  > = {};

  if (plantillaIds.length > 0) {
    try {
      const { data: pData } = await supabase
        .from("plantilla")
        .select("id, store_name, position, separation_status, remarks, deactivation_reason")
        .in("id", plantillaIds);

      if (pData) {
        plantillaMap = pData.reduce(
          (acc, p) => {
            acc[p.id] = {
              storeName: p.store_name ?? null,
              position: p.position ?? null,
              separationStatus: p.separation_status ?? "Resigned",
              remarks: p.remarks ?? null,
              deactivationReason: (p as unknown as { deactivation_reason?: string | null }).deactivation_reason ?? null,
            };
            return acc;
          },
          {} as Record<
            string,
            {
              storeName: string | null;
              position: string | null;
              separationStatus: string;
              remarks: string | null;
              deactivationReason: string | null;
            }
          >
        );
      }
    } catch {
      // Non-blocking enrichment
    }
  }

  // Batch-fetch operational group via accounts(groups(group_name))
  const accountIds = Array.from(
    new Set(rows.map((r) => r.account_id).filter((id): id is string => Boolean(id)))
  );

  const accountGroupMap: Record<string, string | null> = {};
  if (accountIds.length > 0) {
    try {
      const { data: accountsData } = await supabase
        .from("accounts")
        .select(`
          id,
          groups(group_name)
        `)
        .in("id", accountIds);

      if (accountsData) {
        for (const acc of accountsData) {
          const groupRelation = acc.groups as unknown as
            | { group_name?: string }
            | { group_name?: string }[]
            | null;
          const groupName = Array.isArray(groupRelation)
            ? groupRelation[0]?.group_name
            : groupRelation?.group_name;
          if (groupName) {
            accountGroupMap[acc.id] = groupName;
          }
        }
      }
    } catch {
      // Non-blocking fallback
    }
  }

  // Batch-fetch rejection reasons from employee_deactivation_audit_log
  const requestIds = rows.map((r) => r.id);
  const auditReasonMap: Record<string, string> = {};
  if (statusTab === "rejected" || statusTab === "all") {
    try {
      const { data: auditData } = await supabase
        .from("employee_deactivation_audit_log")
        .select("request_id, metadata")
        .in("request_id", requestIds)
        .eq("action", "REJECTED");

      if (auditData) {
        for (const a of auditData) {
          const meta = a.metadata as Record<string, unknown> | null;
          const reasonVal = (meta?.reason || meta?.rejection_reason) as string | undefined;
          if (reasonVal && !auditReasonMap[a.request_id]) {
            auditReasonMap[a.request_id] = reasonVal;
          }
        }
      }
    } catch {
      // Non-blocking enrichment
    }
  }

  return rows.map((r) => {
    const meta = plantillaMap[r.plantilla_id];
    const derivedGroupName = r.group_name || (r.account_id ? accountGroupMap[r.account_id] : null) || null;
    const resolvedRejectionReason =
      auditReasonMap[r.id] || meta?.remarks || meta?.deactivationReason || null;

    return {
      id: r.id,
      plantillaId: r.plantilla_id,
      employeeName: formatPersonName(null, null, null, r.employee_name || "—") || "—",
      employeeNo: r.employee_no ?? null,
      accountName: r.account_name || "—",
      accountId: r.account_id,
      groupName: derivedGroupName,
      groupId: r.group_id ?? null,
      status: r.status,
      batchId: r.batch_id ?? null,
      resubmitCount: r.resubmit_count ?? 0,
      createdAt: r.created_at,
      requestedAt: r.created_at,
      requestedByName: r.requestor_display_name || "Requester",
      requestedByProfileId: r.requestor_profile_id,
      processedAt: r.processed_at ?? null,
      processedByName: r.processor_display_name ?? null,
      processedByProfileId: r.processed_by_profile_id ?? null,
      storeName: meta?.storeName ?? null,
      positionTitle: meta?.position ?? null,
      separationStatus: meta?.separationStatus ?? "Resigned",
      remarks: meta?.remarks ?? null,
      rejectionReason: resolvedRejectionReason,
    };
  });
}

export async function fetchPendingDeactivations(
  tabOrFilter: DeactivationStatusTab | { status?: DeactivationStatusTab } = "pending"
): Promise<DeactivationRequestItem[]> {
  return fetchDeactivationRequests(tabOrFilter);
}
export const fetchPendingDeactivationRequests = fetchPendingDeactivations;

export async function completeEmployeeDeactivation({
  requestId,
  plantillaId,
  remarks,
}: CompleteDeactivationParams) {
  const supabase = createClient();
  const trimmedRemarks = remarks?.trim() || null;

  // 1. Execute primary authoritative v2 batch RPC
  const { data: batchData, error: batchError } = await supabase.rpc(
    "approve_deactivation_requests_batch",
    {
      p_request_ids: [requestId],
    }
  );

  if (batchError) {
    // 2. Fallback to complete_employee_deactivation RPC
    const { data: singleData, error: singleError } = await supabase.rpc(
      "complete_employee_deactivation",
      {
        p_plantilla_id: plantillaId,
        p_remarks: trimmedRemarks,
      }
    );

    if (singleError) {
      if (singleError.code === "42501" || batchError.code === "42501") {
        throw new RequestDataError(
          "unauthorized",
          "Unauthorized: Only Backoffice and Super Admin roles may approve deactivations."
        );
      }
      throw new RequestDataError("generic", singleError.message || batchError.message);
    }
    return singleData;
  }

  // Best-effort remarks recording on plantilla
  if (trimmedRemarks) {
    try {
      await supabase.rpc("complete_employee_deactivation", {
        p_plantilla_id: plantillaId,
        p_remarks: trimmedRemarks,
      });
    } catch {
      // Ignored non-fatal error
    }
  }

  return batchData;
}

export async function rejectEmployeeDeactivation({
  requestId,
  plantillaId,
  reason,
  remarks,
}: RejectDeactivationParams) {
  const supabase = createClient();
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }
  const combinedRemarks = [trimmedReason, remarks?.trim()].filter(Boolean).join(" - ");

  // 1. Execute primary authoritative v2 batch RPC
  const { data: batchData, error: batchError } = await supabase.rpc(
    "reject_deactivation_requests_batch",
    {
      p_request_ids: [requestId],
    }
  );

  if (batchError) {
    // 2. Fallback: plantilla_update_separation
    const today = new Date().toISOString().split("T")[0];
    const { data: sepData, error: sepError } = await supabase.rpc(
      "plantilla_update_separation",
      {
        p_plantilla_id: plantillaId,
        p_separation_status: "Resigned",
        p_effective_date: today,
        p_remarks: combinedRemarks,
        p_open_vacancy: true,
      }
    );

    if (sepError) {
      if (sepError.code === "42501" || batchError.code === "42501") {
        throw new RequestDataError(
          "unauthorized",
          "Unauthorized: Only Backoffice and Super Admin roles may reject deactivations."
        );
      }
      throw new RequestDataError("generic", sepError.message || batchError.message);
    }
    return sepData;
  }

  // Also update separation status and remarks on plantilla
  try {
    const today = new Date().toISOString().split("T")[0];
    await supabase.rpc("plantilla_update_separation", {
      p_plantilla_id: plantillaId,
      p_separation_status: "Resigned",
      p_effective_date: today,
      p_remarks: combinedRemarks,
      p_open_vacancy: true,
    });
  } catch {
    // Ignored non-fatal error
  }

  // Best-effort audit log recording of rejection reason
  try {
    const userRes = await supabase.auth.getUser();
    const authUserId = userRes?.data?.user?.id;
    if (authUserId) {
      await supabase.from("employee_deactivation_audit_log").insert({
        request_id: requestId,
        plantilla_id: plantillaId,
        action: "REJECTED",
        performed_by_profile_id: authUserId,
        metadata: { reason: trimmedReason, remarks: remarks?.trim() || null },
      });
    }
  } catch {
    // Non-blocking
  }

  return batchData;
}

export function useDeactivationRequests(
  status: DeactivationStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["deactivation-requests", status, pagination],
    queryFn: () => fetchDeactivationRequests(status, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingDeactivationRequests = useDeactivationRequests;

export function useDeactivationCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["deactivation-counts"],
    queryFn: () => fetchDeactivationCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useCompleteDeactivation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: CompleteDeactivationParams) =>
      completeEmployeeDeactivation(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["deactivation-requests"] });
      queryClient.invalidateQueries({ queryKey: ["deactivation-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
    },
  });
}

export function useRejectDeactivation() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: RejectDeactivationParams) =>
      rejectEmployeeDeactivation(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["deactivation-requests"] });
      queryClient.invalidateQueries({ queryKey: ["deactivation-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
    },
  });
}

// ─── 8. Account Group Transfers ───────────────────────────────────────────────

export interface AccountGroupTransferSimulationSnapshot {
  affected_stores?: number;
  affected_plantilla_count?: number;
  affected_vacancies_count?: number;
  affected_hr_emploc_count?: number;
  users_gaining_visibility?: number;
  users_losing_visibility?: number;
  has_coverage_conflict?: boolean;
  warnings?: string[];
  warning_count?: number;
  coverage_group_conflicts?: Array<{
    employee_name: string;
    store_name: string;
    home_group_name: string;
    conflict_type?: string;
  }>;
  current_group_id?: string;
  current_group_name?: string;
  current_group_code?: string;
  destination_group_id?: string;
  destination_group_name?: string;
  destination_group_code?: string;
  [key: string]: unknown;
}

export interface AccountGroupTransferItem {
  id: string;
  requestNumber: string;
  accountId: string | null;
  accountName: string;
  proposedMotherAccountName?: string | null;
  fromGroupId: string;
  fromGroupName: string;
  fromGroupCode: string;
  toGroupId: string;
  toGroupName: string;
  toGroupCode: string;
  reason: string;
  status: "pending" | "approved" | "rejected";
  simulationSnapshot: AccountGroupTransferSimulationSnapshot;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function fetchAccountGroupTransfers(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<AccountGroupTransferItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("account_group_transfer_requests")
    .select(`
      *,
      accounts:accounts!account_id(account_name),
      from_groups:groups!from_group_id(group_name, group_code),
      to_groups:groups!to_group_id(group_name, group_code)
    `);

  if (tab === "pending") {
    query = query.ilike("status", "pending");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.cancelled");
  }

  const { data, error } = await applyPagination(
    query.order("created_at", { ascending: false }),
    pagination
  );

  if (error) {
    console.error("[fetchAccountGroupTransfers] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Head Admin or Super Admin role required to view account group transfers."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  const rows = (data || []) as Array<{
    id: string;
    request_number: string;
    account_id: string;
    from_group_id: string;
    to_group_id: string;
    reason: string;
    status: string;
    simulation_snapshot: unknown;
    requested_by: string;
    requested_by_name: string;
    requested_at: string;
    reviewed_by?: string | null;
    reviewed_by_name?: string | null;
    reviewed_at?: string | null;
    rejection_reason?: string | null;
    created_at: string;
    updated_at: string;
    accounts?: { account_name?: string | null } | null;
    from_groups?: { group_name?: string | null; group_code?: string | null } | null;
    to_groups?: { group_name?: string | null; group_code?: string | null } | null;
  }>;

  return rows.map((r) => {
    const rawSnapshot = r.simulation_snapshot;
    const simulationSnapshot: AccountGroupTransferSimulationSnapshot =
      rawSnapshot && typeof rawSnapshot === "object"
        ? (rawSnapshot as AccountGroupTransferSimulationSnapshot)
        : {};

    return {
      id: r.id,
      requestNumber: r.request_number,
      accountId: r.account_id,
      accountName: r.accounts?.account_name || "—",
      fromGroupId: r.from_group_id,
      fromGroupName: r.from_groups?.group_name || "—",
      fromGroupCode: r.from_groups?.group_code || "—",
      toGroupId: r.to_group_id,
      toGroupName: r.to_groups?.group_name || "—",
      toGroupCode: r.to_groups?.group_code || "—",
      reason: r.reason || "—",
      status: (r.status?.toLowerCase() as "pending" | "approved" | "rejected") || "pending",
      simulationSnapshot,
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name || "Requester",
      requestedAt: r.requested_at || r.created_at,
      reviewedBy: r.reviewed_by ?? null,
      reviewedByName: r.reviewed_by_name ?? null,
      reviewedAt: r.reviewed_at ?? null,
      rejectionReason: r.rejection_reason ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export const fetchPendingAccountGroupTransfers = () => fetchAccountGroupTransfers("pending");

export async function fetchAccountGroupTransferCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase.from("account_group_transfer_requests").select("status");
  if (error) {
    console.error("[fetchAccountGroupTransferCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }
  return { pending, approved, rejected };
}

export async function approveAccountGroupTransfer(requestId: string): Promise<void> {
  const supabase = createClient();

  const { error } = await supabase.rpc("approve_account_group_transfer_request", {
    p_request_id: requestId,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Super Admins can approve account group transfer requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

export async function rejectAccountGroupTransfer({
  requestId,
  reason,
}: {
  requestId: string;
  reason: string;
}): Promise<void> {
  const supabase = createClient();
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  const { error } = await supabase.rpc("reject_account_group_transfer_request", {
    p_request_id: requestId,
    p_reason: trimmed,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Super Admins can reject account group transfer requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

export function useAccountGroupTransfers(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
) {
  return useQuery({
    queryKey: ["account-group-transfers", tab, pagination],
    queryFn: () => fetchAccountGroupTransfers(tab, pagination),
  });
}

export const usePendingAccountGroupTransfers = () => useAccountGroupTransfers("pending");

export function useAccountGroupTransferCounts() {
  return useQuery({
    queryKey: ["account-group-transfer-counts"],
    queryFn: () => fetchAccountGroupTransferCounts(),
    retry: 1,
  });
}

export function useApproveAccountGroupTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (requestId: string) => approveAccountGroupTransfer(requestId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["account-group-transfers"] });
      queryClient.invalidateQueries({ queryKey: ["account-group-transfer-counts"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
    },
  });
}

export function useRejectAccountGroupTransfer() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { requestId: string; reason: string }) =>
      rejectAccountGroupTransfer(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["account-group-transfers"] });
      queryClient.invalidateQueries({ queryKey: ["account-group-transfer-counts"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["accounts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["vacancies"] });
    },
  });
}

// ============================================================================
// 9. Reliever Endorsements & Coverage Requests
// ============================================================================

export type RelieverEndorsementItem = {
  requestId: string;
  employeeId: string;
  employeeNumber: string | null;
  employeeName: string | null;
  poolType: string | null;
  requestedAccount: string | null;
  requestedStore: string | null;
  requestedGroup: string | null;
  priority: string;
  startDate: string | null;
  endDate: string | null;
  reason: string | null;
  status: string;
  requestedBy: string | null;
  rejectionReason: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  convertedAssignmentId: string | null;
  createdAt: string;
  requestAgeDays: number | null;
  escalationLevel: string | null;
  notifyTargetRole: string | null;
};

export type CoverageGroupRequestItem = {
  id: string;
  requestType: string;
  status: string;
  accountId: string | null;
  accountName: string | null;
  positionId: string | null;
  employmentType: string | null;
  targetCoverageGroupId: string | null;
  targetCoverageGroupName: string | null;
  targetCoverageGroupCode: string | null;
  sourceCoverageGroupId: string | null;
  destinationCoverageGroupId: string | null;
  payload: Record<string, unknown>;
  reason: string | null;
  requestedBy: string;
  requestedByName: string;
  requestedByRole: string | null;
  requestedAt: string;
  approvedBy: string | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedBy: string | null;
  rejectedByName: string | null;
  rejectedAt: string | null;
  rejectionReason: string | null;
  reviewerRemarks: string | null;
  executionSummary: Record<string, unknown> | null;
  createdAt: string;
};

export async function fetchRelieverEndorsements(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<RelieverEndorsementItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("v_workforce_assignment_request_queue")
    .select(`
      request_id,
      employee_id,
      employee_number,
      employee_name,
      pool_type,
      requested_account,
      requested_store,
      requested_group,
      priority,
      start_date,
      end_date,
      reason,
      status,
      requested_by,
      rejection_reason,
      reviewed_by,
      reviewed_at,
      converted_assignment_id,
      created_at,
      request_age_days,
      escalation_level,
      notify_target_role
    `);

  if (tab === "pending") {
    query = query.in("status", ["Pending", "pending", "For Review", "for review"]);
  } else if (tab === "approved") {
    query = query.in("status", ["Approved", "approved", "Completed", "completed"]);
  } else if (tab === "rejected") {
    query = query.in("status", ["Rejected", "rejected", "Cancelled", "cancelled"]);
  }

  const { data, error } = await applyPagination(
    query
      .order("request_age_days", { ascending: false })
      .order("created_at", { ascending: true }),
    pagination
  );

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  return (data ?? []).map((row) => ({
    requestId: row.request_id,
    employeeId: row.employee_id,
    employeeNumber: row.employee_number ?? null,
    employeeName: row.employee_name ? formatPersonName(null, null, null, row.employee_name) : null,
    poolType: row.pool_type ?? null,
    requestedAccount: row.requested_account ?? null,
    requestedStore: row.requested_store ?? null,
    requestedGroup: row.requested_group ?? null,
    priority: row.priority ?? "Normal",
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    reason: row.reason ?? null,
    status: row.status ?? "Pending",
    requestedBy: row.requested_by ?? null,
    rejectionReason: row.rejection_reason ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    convertedAssignmentId: row.converted_assignment_id ?? null,
    createdAt: row.created_at,
    requestAgeDays: row.request_age_days !== null ? Number(row.request_age_days) : null,
    escalationLevel: row.escalation_level ?? null,
    notifyTargetRole: row.notify_target_role ?? null,
  }));
}

export const fetchPendingRelieverEndorsements = () => fetchRelieverEndorsements("pending");

export async function fetchRelieverCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase.from("v_workforce_assignment_request_queue").select("status");
  if (error) {
    console.error("[fetchRelieverCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "for review") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }
  return { pending, approved, rejected };
}

/**
 * Fetches Coverage Requests (roving coverage structures) joined with accounts and coverage groups.
 */
export async function fetchCoverageRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<CoverageGroupRequestItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("coverage_requests")
    .select(`
      id,
      request_type,
      status,
      account_id,
      position_id,
      employment_type,
      target_coverage_group_id,
      source_coverage_group_id,
      destination_coverage_group_id,
      payload,
      reason,
      requested_by,
      requested_by_name,
      requested_by_role,
      requested_at,
      approved_by,
      approved_by_name,
      approved_at,
      rejected_by,
      rejected_by_name,
      rejected_at,
      rejection_reason,
      reviewer_remarks,
      execution_summary,
      created_at,
      accounts:accounts!account_id (
        account_name
      ),
      target_coverage_group:coverage_groups!target_coverage_group_id (
        coverage_code,
        area_name
      )
    `);

  if (tab === "pending") {
    query = query.in("status", ["pending", "draft"]);
  } else if (tab === "approved") {
    query = query.in("status", ["approved"]);
  } else if (tab === "rejected") {
    query = query.in("status", ["rejected", "cancelled"]);
  }

  const { data, error } = await applyPagination(
    query
      .is("archived_at", null)
      .order("created_at", { ascending: false }),
    pagination
  );

  if (error) {
    console.error("[fetchCoverageRequests] query failed:", error);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }

  type RawCoverageRow = {
    id: string;
    request_type: string;
    status: string;
    account_id: string | null;
    position_id: string | null;
    employment_type: string | null;
    target_coverage_group_id: string | null;
    source_coverage_group_id: string | null;
    destination_coverage_group_id: string | null;
    payload: Record<string, unknown> | null;
    reason: string | null;
    requested_by: string;
    requested_by_name: string;
    requested_by_role: string | null;
    requested_at: string;
    approved_by: string | null;
    approved_by_name: string | null;
    approved_at: string | null;
    rejected_by: string | null;
    rejected_by_name: string | null;
    rejected_at: string | null;
    rejection_reason: string | null;
    reviewer_remarks: string | null;
    execution_summary: Record<string, unknown> | null;
    created_at: string;
    accounts?: { account_name?: string } | null;
    target_coverage_group?: { coverage_code?: string; area_name?: string } | null;
  };

  return ((data as unknown as RawCoverageRow[]) ?? []).map((row) => ({
    id: row.id,
    requestType: row.request_type,
    status: row.status,
    accountId: row.account_id ?? null,
    accountName: row.accounts?.account_name ?? null,
    positionId: row.position_id ?? null,
    employmentType: row.employment_type ?? null,
    targetCoverageGroupId: row.target_coverage_group_id ?? null,
    targetCoverageGroupName: row.target_coverage_group?.area_name ?? null,
    targetCoverageGroupCode: row.target_coverage_group?.coverage_code ?? null,
    sourceCoverageGroupId: row.source_coverage_group_id ?? null,
    destinationCoverageGroupId: row.destination_coverage_group_id ?? null,
    payload: row.payload ?? {},
    reason: row.reason ?? null,
    requestedBy: row.requested_by,
    requestedByName: row.requested_by_name,
    requestedByRole: row.requested_by_role ?? null,
    requestedAt: row.requested_at,
    approvedBy: row.approved_by ?? null,
    approvedByName: row.approved_by_name ?? null,
    approvedAt: row.approved_at ?? null,
    rejectedBy: row.rejected_by ?? null,
    rejectedByName: row.rejected_by_name ?? null,
    rejectedAt: row.rejected_at ?? null,
    rejectionReason: row.rejection_reason ?? null,
    reviewerRemarks: row.reviewer_remarks ?? null,
    executionSummary: row.execution_summary ?? null,
    createdAt: row.created_at,
  }));
}

export const fetchPendingCoverageRequests = () => fetchCoverageRequests("pending");

export async function fetchCoverageCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data, error } = await supabase.from("coverage_requests").select("status").is("archived_at", null);
  if (error) {
    console.error("[fetchCoverageCounts] query failed:", error.code, error.message);
    if (error.code === "42501") {
      throw new RequestDataError("unauthorized", "Unauthorized: Scoped access restricted.");
    }
    throw new RequestDataError("generic", error.message);
  }
  if (!data) return { pending: 0, approved: 0, rejected: 0 };
  let pending = 0;
  let approved = 0;
  let rejected = 0;
  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending" || s === "draft") pending++;
    else if (s === "approved") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }
  return { pending, approved, rejected };
}

/**
 * Approves a Reliever Coverage request.
 * Invokes approve_reliever_coverage_request(p_request_id, p_assigned_employee_id, p_notes).
 */
export async function approveRelieverCoverageRequest({
  requestId,
  assignedEmployeeId,
  notes,
}: {
  requestId: string;
  assignedEmployeeId?: string;
  notes?: string;
}): Promise<void> {
  const supabase = createClient();

  const { error } = await supabase.rpc("approve_reliever_coverage_request", {
    p_request_id: requestId,
    p_assigned_employee_id: assignedEmployeeId || null,
    p_notes: notes?.trim() || null,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Data Team, Head Admin, or Super Admin can approve reliever coverage requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

/**
 * Rejects a Reliever Coverage request.
 * Invokes reject_reliever_coverage_request(p_request_id, p_rejection_reason).
 */
export async function rejectRelieverCoverageRequest({
  requestId,
  reason,
}: {
  requestId: string;
  reason: string;
}): Promise<void> {
  const supabase = createClient();
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  const { error } = await supabase.rpc("reject_reliever_coverage_request", {
    p_request_id: requestId,
    p_rejection_reason: trimmed,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Data Team, Head Admin, or Super Admin can reject reliever coverage requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

/**
 * Approves a Coverage Request (roving coverage structure).
 * Invokes approve_coverage_request(p_coverage_request_id, p_reviewer_remarks).
 */
export async function approveCoverageRequest({
  coverageRequestId,
  reviewerRemarks,
  employeeHomeStores,
}: {
  coverageRequestId: string;
  reviewerRemarks?: string;
  employeeHomeStores?: Record<string, string>;
}): Promise<void> {
  const supabase = createClient();

  const { error } = await supabase.rpc("approve_coverage_request", {
    p_coverage_request_id: coverageRequestId,
    p_reviewer_remarks: reviewerRemarks?.trim() || null,
    p_employee_home_stores: employeeHomeStores ?? null,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Head Admin or Super Admin can approve coverage structure requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

/**
 * Rejects a Coverage Request (roving coverage structure).
 * Invokes reject_coverage_request(p_coverage_request_id, p_rejection_reason, p_reviewer_remarks).
 */
export async function rejectCoverageRequest({
  coverageRequestId,
  rejectionReason,
  reviewerRemarks,
}: {
  coverageRequestId: string;
  rejectionReason: string;
  reviewerRemarks?: string;
}): Promise<void> {
  const supabase = createClient();
  const trimmed = rejectionReason.trim();
  if (!trimmed) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  const { error } = await supabase.rpc("reject_coverage_request", {
    p_coverage_request_id: coverageRequestId,
    p_rejection_reason: trimmed,
    p_reviewer_remarks: reviewerRemarks?.trim() || null,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Head Admin or Super Admin can reject coverage structure requests."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

export function useRelieverEndorsements(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["reliever-endorsements", tab, pagination],
    queryFn: () => fetchRelieverEndorsements(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingRelieverEndorsements = () => useRelieverEndorsements("pending");

export function useRelieverCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["reliever-counts"],
    queryFn: () => fetchRelieverCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useCoverageRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["coverage-group-requests", tab, pagination],
    queryFn: () => fetchCoverageRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export const usePendingCoverageRequests = () => useCoverageRequests("pending");

export function useCoverageCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["coverage-counts"],
    queryFn: () => fetchCoverageCounts(),
    enabled: options?.enabled ?? true,
    retry: 1,
  });
}

export function useApproveRelieverCoverage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: {
      requestId: string;
      assignedEmployeeId?: string;
      notes?: string;
    }) => approveRelieverCoverageRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["reliever-endorsements"] });
      queryClient.invalidateQueries({ queryKey: ["reliever-counts"] });
      queryClient.invalidateQueries({ queryKey: ["workforce-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export function useRejectRelieverCoverage() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { requestId: string; reason: string }) =>
      rejectRelieverCoverageRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["reliever-endorsements"] });
      queryClient.invalidateQueries({ queryKey: ["reliever-counts"] });
      queryClient.invalidateQueries({ queryKey: ["workforce-assignments"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
    },
  });
}

export function useApproveCoverageRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: {
      coverageRequestId: string;
      reviewerRemarks?: string;
    }) => approveCoverageRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-group-requests"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-counts"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-groups"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["cencom"] });
    },
  });
}

export function useRejectCoverageRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: {
      coverageRequestId: string;
      rejectionReason: string;
      reviewerRemarks?: string;
    }) => rejectCoverageRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-group-requests"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-counts"] });
      queryClient.invalidateQueries({ queryKey: ["coverage-groups"] });
      queryClient.invalidateQueries({ queryKey: ["stores"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["cencom"] });
    },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Plantilla Approvals (Candidate Endorsement & Deployment Queue)
// Ported from Mobile: ApprovalService & ApprovalScreen
// ─────────────────────────────────────────────────────────────────────────────

export interface PlantillaApprovalItem {
  id: string;
  hrEmplocId: string;
  applicantName: string;
  vcode: string;
  account: string;
  position: string;
  emplocNo: string;
  requestedBy: string;
  status: "pending" | "approved" | "rejected";
  reviewedBy: string | null;
  reviewedAt: string | null;
  remarks: string | null;
  createdAt: string;
}

export async function fetchPlantillaApprovals(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
): Promise<PlantillaApprovalItem[]> {
  const supabase = createClient();

  let query = supabase
    .from("plantilla_approvals")
    .select("id, hr_emploc_id, applicant_name, vcode, account, position, emploc_no, requested_by, status, reviewed_by, reviewed_at, remarks, created_at")
    .or("is_archived.is.null,is_archived.eq.false")
    .is("suppressed_by_batch_id", null)
    .order("created_at", { ascending: false });

  if (tab === "pending") {
    query = query.ilike("status", "pending");
  } else if (tab === "approved") {
    query = query.or("status.ilike.approved,status.ilike.completed");
  } else if (tab === "rejected") {
    query = query.or("status.ilike.rejected,status.ilike.cancelled");
  }

  const { data, error } = await applyPagination(query, pagination);

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Access to plantilla approvals is restricted."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  if (!data) return [];

  return (data as Array<{
    id: string;
    hr_emploc_id: string;
    applicant_name: string;
    vcode: string;
    account: string;
    position: string;
    emploc_no: string;
    requested_by: string;
    status: string;
    reviewed_by: string | null;
    reviewed_at: string | null;
    remarks: string | null;
    created_at: string;
  }>).map((r) => {
    const rawStatus = (r.status || "").toLowerCase();
    const normalizedStatus: "pending" | "approved" | "rejected" =
      rawStatus === "approved" || rawStatus === "completed"
        ? "approved"
        : rawStatus === "rejected" || rawStatus === "cancelled"
        ? "rejected"
        : "pending";

    return {
      id: r.id,
      hrEmplocId: r.hr_emploc_id,
      applicantName: formatPersonName(r.applicant_name),
      vcode: r.vcode,
      account: r.account,
      position: r.position,
      emplocNo: r.emploc_no,
      requestedBy: formatPersonName(r.requested_by),
      status: normalizedStatus,
      reviewedBy: r.reviewed_by ? formatPersonName(r.reviewed_by) : null,
      reviewedAt: r.reviewed_at,
      remarks: r.remarks,
      createdAt: r.created_at,
    };
  });
}

export async function fetchPlantillaApprovalCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();

  const { data, error } = await supabase
    .from("plantilla_approvals")
    .select("status");

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Access to plantilla approvals is restricted."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  if (!data) return { pending: 0, approved: 0, rejected: 0 };

  let pending = 0;
  let approved = 0;
  let rejected = 0;

  for (const row of data) {
    const s = (row.status || "").toLowerCase();
    if (s === "pending") pending++;
    else if (s === "approved" || s === "completed") approved++;
    else if (s === "rejected" || s === "cancelled") rejected++;
  }

  return { pending, approved, rejected };
}

export async function approvePlantillaRequest(approvalId: string): Promise<void> {
  const supabase = createClient();

  const { data, error } = await supabase.rpc("approve_plantilla_request", {
    p_approval_id: approvalId,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Data Team (level 30+) or higher can approve candidate plantilla deployments."
      );
    }
    throw new RequestDataError("generic", error.message);
  }

  if (data && typeof data === "object" && (data as { ok?: boolean }).ok === false) {
    throw new RequestDataError(
      "generic",
      (data as { error?: string }).error || "Failed to approve candidate plantilla deployment."
    );
  }
}

export async function rejectPlantillaRequest({
  approvalId,
  remarks,
}: {
  approvalId: string;
  remarks: string;
}): Promise<void> {
  const supabase = createClient();
  const trimmed = remarks.trim();
  if (!trimmed) {
    throw new RequestDataError("validation", "A rejection reason/remarks is required.");
  }

  const { error } = await supabase.rpc("reject_plantilla_request", {
    p_approval_id: approvalId,
    p_remarks: trimmed,
  });

  if (error) {
    if (error.code === "42501") {
      throw new RequestDataError(
        "unauthorized",
        "Unauthorized: Only Data Team (level 30+) or higher can reject candidate plantilla deployments."
      );
    }
    throw new RequestDataError("generic", error.message);
  }
}

export function usePlantillaApprovals(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams
) {
  return useQuery({
    queryKey: ["plantilla-approvals", tab, pagination],
    queryFn: () => fetchPlantillaApprovals(tab, pagination),
  });
}

export const usePendingPlantillaApprovals = () => usePlantillaApprovals("pending");

export function usePlantillaApprovalCounts() {
  return useQuery({
    queryKey: ["plantilla-approval-counts"],
    queryFn: () => fetchPlantillaApprovalCounts(),
    retry: 1,
  });
}

export function useApprovePlantillaRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (approvalId: string) => approvePlantillaRequest(approvalId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-approvals"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-approval-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["hr-emploc"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy"] });
    },
  });
}

export function useRejectPlantillaRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { approvalId: string; remarks: string }) =>
      rejectPlantillaRequest(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-approvals"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-approval-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["hr-emploc"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy"] });
    },
  });
}

// ─── Account Archives Queue (SA Approval) ───────────────────────────────────

export interface AccountArchiveItem {
  id: string;
  accountId: string | null;
  accountName: string;
  proposedMotherAccountName?: string | null;
  accountCode: string | null;
  groupName: string | null;
  remarks: string;
  requestedBy: string;
  requestedAt: string;
  status: ApprovalStatusTab;
  reviewedAt: string | null;
  reviewerRemarks?: string | null;
  activeHeadcount: number;
  vacantHeadcount: number;
}

export async function fetchAccountArchiveRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
): Promise<{
  data: AccountArchiveItem[];
  totalCount: number;
}> {
  const supabase = createClient();
  const page = pagination?.page ?? 1;
  const pageSize = pagination?.limit ?? 20;
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  let query = supabase
    .from("notifications")
    .select("id, title, message, reference_id, is_archived, created_at, read_at", { count: "exact" })
    .eq("event_type", "account_archive_request")
    .order("created_at", { ascending: false });

  if (tab === "pending") {
    query = query.eq("is_archived", false);
  } else if (tab === "approved") {
    query = query.eq("is_archived", true).not("message", "ilike", "[REJECTED:%");
  } else if (tab === "rejected") {
    query = query.eq("is_archived", true).ilike("message", "[REJECTED:%");
  }

  const { data: notifs, count, error } = await query.range(from, to);

  if (error) {
    throw new RequestDataError("generic", error.message);
  }

  if (!notifs || notifs.length === 0) {
    return { data: [], totalCount: count ?? 0 };
  }

  // Fetch account data
  const accountIds = Array.from(new Set(notifs.map((n) => n.reference_id).filter(Boolean)));
  const { data: accounts } = await supabase
    .from("accounts")
    .select(`
      id,
      account_name,
      account_code,
      group_id,
      groups (
        group_name
      )
    `)
    .in("id", accountIds);

  const accountMap = new Map((accounts ?? []).map((a) => [a.id, a]));

  const items: AccountArchiveItem[] = notifs.map((n) => {
    const acc = accountMap.get(n.reference_id);
    const rawMsg = n.message || "";

    // Parse remarks and reviewer remarks
    let remarks = rawMsg;
    let reviewerRemarks: string | null = null;

    if (rawMsg.startsWith("[REJECTED:")) {
      const closingBracket = rawMsg.indexOf("]");
      if (closingBracket !== -1) {
        reviewerRemarks = rawMsg.slice("[REJECTED:".length, closingBracket).trim();
        remarks = rawMsg.slice(closingBracket + 1).trim();
      }
    }

    // Parse requester if present in message
    let requestedBy = "Admin";
    const requesterMatch = remarks.match(/Requester:\s*([^|]+)/i);
    if (requesterMatch) {
      requestedBy = requesterMatch[1].trim();
    }

    // Parse actual and vacant if present
    let activeHeadcount = 0;
    let vacantHeadcount = 0;
    const hcMatch = remarks.match(/Active:\s*(\d+)\s*\|\s*Vacant:\s*(\d+)/i);
    if (hcMatch) {
      activeHeadcount = parseInt(hcMatch[1], 10);
      vacantHeadcount = parseInt(hcMatch[2], 10);
    }

    const remarksMatch = remarks.match(/Remarks:\s*(.*)$/i);
    if (remarksMatch) {
      remarks = remarksMatch[1].trim();
    }

    const groupName = Array.isArray(acc?.groups)
      ? ((acc.groups[0] as unknown as Record<string, unknown>)?.group_name as string | null)
      : acc?.groups && typeof acc.groups === "object"
      ? ((acc.groups as unknown as Record<string, unknown>).group_name as string | null)
      : null;

    return {
      id: n.id,
      accountId: n.reference_id,
      accountName: acc?.account_name || n.title.replace(/^Account Archive Request:\s*/i, "").trim() || "Account",
      accountCode: acc?.account_code || null,
      groupName,
      remarks,
      requestedBy,
      requestedAt: n.created_at,
      status: tab,
      reviewedAt: n.read_at,
      reviewerRemarks,
      activeHeadcount,
      vacantHeadcount,
    };
  });

  return {
    data: items,
    totalCount: count ?? items.length,
  };
}

export async function fetchAccountArchiveCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData?.session) return { pending: 0, approved: 0, rejected: 0 };
  const { data, error } = await supabase
    .from("notifications")
    .select("id, is_archived, message")
    .eq("event_type", "account_archive_request");

  if (error || !data) return { pending: 0, approved: 0, rejected: 0 };

  let pending = 0;
  let approved = 0;
  let rejected = 0;

  for (const row of data) {
    if (!row.is_archived) {
      pending++;
    } else if (row.message && row.message.startsWith("[REJECTED:")) {
      rejected++;
    } else {
      approved++;
    }
  }

  return { pending, approved, rejected };
}

export async function approveAccountArchive({
  notificationId,
  accountId,
  accountName,
}: {
  notificationId: string;
  accountId: string;
  accountName?: string;
}): Promise<void> {
  const supabase = createClient();

  // Try dedicated RPC first
  const { error: rpcError } = await supabase.rpc("approve_account_archive", {
    p_notification_id: notificationId,
  });

  if (!rpcError) {
    return;
  }

  console.warn("[approveAccountArchive] RPC unavailable, falling back to direct update:", rpcError);

  // 1. Mark account inactive in public.accounts
  const { error: accountError } = await supabase
    .from("accounts")
    .update({
      is_active: false,
      status: "Inactive",
      updated_at: new Date().toISOString(),
    })
    .eq("id", accountId);

  if (accountError) {
    throw new RequestDataError("generic", accountError.message || "Failed to update account status.");
  }

  // 2. Mark notification reviewed
  const { error: notifError } = await supabase
    .from("notifications")
    .update({
      is_read: true,
      is_archived: true,
      read_at: new Date().toISOString(),
    })
    .eq("id", notificationId);

  if (notifError) {
    console.error("[PostgREST Schema Error] Failed to update notification on approve:", notifError);
    await supabase.rpc("mark_notification_read", { p_notification_id: notificationId });
  }

  // 3. Log audit trail
  try {
    await supabase.from("audit_logs").insert({
      module: "plantilla",
      action: "UPDATE",
      record_id: accountId,
      new_data: {
        event: "ACCOUNT_ARCHIVE_APPROVED",
        account_id: accountId,
        account_name: accountName,
        notification_id: notificationId,
      },
    });
  } catch (e) {
    console.warn("Failed to insert approval audit log:", e);
  }
}

export async function rejectAccountArchive({
  notificationId,
  remarks,
}: {
  notificationId: string;
  accountId?: string;
  accountName?: string;
  remarks: string;
}): Promise<void> {
  const supabase = createClient();
  const trimmedRemarks = remarks.trim();

  if (!trimmedRemarks) {
    throw new RequestDataError("validation", "A rejection reason is required.");
  }

  // Try dedicated RPC first
  const { error: rpcError } = await supabase.rpc("reject_account_archive", {
    p_notification_id: notificationId,
    p_reason: trimmedRemarks,
  });

  if (!rpcError) {
    return;
  }

  console.warn("[rejectAccountArchive] RPC unavailable, falling back to direct update:", rpcError);

  const { data: notif, error: fetchErr } = await supabase
    .from("notifications")
    .select("message")
    .eq("id", notificationId)
    .single();

  if (fetchErr) {
    console.error("[PostgREST Schema Error] Failed to fetch notification on reject:", fetchErr);
    throw new RequestDataError("generic", fetchErr.message || "Failed to find archive notification.");
  }

  const updatedMessage = `[REJECTED: ${trimmedRemarks}] ${notif?.message ?? ""}`;

  const { error: notifError } = await supabase
    .from("notifications")
    .update({
      is_read: true,
      is_archived: true,
      message: updatedMessage,
      read_at: new Date().toISOString(),
    })
    .eq("id", notificationId);

  if (notifError) {
    console.error("[PostgREST Schema Error] Failed to update notification on reject:", notifError);
    throw new RequestDataError("generic", notifError.message || "Failed to update notification status.");
  }

  // Log audit trail
  try {
    await supabase.from("audit_logs").insert({
      module: "approvals",
      action: "UPDATE",
      record_id: notificationId,
      new_data: {
        event: "ACCOUNT_ARCHIVE_REJECTED",
        notification_id: notificationId,
        rejection_remarks: trimmedRemarks,
      },
    });
  } catch (e) {
    console.warn("Failed to insert rejection audit log:", e);
  }
}

export function useAccountArchiveRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["account-archive-requests", tab, pagination],
    queryFn: () => fetchAccountArchiveRequests(tab, pagination),
    enabled: options?.enabled ?? true,
  });
}

export function useAccountArchiveCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["account-archive-counts"],
    queryFn: () => fetchAccountArchiveCounts(),
    enabled: options?.enabled ?? true,
    refetchInterval: 120000,
  });
}

export function useApproveAccountArchive() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { notificationId: string; accountId: string; accountName: string }) =>
      approveAccountArchive(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["account-archive-requests"] });
      queryClient.invalidateQueries({ queryKey: ["account-archive-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla", "allowed-accounts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla", "account-metrics"] });
    },
  });
}

export function useRejectAccountArchive() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: {
      notificationId: string;
      accountId: string;
      accountName: string;
      remarks: string;
    }) => rejectAccountArchive(params),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["account-archive-requests"] });
      queryClient.invalidateQueries({ queryKey: ["account-archive-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
    },
  });
}

// ─── Rollbacks Approval Queue ────────────────────────────────────────────────

export interface RollbackApprovalItem {
  id: string;
  batchType: "plantilla" | "vacancy";
  fileName: string;
  status: string;
  rollbackStatus?: string;
  rollbackReason?: string;
  rollbackReasonCode?: string;
  rollbackReasonNote?: string;
  rollbackRequestedBy?: string;
  rollbackRequestedByName?: string;
  rollbackRequestedAt?: string;
  rollbackApprovedBy?: string;
  rollbackApprovedByName?: string;
  rollbackApprovedAt?: string;
  rollbackRemainingSeconds?: number;
  rollbackAllowed?: boolean;
  rollbackBlockReason?: string;
  canEmergencyRollback?: boolean;
  groupName?: string;
  accountName?: string;
  uploadedBy?: string;
  uploadedAt?: string;
  approvedBy?: string;
  approvedAt?: string;
  totalRows?: number;
  storesCount?: number;
  validRows?: number;
  blockedRows?: number;
}

export async function fetchRollbackApprovalRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
): Promise<{
  data: RollbackApprovalItem[];
  totalCount: number;
}> {
  const [plantillaBatches, vacancyBatches] = await Promise.all([
    fetchPlantillaImportBatches().catch(() => []),
    fetchVacancyImportBatches().catch(() => []),
  ]);

  const items: RollbackApprovalItem[] = [];

  for (const b of plantillaBatches) {
    items.push({
      id: b.id,
      batchType: "plantilla",
      fileName: b.fileName,
      status: b.status,
      rollbackStatus: b.rollbackStatus,
      rollbackReason: b.rollbackReason,
      rollbackReasonCode: b.rollbackReasonCode,
      rollbackReasonNote: b.rollbackReasonNote,
      rollbackRequestedBy: b.rollbackRequestedBy,
      rollbackRequestedByName: b.rollbackRequestedBy,
      rollbackRequestedAt: b.rollbackRequestedAt,
      rollbackApprovedBy: b.rollbackApprovedBy,
      rollbackApprovedByName: b.rollbackApprovedBy,
      rollbackApprovedAt: b.rollbackApprovedAt,
      rollbackRemainingSeconds: b.rollbackRemainingSeconds,
      rollbackAllowed: b.rollbackAllowed,
      rollbackBlockReason: b.rollbackBlockReason,
      canEmergencyRollback: b.canEmergencyRollback,
      groupName: b.groupName,
      accountName: b.accountName,
      uploadedBy: b.uploadedBy,
      uploadedAt: b.uploadedAt,
      approvedBy: b.approvedByName || b.approvedBy,
      approvedAt: b.approvedAt,
      totalRows: b.totalRows,
      storesCount: b.committedStores ?? b.newStoresCount,
      validRows: b.validRows,
      blockedRows: b.blockedRows,
    });
  }

  for (const b of vacancyBatches) {
    items.push({
      id: b.id,
      batchType: "vacancy",
      fileName: b.fileName,
      status: b.status,
      rollbackStatus: b.rollbackStatus,
      rollbackReason: b.rollbackReason,
      rollbackReasonCode: b.rollbackReasonCode,
      rollbackReasonNote: b.rollbackReasonNote,
      rollbackRequestedBy: b.rollbackRequestedBy,
      rollbackRequestedByName: b.rollbackRequestedBy,
      rollbackRequestedAt: b.rollbackRequestedAt,
      rollbackApprovedBy: b.rollbackApprovedBy,
      rollbackApprovedByName: b.rollbackApprovedBy,
      rollbackApprovedAt: b.rollbackApprovedAt,
      rollbackRemainingSeconds: b.rollbackRemainingSeconds,
      rollbackAllowed: b.rollbackAllowed,
      rollbackBlockReason: b.rollbackBlockReason,
      canEmergencyRollback: b.canEmergencyRollback,
      groupName: b.groupName,
      accountName: b.accountName,
      uploadedBy: b.uploadedBy,
      uploadedAt: b.createdAt,
      approvedBy: b.approvedBy,
      approvedAt: b.approvedAt,
      totalRows: b.totalRows,
      storesCount: undefined,
      validRows: b.validRows,
      blockedRows: b.blockedRows,
    });
  }

  const filtered = items.filter((item) => {
    if (tab === "pending") {
      return item.rollbackStatus === "requested" && item.status === "approved";
    }
    if (tab === "approved") {
      return item.rollbackStatus === "completed" || item.status === "rolled_back";
    }
    if (tab === "rejected") {
      return item.rollbackStatus === "rejected" || item.rollbackStatus === "failed";
    }
    return true;
  });

  filtered.sort((a, b) => {
    const timeA = new Date(a.rollbackRequestedAt || a.uploadedAt || 0).getTime();
    const timeB = new Date(b.rollbackRequestedAt || b.uploadedAt || 0).getTime();
    return timeB - timeA;
  });

  const page = pagination?.page ?? 1;
  const pageSize = pagination?.limit ?? 10;
  const from = (page - 1) * pageSize;
  const paginated = filtered.slice(from, from + pageSize);

  return {
    data: paginated,
    totalCount: filtered.length,
  };
}

export async function fetchRollbackApprovalCounts(): Promise<RequestStatusCounts> {
  const supabase = createClient();
  const [pBatches, vBatches] = await Promise.all([
    supabase
      .from("plantilla_import_batches")
      .select("id, status, rollback_status"),
    supabase
      .from("vacancy_import_batches")
      .select("id, status, rollback_status"),
  ]);

  let pending = 0;
  let approved = 0;
  let rejected = 0;

  const countRow = (row: { status: string | null; rollback_status: string | null }) => {
    if (row.status === "rolled_back" || row.rollback_status === "completed") {
      approved++;
    } else if (row.rollback_status === "requested" && row.status === "approved") {
      pending++;
    } else if (row.rollback_status === "rejected" || row.rollback_status === "failed") {
      rejected++;
    }
  };

  (pBatches.data || []).forEach(countRow);
  (vBatches.data || []).forEach(countRow);

  return { pending, approved, rejected };
}

export function useRollbackApprovalRequests(
  tab: ApprovalStatusTab = "pending",
  pagination?: RequestPaginationParams,
  options?: { enabled?: boolean }
) {
  return useQuery({
    queryKey: ["rollback-approval-requests", tab, pagination?.page, pagination?.limit],
    queryFn: () => fetchRollbackApprovalRequests(tab, pagination),
    enabled: options?.enabled ?? true,
    staleTime: 10_000,
  });
}

export function useRollbackApprovalCounts(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ["rollback-approval-counts"],
    queryFn: fetchRollbackApprovalCounts,
    enabled: options?.enabled ?? true,
    staleTime: 10_000,
  });
}

export function useApproveRollbackRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: { id: string; batchType: "plantilla" | "vacancy" }) => {
      if (params.batchType === "plantilla") {
        return await approvePlantillaImportRollback(params.id);
      } else {
        return await approveVacancyImportRollback(params.id);
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["rollback-approval-requests"] });
      queryClient.invalidateQueries({ queryKey: ["rollback-approval-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla"] });
    },
  });
}

export function useRejectRollbackRequest() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (params: { id: string; batchType: "plantilla" | "vacancy"; reason?: string }) => {
      if (params.batchType === "plantilla") {
        return await rejectPlantillaImportRollback({
          batchId: params.id,
          reason: params.reason || "Rejected by Administrator",
        });
      } else {
        const supabase = createClient();
        const { error } = await supabase
          .from("vacancy_import_batches")
          .update({
            rollback_status: "rejected",
            rollback_reason_note: params.reason || "Rejected by Administrator",
          })
          .eq("id", params.id);
        if (error) throw error;
        return { success: true };
      }
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["request-category-counts"] });
      queryClient.invalidateQueries({ queryKey: ["rollback-approval-requests"] });
      queryClient.invalidateQueries({ queryKey: ["rollback-approval-counts"] });
      queryClient.invalidateQueries({ queryKey: ["plantilla-import-batches"] });
      queryClient.invalidateQueries({ queryKey: ["vacancy-import-batches"] });
    },
  });
}


