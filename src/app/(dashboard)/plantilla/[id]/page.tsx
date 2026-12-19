"use client";
import { EditWorkTermsModal } from "@/components/plantilla/EditWorkTermsModal";
import { fetchPlantillaCompensation } from "@/lib/queries/plantillaWorkTerms";

import { useState, useEffect, useMemo, Suspense } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRightLeft,
  Briefcase,
  Calendar,
  CalendarClock,
  CreditCard,
  Eye,
  EyeOff,
  HeartPulse,
  Home,
  IdCard,
  Pencil,
  RefreshCw,
  Share2,
  Shield,
  ShieldCheck,
  Store,
  Trash2,
  User,
  UserCheck,
  UserMinus,
  UserX,
  AlertTriangle,
  CheckCircle2,
  FileText,
  Building2,
  Copy,
  Check,
} from "lucide-react";
import {
  getWebPlantillaDetail,
  syncPlantillaMika,
  deriveDeactivationOverlay,
  deriveTransferOverlay,
  PlantillaDataError,
  type PlantillaAuditTimelineItem,
} from "@/lib/queries/plantilla";
import { useCurrentUser, isPlantillaLifecycleRole } from "@/lib/auth";
import { isOpsTeam } from "@/lib/rbac";
import { DataState } from "@/components/shared/DataState";
import { StatusBadge, type BadgeVariant } from "@/components/ui/StatusBadge";
import { InitiateSeparationModal } from "@/components/plantilla/InitiateSeparationModal";
import { UpdateEmploymentStatusModal } from "@/components/plantilla/UpdateEmploymentStatusModal";
import { RequestDeactivationModal } from "@/components/plantilla/RequestDeactivationModal";
import { RequestPlantillaDeletionModal } from "@/components/plantilla/RequestPlantillaDeletionModal";
import { TransferPersonnelModal } from "@/components/plantilla/TransferPersonnelModal";
import { UpdateScheduleModal } from "@/components/plantilla/UpdateScheduleModal";
import { ReassignHrcoModal } from "@/components/plantilla/ReassignHrcoModal";
import { useInheritedHrcoMap } from "@/components/hr-emploc/useInheritedHrco";
import { formatPosition } from "@/lib/utils/displayText";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function statusVariant(status: string | null | undefined): BadgeVariant {
  switch ((status ?? "").toLowerCase().trim()) {
    case "active":
      return "success";
    case "on leave":
    case "on_leave":
      return "warning";
    case "floating":
      return "neutral";
    case "pending transfer":
    case "pending_transfer":
      return "info";
    case "pending separation":
    case "pending_separation":
    case "pending deactivation":
    case "pending_deactivation":
      return "danger";
    case "suspended":
      return "warning";
    case "inactive":
    case "terminated":
    case "resigned":
    case "awol":
    case "deactivated":
      return "neutral";
    default:
      return "neutral";
  }
}

function formatDate(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(dateStr));
  } catch {
    return dateStr;
  }
}

function formatBirthDateAndAge(dateStr: string | null | undefined): string {
  if (!dateStr || dateStr.trim() === "") return "—";
  const cleanStr = dateStr.trim();
  try {
    let birth: Date;
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanStr)) {
      const [year, month, day] = cleanStr.split("-").map(Number);
      birth = new Date(year, month - 1, day);
    } else {
      birth = new Date(cleanStr);
    }
    if (isNaN(birth.getTime()) || birth.getFullYear() < 1900) return "—";
    const now = new Date();
    if (birth > now) return "—";
    const formatted = new Intl.DateTimeFormat("en-PH", {
      year: "numeric",
      month: "short",
      day: "numeric",
    }).format(birth);
    let age = now.getFullYear() - birth.getFullYear();
    const m = now.getMonth() - birth.getMonth();
    if (m < 0 || (m === 0 && now.getDate() < birth.getDate())) {
      age--;
    }
    if (age >= 0 && age < 130) {
      return `${formatted} (${age} yrs old)`;
    }
    return formatted;
  } catch {
    return cleanStr;
  }
}

function formatEventDate(isoStr: string | null | undefined): string {
  if (!isoStr) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat("en-PH", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(new Date(isoStr));
  } catch {
    return isoStr;
  }
}

function getActivitySentence(
  item: PlantillaAuditTimelineItem,
  defaultStore?: string | null,
): { actor: string; action: string; note: string | null } {
  const actor = item.profileName?.trim() || "Operations";
  const label = item.eventLabel.toLowerCase();
  let action = "performed an operational update";
  let note = item.eventDescription?.trim() || null;

  if (label.includes("on leave") || label.includes("leave")) {
    action = "update the status to On Leave";
  } else if (label.includes("returned to active") || (label.includes("status") && label.includes("active"))) {
    action = "return the status to Active";
  } else if (label.includes("floating")) {
    action = "transfer employee to Floating";
  } else if (label.includes("resigned")) {
    action = "process separation as Resigned";
  } else if (label.includes("awol")) {
    action = "process separation as AWOL";
  } else if (label.includes("terminated")) {
    action = "process separation as Terminated";
  } else if (label.includes("separated")) {
    action = "process employee separation";
  } else if (label.includes("deactivation requested") || label.includes("request deactivation")) {
    action = "request employee deactivation";
  } else if (label.includes("deactivation request rejected")) {
    action = "reject employee deactivation request";
  } else if (label.includes("deactivation request resubmitted")) {
    action = "resubmit employee deactivation request";
  } else if (label.includes("deactivated")) {
    action = "finalize employee deactivation";
  } else if (label.includes("archived")) {
    action = "archive employee record";
  } else if (label.includes("schedule") || label.includes("allocation")) {
    action = "update the work schedule & allocation";
  } else if (label.includes("transfer approved")) {
    action = "approve employee transfer";
  } else if (label.includes("transfer requested")) {
    action = "request employee transfer";
  } else if (label.includes("transferred")) {
    action = "transfer employee to new store";
  } else if (label.includes("hr coordinator") || label.includes("hrco")) {
    action = "reassign HR Coordinator";
  } else if (label.includes("mika")) {
    action = "sync employee details from MIKA";
  } else if (label.includes("deletion")) {
    action = "request employee deletion";
  } else if (label.includes("deployed")) {
    const store = defaultStore || "store branch";
    action = `deploy employee to ${store}`;
    if (note && note.toLowerCase().includes("initial operational deployment")) {
      note = null;
    }
  }

  // Clear note if redundant with action or label
  if (
    note &&
    (note.toLowerCase() === label ||
      note.toLowerCase().includes("personnel successfully deactivated") ||
      note.toLowerCase().includes("deactivation request submitted") ||
      note.toLowerCase().includes("employment status updated to on leave") ||
      note.toLowerCase().includes("employment status returned to active"))
  ) {
    note = null;
  }

  return { actor, action, note };
}

function computeTenure(dateStr: string | null | undefined): string {
  if (!dateStr) return "—";
  try {
    const start = new Date(dateStr);
    if (isNaN(start.getTime())) return "—";

    const now = new Date();
    if (start > now) return "< 1 Month";

    let years = now.getFullYear() - start.getFullYear();
    let months = now.getMonth() - start.getMonth();

    if (now.getDate() < start.getDate()) {
      months--;
    }

    if (months < 0) {
      years--;
      months += 12;
    }

    const parts: string[] = [];
    if (years > 0) {
      parts.push(`${years} ${years === 1 ? "Year" : "Years"}`);
    }
    if (months > 0) {
      parts.push(`${months} ${months === 1 ? "Month" : "Months"}`);
    }

    if (parts.length === 0) {
      return "< 1 Month";
    }

    return parts.join(", ");
  } catch {
    return "—";
  }
}

function getInitials(
  firstName?: string | null,
  lastName?: string | null,
  displayName?: string | null
): string {
  if (firstName && lastName) {
    return `${firstName[0]}${lastName[0]}`.toUpperCase();
  }
  if (displayName) {
    const parts = displayName.replace(/,/g, "").trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    }
    if (parts.length === 1 && parts[0].length >= 2) {
      return parts[0].slice(0, 2).toUpperCase();
    }
  }
  return "EM";
}

function formatBenefitValue(
  value: string | null | undefined,
  isMasked: boolean,
  maskedFallback?: string | null
): string {
  if (!value && !maskedFallback) return "—";
  if (!isMasked) {
    return value || maskedFallback || "—";
  }
  if (maskedFallback && maskedFallback.includes("•")) {
    return maskedFallback;
  }
  const clean = (value || maskedFallback || "").trim();
  const digits = clean.replace(/\D/g, "");
  if (digits.length >= 4) {
    return `••••-••••-${digits.slice(-4)}`;
  }
  return clean ? `••••-••••-${clean.slice(-4)}` : "—";
}

type CategoryTab =
  | "employment"
  | "schedule_stores"
  | "benefits"
  | "activity";

// ---------------------------------------------------------------------------
// Main Component Content
// ---------------------------------------------------------------------------

function PlantillaEmployeeDetailContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();

  const plantillaId = params?.id ? String(params.id) : "";

  // Active Category Tab
  const [activeTab, setActiveTab] = useState<CategoryTab>("employment");
  const [showAllActivity, setShowAllActivity] = useState(false);
  const [isMasked, setIsMasked] = useState(true);
  const [revealSecondsLeft, setRevealSecondsLeft] = useState(0);

  useEffect(() => {
    if (isMasked) return;
    const interval = setInterval(() => {
      setRevealSecondsLeft((prev) => {
        if (prev <= 1) {
          setIsMasked(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [isMasked]);
  const [actionFeedback, setActionFeedback] = useState<{
    type: "info" | "success" | "error";
    message: string;
  } | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const handleCopy = (text: string, fieldKey: string) => {
    if (!text || text === "—") return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldKey);
    setTimeout(() => {
      setCopiedField((prev) => (prev === fieldKey ? null : prev));
    }, 2000);
  };

  // Modals state
  const [isSeparationModalOpen, setIsSeparationModalOpen] = useState(false);
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [isDeactivationModalOpen, setIsDeactivationModalOpen] = useState(false);
  const [isDeletionModalOpen, setIsDeletionModalOpen] = useState(false);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isScheduleModalOpen, setIsScheduleModalOpen] = useState(false);
  const [isWorkTermsModalOpen, setIsWorkTermsModalOpen] = useState(false);
  const [isReassignModalOpen, setIsReassignModalOpen] = useState(false);

  // Return query preservation: pass back current context
  const returnHref = useMemo(() => {
    const q = searchParams.toString();
    return q ? `/plantilla?${q}` : "/plantilla";
  }, [searchParams]);

  const queryClient = useQueryClient();

  // Data queries
  const detailQuery = useQuery({
    queryKey: ["plantilla", "detail", plantillaId],
    queryFn: () => getWebPlantillaDetail(plantillaId),
    enabled: Boolean(plantillaId),
    retry: false,
    placeholderData: () => {
      if (!plantillaId) return undefined;
      const cachedLists = queryClient.getQueriesData<{ rows?: Array<Record<string, unknown>> }>({
        queryKey: ["plantilla"],
      });
      for (const [, data] of cachedLists) {
        const match = data?.rows?.find((row) => row.id === plantillaId);
        if (match) {
          return match as unknown as ReturnType<typeof getWebPlantillaDetail> extends Promise<infer T> ? T : never;
        }
      }
      return undefined;
    },
  });

  const compensationQuery = useQuery({
    queryKey: ["plantilla-compensation", plantillaId],
    queryFn: () => fetchPlantillaCompensation(plantillaId),
    enabled: Boolean(plantillaId),
  });

  const syncMutation = useMutation({
    mutationFn: () => syncPlantillaMika(plantillaId),
    onSuccess: () => {
      setActionFeedback({
        type: "success",
        message: "Successfully synced latest employee details from MIKA.",
      });
      detailQuery.refetch();
    },
    onError: (err: unknown) => {
      const msg = err instanceof Error ? err.message : "Failed to sync with MIKA.";
      setActionFeedback({
        type: "error",
        message: msg,
      });
    },
  });

  const data = detailQuery.data;
  const queryError =
    detailQuery.error instanceof PlantillaDataError
      ? detailQuery.error
      : null;

  const isAccessDenied = queryError?.kind === "access_denied";
  const isNotFound =
    !detailQuery.isLoading &&
    !isAccessDenied &&
    detailQuery.isError &&
    !data;
  const isRetryable =
    detailQuery.isError && !isAccessDenied && !isNotFound;

  const deactivation = data
    ? deriveDeactivationOverlay(data.plantillaStatus)
    : null;
  const transferOverlay = data
    ? deriveTransferOverlay(data.activeMovementRequest, data.slaBreached)
    : null;

  const displayName =
    data?.lastName && data?.firstName
      ? `${data.lastName}, ${data.firstName}`
      : (data?.lastName ?? data?.firstName ?? "Employee Profile");

  const initials = getInitials(data?.firstName, data?.lastName, displayName);

  const currentUser = useCurrentUser();
  const isAuthorized = isPlantillaLifecycleRole(currentUser?.roleKey);
  const canManageStatusOrDeletion =
    isOpsTeam(currentUser) || currentUser?.roleKey === "super_admin";

  const status = (data?.plantillaStatus ?? "").trim().toLowerCase();
  const isDeactivated = status === "deactivated" || status.includes("deactivated");
  const isPendingDeactivation =
    status === "pending deactivation" || status === "pending_deactivation";
  const isInactive =
    status === "inactive" ||
    status === "terminated" ||
    status === "resigned" ||
    status === "awol" ||
    isDeactivated;
  const isDeactivationEligible = (isInactive || status === "floating") && !isDeactivated;

  const { getHrcoUsersForRecord } = useInheritedHrcoMap();
  const availableHrcos = useMemo(() => {
    const targetAccountId = data?.accountId || searchParams.get("accountId");
    const targetGroupId = data?.groupId;
    return getHrcoUsersForRecord({ accountId: targetAccountId, groupId: targetGroupId });
  }, [getHrcoUsersForRecord, data?.accountId, data?.groupId, searchParams]);

  const canReassignHrco = availableHrcos.length >= 2;

  const coveredStores = useMemo(() => data?.coveredStores ?? [], [data?.coveredStores]);
  const hasMultiStores = coveredStores.length > 1;
  const isRoving =
    (data?.assignmentType ?? "").toLowerCase() === "roving" ||
    (data?.employmentType ?? "").toLowerCase() === "roving" ||
    hasMultiStores;

  const displayStores = useMemo(() => {
    if (coveredStores.length > 0) return coveredStores;
    return [
      {
        stableKey: `primary-store-${data?.id ?? "default"}`,
        storeId: data?.storeId || "",
        storeName: data?.primaryStoreName || "Assigned Primary Store",
        vcode: data?.vcode || null,
        allocationPercent: 100,
        isPrimary: true,
        scheduleDays: data?.scheduleDays || "MON-SAT",
        scheduleTime: data?.scheduleTime || "08:00 AM - 05:00 PM",
        area: data?.area,
        province: data?.province,
      },
    ];
  }, [
    coveredStores,
    data?.id,
    data?.storeId,
    data?.primaryStoreName,
    data?.vcode,
    data?.scheduleDays,
    data?.scheduleTime,
    data?.area,
    data?.province,
  ]);

  const totalAllocation = useMemo(() => {
    if (!displayStores.length) return "0.00";
    const rawSum = displayStores.reduce((sum, s) => {
      const val =
        s.allocationPercent != null
          ? s.allocationPercent / 100
          : 1 / displayStores.length;
      return sum + val;
    }, 0);
    if (Math.abs(rawSum - 1) <= 0.02) {
      return (1).toFixed(2);
    }
    return rawSum.toFixed(2);
  }, [displayStores]);

  // Check for roving store schedule conflicts (overlapping days across assigned stores)
  const overlappingScheduleDays = useMemo(() => {
    if (displayStores.length <= 1) return [];
    const DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
    const dayCounts: Record<string, number> = {};
    DAYS.forEach((d) => { dayCounts[d] = 0; });

    displayStores.forEach((st) => {
      const raw = (st.scheduleDays || "").toUpperCase().trim();
      if (!raw || raw === "—") return;
      const set = new Set<string>();
      if (raw === "MON-SAT") ["MON", "TUE", "WED", "THU", "FRI", "SAT"].forEach((d) => set.add(d));
      else if (raw === "MON-FRI") ["MON", "TUE", "WED", "THU", "FRI"].forEach((d) => set.add(d));
      else {
        const tokens = raw.split(/[,/&\s]+/).map((t) => t.trim()).filter(Boolean);
        tokens.forEach((t) => {
          DAYS.forEach((d) => { if (t === d) set.add(d); });
        });
      }
      set.forEach((d) => { dayCounts[d] = (dayCounts[d] || 0) + 1; });
    });

    return DAYS.filter((d) => dayCounts[d] > 1);
  }, [displayStores]);

  const isRovingEmployee =
    data?.employmentType === "Roving" || data?.assignmentType === "Roving";
  const resolvedCgCode =
    data?.cgCode || (data?.vcode?.startsWith("CG-") ? data.vcode : null);
  const resolvedPlacementCode = isRovingEmployee
    ? resolvedCgCode || data?.vcode || null
    : data?.vcode || displayStores[0]?.vcode || null;

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-background text-text-primary">
      {/* Top Return Navigation */}
      <div className="px-6 pt-5 pb-0 shrink-0 max-w-7xl w-full mx-auto">
        <Link
          href={returnHref}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-text-secondary hover:text-brand-primary transition px-2.5 py-1.5 rounded-lg hover:bg-surface-muted"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Plantilla</span>
        </Link>
      </div>

      {/* Main Content Area */}
      <div className="flex-1 overflow-y-auto p-6 space-y-6 max-w-7xl w-full mx-auto">
        {/* Loading / Error States */}
        {detailQuery.isLoading && (
          <div className="space-y-6 animate-pulse" aria-label="Loading employee profile">
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="h-14 w-14 rounded-full bg-[var(--surface-hover)]" />
                  <div className="space-y-2">
                    <div className="h-5 w-48 rounded bg-[var(--surface-hover)]" />
                    <div className="h-3.5 w-32 rounded bg-[var(--surface-hover)]" />
                  </div>
                </div>
                <div className="flex gap-2">
                  <div className="h-8 w-24 rounded-lg bg-[var(--surface-hover)]" />
                  <div className="h-8 w-28 rounded-lg bg-[var(--surface-hover)]" />
                </div>
              </div>
            </div>
            <div className="flex gap-2 border-b border-[var(--border)] pb-2">
              <div className="h-8 w-36 rounded-lg bg-[var(--surface-hover)]" />
              <div className="h-8 w-40 rounded-lg bg-[var(--surface-hover)]" />
              <div className="h-8 w-32 rounded-lg bg-[var(--surface-hover)]" />
              <div className="h-8 w-36 rounded-lg bg-[var(--surface-hover)]" />
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="h-56 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
                <div className="h-4 w-36 rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-full rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-5/6 rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-2/3 rounded bg-[var(--surface-hover)]" />
              </div>
              <div className="h-56 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3">
                <div className="h-4 w-40 rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-full rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-4/5 rounded bg-[var(--surface-hover)]" />
                <div className="h-3 w-3/4 rounded bg-[var(--surface-hover)]" />
              </div>
            </div>
          </div>
        )}

        {isAccessDenied && (
          <div className="py-12">
            <DataState
              kind="access_denied"
              title="Access Restricted"
              description="Supabase RLS policies blocked this read. You are not authorized to view this employee's plantilla record."
            />
          </div>
        )}

        {isNotFound && (
          <div className="py-12">
            <DataState
              kind="empty"
              title="Record Not Found"
              description="No plantilla detail record was found for this identifier."
            />
          </div>
        )}

        {isRetryable && (
          <div className="py-12">
            <DataState
              kind="error"
              title="Fetch Failed"
              description={
                queryError?.message ??
                "The employee profile query failed. Please try again."
              }
              onRetry={() => detailQuery.refetch()}
            />
          </div>
        )}

        {data && (
          <>
            {/* Feedback Alert Banner */}
            {actionFeedback && (
              <div
                className={`rounded-xl p-3.5 text-xs flex items-center justify-between border ${
                  actionFeedback.type === "error"
                    ? "bg-danger-bg text-danger-text border-danger-border"
                    : "bg-surface-muted text-text-primary border-border-default"
                }`}
              >
                <span>{actionFeedback.message}</span>
                <button
                  type="button"
                  onClick={() => setActionFeedback(null)}
                  className="ml-3 font-bold cursor-pointer text-text-muted hover:text-text-primary"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Top Summary Header Card & Prominent Actions Bar */}
            <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs">
              <div className="flex flex-col gap-5">
                {/* Row 1: Employee Identity Block (Full Available Width) */}
                <div className="flex items-start sm:items-center gap-4 min-w-0 w-full">
                  <div className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-brand-50 border-2 border-brand-200 text-brand-700 font-extrabold text-xl flex items-center justify-center shrink-0 shadow-xs dark:bg-brand-950/40 dark:border-brand-800 dark:text-brand-300">
                    {initials}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                      <h1 className="text-xl sm:text-2xl font-bold text-text-primary tracking-tight leading-snug break-words line-clamp-2">
                        {displayName}
                      </h1>
                      {status === "active" && (
                        <span
                          className="inline-block w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-emerald-500/20 shrink-0 self-center"
                          title="Active Employee"
                        />
                      )}
                      {status !== "active" && data.plantillaStatus && (
                        <StatusBadge
                          variant={statusVariant(data.plantillaStatus)}
                          text={data.plantillaStatus}
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-secondary mt-1.5 font-medium">
                      <span className="flex items-center gap-1 text-text-primary">
                        <IdCard className="w-3.5 h-3.5 text-brand-primary shrink-0" />
                        ID: {data.employeeNo || "—"}
                      </span>
                      <span className="text-text-muted">•</span>
                      <span className="flex items-center gap-1">
                        <Briefcase className="w-3.5 h-3.5 text-text-muted shrink-0" />
                        {data.positionTitle ? formatPosition(data.positionTitle) : "Position Unassigned"}
                      </span>
                      <span className="text-text-muted">•</span>
                      <span className="flex items-center gap-1">
                        <Calendar className="w-3.5 h-3.5 text-text-muted shrink-0" />
                        Hired: {formatDate(data.dateHired || data.dateDeployed)} ({data.tenureDescription || computeTenure(data.dateDeployed || data.dateHired)})
                      </span>
                    </div>
                  </div>
                </div>

                {/* Row 2: Capability-Aware Personnel Actions Bar (Full-Width Responsive Wrap) */}
                <div className="pt-4 border-t border-border-subtle flex flex-wrap items-center justify-between gap-2.5 w-full">
                  {/* Primary & Secondary Personnel Actions */}
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Primary: Update Employment Status (SA and Ops only) */}
                    {canManageStatusOrDeletion && (
                      <button
                        type="button"
                        onClick={() => setIsStatusModalOpen(true)}
                        disabled={!isAuthorized || isInactive || isDeactivated}
                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-brand-primary hover:bg-brand-secondary text-brand-button-text text-xs font-bold transition shadow-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-text-muted disabled:border disabled:border-border-default"
                        title={
                          isDeactivated
                            ? "Employee is deactivated and offboarded."
                            : isInactive
                            ? "Employee is already inactive."
                            : undefined
                        }
                      >
                        <UserCheck className="w-4 h-4" />
                        <span>Update Employment Status</span>
                      </button>
                    )}

                    {/* Secondary: Transfer / Swap Employee */}
                    <button
                      type="button"
                      onClick={() => setIsTransferModalOpen(true)}
                      disabled={
                        !isAuthorized ||
                        isInactive ||
                        isDeactivated ||
                        (data.employmentType ?? "").toLowerCase() === "roving"
                      }
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-muted hover:bg-surface-base border border-border-default text-text-primary text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:text-text-muted shadow-2xs"
                      title={
                        isDeactivated
                          ? "Cannot transfer a deactivated employee."
                          : isInactive
                          ? "Cannot transfer an inactive employee."
                          : (data.employmentType ?? "").toLowerCase() === "roving"
                          ? "Roving employees cannot be transferred or swapped individually. Use Coverage Group Management."
                          : "Transfer to an open-slot store or swap stores with an active employee"
                      }
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-brand-primary" />
                      <span>Transfer / Swap</span>
                    </button>

                    {/* Secondary: Reassign HRCO (Visible only if 2 or more HRCOs available) */}
                    {canReassignHrco && (
                      <button
                        type="button"
                        onClick={() => setIsReassignModalOpen(true)}
                        disabled={!isAuthorized || isInactive || isDeactivated}
                        className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-muted hover:bg-surface-base border border-border-default text-text-primary text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:text-text-muted shadow-2xs"
                        title={
                          isDeactivated
                            ? "Cannot reassign HRCO for a deactivated employee."
                            : isInactive
                            ? "Cannot reassign HRCO for an inactive employee."
                            : undefined
                        }
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-brand-primary" />
                        <span>Reassign HRCO</span>
                      </button>
                    )}
                  </div>

                  {/* Destructive / Separation Actions (Right-aligned / Last) */}
                  {(() => {
                    const empRecord = data as {
                      isArchived?: boolean;
                      is_archived?: boolean;
                      emplocNo?: string;
                      emploc_no?: string;
                    } | null;
                    const isArchivedOrPlaceholder = Boolean(
                      empRecord?.isArchived ||
                        empRecord?.is_archived ||
                        empRecord?.emplocNo === "(PENDING)" ||
                        empRecord?.emploc_no === "(PENDING)"
                    );
                    return (
                  <div className="flex flex-wrap items-center gap-2">
                    {/* Request Deactivation */}
                    <button
                      type="button"
                      onClick={() => setIsDeactivationModalOpen(true)}
                      disabled={!isAuthorized || isPendingDeactivation || isDeactivated || !isDeactivationEligible || isArchivedOrPlaceholder}
                      className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-muted hover:bg-surface-base border border-border-default text-text-primary text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:text-text-muted shadow-2xs"
                      title={
                        isArchivedOrPlaceholder
                          ? "Archived or vacant placeholder records cannot be deactivated."
                          : isDeactivated
                          ? "Employee is already deactivated."
                          : isPendingDeactivation
                          ? "A deactivation request is already pending review."
                          : !isDeactivationEligible
                          ? "Employee must be set to Floating or Inactive before requesting deactivation."
                          : undefined
                      }
                    >
                      <UserMinus className="w-3.5 h-3.5 text-text-secondary" />
                      <span>
                        {isDeactivated
                          ? "Deactivated"
                          : isPendingDeactivation
                          ? "Deactivation Pending"
                          : "Request Deactivation"}
                      </span>
                    </button>

                    {/* Request Deletion (SA and Ops only) */}
                    {canManageStatusOrDeletion && (
                      <button
                        type="button"
                        onClick={() => setIsDeletionModalOpen(true)}
                        disabled={!isAuthorized || isDeactivated || isArchivedOrPlaceholder}
                        className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-danger-bg/40 hover:bg-danger-bg text-danger-text border border-danger-border text-xs font-semibold transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-text-muted disabled:border-border-default shadow-2xs"
                        title={
                          isArchivedOrPlaceholder
                            ? "Cannot request deletion for an archived or vacant placeholder record."
                            : isDeactivated
                            ? "Cannot request deletion for a deactivated employee."
                            : undefined
                        }
                      >
                        <Trash2 className="w-3.5 h-3.5 text-danger-text" />
                        <span>Request Deletion</span>
                      </button>
                    )}
                  </div>
                    );
                  })()}
                </div>
              </div>

              {/* Status Notice Callout if pending deactivation or deactivated */}
              {isDeactivated ? (
                <div className="mt-4 pt-3 border-t border-border-subtle flex items-center gap-2 text-xs text-text-muted font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0 text-rose-500" />
                  <span>Personnel offboarding finalized. Record is deactivated and read-only.</span>
                </div>
              ) : isPendingDeactivation ? (
                <div className="mt-4 pt-3 border-t border-border-subtle flex items-center gap-2 text-xs text-amber-700 dark:text-amber-400 font-medium">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>Deactivation request submitted and pending operations review.</span>
                </div>
              ) : null}
            </div>

            {/* Category Navigation Tabs */}
            <div className="border-b border-border-default flex items-center gap-2 overflow-x-auto pb-px">
              <button
                type="button"
                onClick={() => setActiveTab("employment")}
                role="tab"
                aria-selected={activeTab === "employment"}
                className={`flex items-center gap-2 px-4 py-3 text-xs font-bold border-b-2 transition whitespace-nowrap cursor-pointer ${
                  activeTab === "employment"
                    ? "border-brand-primary text-brand-primary"
                    : "border-transparent text-text-secondary hover:text-text-primary"
                }`}
              >
                <Briefcase className="w-4 h-4" />
                <span>Employment & Allocation</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("schedule_stores")}
                role="tab"
                aria-selected={activeTab === "schedule_stores"}
                className={`flex items-center gap-2 px-4 py-3 text-xs font-bold border-b-2 transition whitespace-nowrap cursor-pointer ${
                  activeTab === "schedule_stores"
                    ? "border-brand-primary text-brand-primary"
                    : "border-transparent text-text-secondary hover:text-text-primary"
                }`}
              >
                <span>Schedule & Store Coverage</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("benefits")}
                role="tab"
                aria-selected={activeTab === "benefits"}
                className={`flex items-center gap-2 px-4 py-3 text-xs font-bold border-b-2 transition whitespace-nowrap cursor-pointer ${
                  activeTab === "benefits"
                    ? "border-brand-primary text-brand-primary"
                    : "border-transparent text-text-secondary hover:text-text-primary"
                }`}
              >
                <Shield className="w-4 h-4" />
                <span>Benefits & Statutory</span>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("activity")}
                role="tab"
                aria-selected={activeTab === "activity"}
                className={`flex items-center gap-2 px-4 py-3 text-xs font-bold border-b-2 transition whitespace-nowrap cursor-pointer ${
                  activeTab === "activity"
                    ? "border-brand-primary text-brand-primary"
                    : "border-transparent text-text-secondary hover:text-text-primary"
                }`}
              >
                <FileText className="w-4 h-4" />
                <span>Activity & System Info</span>
              </button>
            </div>

            {/* TAB 1: EMPLOYMENT & ALLOCATION */}
            {activeTab === "employment" && (
              <div className="space-y-6">
                {/* Status-specific alert banners */}
                {deactivation?.showSeparationBanner && (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 dark:bg-amber-950/30 dark:border-amber-800 p-4 flex items-start gap-3">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-amber-900 dark:text-amber-200">
                        Active Separation Request Pending Clearance
                      </h4>
                      <p className="text-xs text-amber-800 dark:text-amber-300 mt-0.5 leading-relaxed">
                        This employee has an active separation request currently queued for offboarding clearance and review.
                      </p>
                    </div>
                  </div>
                )}

                {deactivation?.showDeactivatedBanner && (
                  <div className="rounded-xl border border-border-default bg-surface-muted p-4 flex items-start gap-3 text-text-secondary">
                    <AlertTriangle className="h-5 w-5 shrink-0 text-text-muted mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-text-primary">
                        Archived / Inactive Profile
                      </h4>
                      <p className="text-xs text-text-secondary mt-0.5 leading-relaxed">
                        This employee profile is disengaged or separated. The record is permanently preserved for historical compliance and audit reporting.
                      </p>
                    </div>
                  </div>
                )}

                {transferOverlay?.hasActiveTransfer && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50 dark:bg-blue-950/30 dark:border-blue-800 p-4 flex items-start gap-3">
                    <ArrowRightLeft className="h-5 w-5 shrink-0 text-blue-600 dark:text-blue-400 mt-0.5" />
                    <div>
                      <h4 className="text-xs font-bold text-blue-900 dark:text-blue-200">
                        {transferOverlay.transferType ?? "Transfer"} in Progress
                      </h4>
                      <p className="text-xs text-blue-800 dark:text-blue-300 mt-0.5 leading-relaxed">
                        Destination: {transferOverlay.targetStoreName || "Pending Store Assignment"}
                        {transferOverlay.slaBreached && (
                          <span className="ml-2 font-bold text-red-600 dark:text-red-400">[SLA Breached]</span>
                        )}
                      </p>
                    </div>
                  </div>
                )}

                {/* Primary Employment Information Card */}
                <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs">
                  <h3 className="text-sm font-bold text-text-primary mb-4 flex items-center gap-2">
                    <Briefcase className="w-4 h-4 text-brand-primary" />
                    <span>Employment & Placement Specifications</span>
                  </h3>

                  {/* 3-Column Equal-Height Specifications Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 text-xs">
                    {/* Field 1: VCode or CGCode */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        VCode or CGCode
                      </span>
                      <div className="flex items-center justify-between gap-1.5 mt-1">
                        {resolvedPlacementCode ? (
                          <>
                            <span
                              className="font-bold text-text-primary text-sm truncate"
                              title={resolvedPlacementCode}
                            >
                              {resolvedPlacementCode}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(resolvedPlacementCode, "cgCode")}
                              className="p-1 rounded hover:bg-surface text-text-muted hover:text-text-primary transition shrink-0 cursor-pointer"
                              title={isRovingEmployee ? "Copy CGCode" : "Copy VCode"}
                            >
                              {copiedField === "cgCode" ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </>
                        ) : (
                          <span className="text-xs text-text-muted italic font-medium">
                            Not assigned
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Field 2: Stores */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Stores
                      </span>
                      <div className="flex items-center justify-between gap-1.5 mt-1">
                        <span
                          className="font-bold text-text-primary text-sm truncate"
                          title={data.vcode ? `VCODE: ${data.vcode}` : undefined}
                        >
                          {displayStores.length} {displayStores.length === 1 ? "Store" : "Stores"}
                        </span>
                      </div>
                    </div>

                    {/* Field 3: Designated Position */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Designated Position
                      </span>
                      <p
                        className="font-bold text-text-primary text-sm mt-1 truncate"
                        title={data.positionTitle ? formatPosition(data.positionTitle) : "—"}
                      >
                        {data.positionTitle ? formatPosition(data.positionTitle) : "—"}
                      </p>
                    </div>

                    {/* Field 4: Employment / Assignment Type */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Employment / Assignment Type
                      </span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {isRoving
                          ? "Roving"
                          : data.employmentType || data.assignmentType || "Stationary"}
                      </p>
                    </div>

                    {/* Field 5: Account Portfolio */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Account Portfolio
                      </span>
                      <p
                        className="font-bold text-text-primary text-sm mt-1 truncate"
                        title={data.accountName || "—"}
                      >
                        {data.accountName || "—"}
                      </p>
                    </div>

                    {/* Field 6: Area / City / Province */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Area / City / Province
                      </span>
                      <p
                        className="font-bold text-text-primary text-sm mt-1 truncate"
                        title={
                          [data.area, data.province].filter(Boolean).join(" • ") || "—"
                        }
                      >
                        {[data.area, data.province].filter(Boolean).join(" • ") || "—"}
                      </p>
                    </div>

                    {/* Field 7: Date Hired / Deployed */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">
                        Date Hired / Deployed
                      </span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {formatDate(data.dateHired || data.dateDeployed)}
                      </p>
                    </div>

                    {/* Field 8: Tenure */}
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle flex flex-col justify-between min-h-[72px]">
                      <span className="text-text-secondary font-medium">Tenure</span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {data.tenureDescription ||
                          computeTenure(data.dateDeployed || data.dateHired)}
                      </p>
                    </div>
                  </div>
                </div>

                {/* Personal & Demographic Profile Section */}
                <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs">
                  <h3 className="text-sm font-bold text-text-primary mb-4 flex items-center gap-2">
                    <User className="w-4 h-4 text-brand-primary" />
                    <span>Personal & Demographic Information</span>
                  </h3>
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 text-xs">
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle">
                      <span className="text-text-secondary font-medium">Date of Birth</span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {formatBirthDateAndAge(data.birthDate)}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle">
                      <span className="text-text-secondary font-medium">Contact Number</span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {data.contactNumber || data.maskedFields?.contactNumber || "—"}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle">
                      <span className="text-text-secondary font-medium">Civil Status</span>
                      <p className="font-bold text-text-primary text-sm mt-1 uppercase">
                        {data.civilStatus ? data.civilStatus.toUpperCase() : "—"}
                      </p>
                    </div>
                    <div className="p-3.5 rounded-xl bg-surface-muted/50 border border-border-subtle md:col-span-2 lg:col-span-3">
                      <span className="text-text-secondary font-medium">Residential Address</span>
                      <p className="font-bold text-text-primary text-sm mt-1">
                        {data.residentialAddress || data.maskedFields?.residentialAddress || "—"}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 2: SCHEDULE & STORE COVERAGE */}
            {activeTab === "schedule_stores" && (
              <div className="space-y-6">
                {/* Top Summary Bar: Compensation & Coordinator */}
                <div className="bg-surface rounded-2xl border border-border-default p-5 shadow-xs">
                  <div className="mb-4 pb-4 border-b border-border-subtle flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                        <span>Compensation & Coordinator</span>
                      </h3>
                      <p className="text-xs text-text-secondary mt-0.5">
                        Daily base wage, account/store allowance, and assigned coordinator.
                      </p>
                    </div>
                    {isAuthorized && (
                      <button
                        type="button"
                        onClick={() => setIsWorkTermsModalOpen(true)}
                        disabled={isDeactivated || isInactive}
                        className="p-2 rounded-lg bg-brand-primary hover:bg-brand-secondary text-brand-button-text transition shadow-xs cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-text-muted disabled:border disabled:border-border-default"
                        title={
                          isDeactivated
                            ? "Cannot edit work terms for a deactivated employee."
                            : isInactive
                            ? "Cannot edit work terms for an inactive employee."
                            : "Edit Daily Wage, Allowance & Coordinator"
                        }
                        aria-label="Edit Daily Wage, Allowance & Coordinator"
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                    )}
                  </div>

                  {(() => {
                    const liveRate =
                      compensationQuery.data?.daily_rate ??
                      compensationQuery.data?.rate ??
                      null;
                    const liveAllowance = compensationQuery.data?.allowance ?? 0;
                    const formattedRate =
                      liveRate != null && liveRate > 0
                        ? `₱${liveRate.toFixed(2)}`
                        : data.dailyRate || data.maskedFields?.baseRateMasked || "—";
                    const totalDaily =
                      liveRate != null && liveRate > 0 ? liveRate + liveAllowance : null;
                    const liveCoordinator =
                      compensationQuery.data?.coordinator ||
                      data.coordinator ||
                      data.hrcoName ||
                      "Unassigned Coordinator";

                    return (
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                        <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle">
                          <span className="text-text-secondary font-medium">Daily Wage / Base Rate</span>
                          <p className="font-bold text-text-primary text-base mt-1">
                            {formattedRate}
                          </p>
                          <span className="text-[11px] text-text-muted mt-1 block">
                            Standard daily statutory / base rate
                          </span>
                        </div>

                        <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle">
                          <span className="text-text-secondary font-medium">Daily Allowance</span>
                          <p className="font-bold text-text-primary text-base mt-1">
                            ₱{Number(liveAllowance).toFixed(2)}
                          </p>
                          <span className="text-[11px] text-text-muted mt-1 block">
                            {totalDaily != null
                              ? `Total Daily (Base + Allowance): ₱${totalDaily.toFixed(2)}`
                              : "Account / Position / Area allowance"}
                          </span>
                        </div>

                        <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle">
                          <span className="text-text-secondary font-medium">Assigned Coordinator</span>
                          <p className="font-bold text-text-primary text-base mt-1 truncate">
                            {liveCoordinator}
                          </p>
                          <span className="text-[11px] text-text-muted mt-1 block">
                            Coordinator (Plantilla / coordinator_db)
                          </span>
                        </div>
                      </div>
                    );
                  })()}
                </div>

                {/* Store Schedule & Headcount Allocation Matrix */}
                <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                        <Building2 className="w-4 h-4 text-brand-primary" />
                        <span>Store Schedule & Headcount Allocation Matrix</span>
                      </h3>
                      <p className="text-xs text-text-secondary mt-0.5">
                        Breakdown of per-store duty days, shift times, rest days, and headcount (HC) share distribution.
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 self-start sm:self-auto shrink-0">
                      {/* Designated Rest Days (Read-only here; edited via Schedule modal) */}
                      <div className="flex items-center gap-2 bg-surface-muted px-3 py-1.5 rounded-lg border border-border-default shrink-0">
                        <span className="text-xs text-text-secondary font-medium">Rest Day:</span>
                        <span className="font-bold text-xs text-text-primary">
                          {data.dayoff || "Sunday"}
                        </span>
                        <span className="text-[10px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded bg-surface border border-border-default text-text-secondary">
                          {(data.dayoff || "").includes(",")
                            ? `${(data.dayoff || "").split(",").length} / Wk`
                            : "1 / Wk"}
                        </span>
                      </div>

                      {/* Total HC Meter */}
                      <div className="flex items-center gap-2 bg-surface-muted px-3 py-1.5 rounded-lg border border-border-default shrink-0">
                        <span className="text-xs text-text-secondary font-medium">Total Allocation:</span>
                        <span className="font-bold text-xs text-brand-primary">
                          {displayStores.length} {displayStores.length === 1 ? "Store" : "Stores"} / {Math.round(Number(totalAllocation)) || 1} HC
                        </span>
                      </div>

                      {isAuthorized && (
                        <button
                          type="button"
                          onClick={() => setIsScheduleModalOpen(true)}
                          disabled={isDeactivated || isInactive}
                          className="p-2 rounded-lg bg-brand-primary hover:bg-brand-secondary text-brand-button-text transition shadow-xs cursor-pointer shrink-0 disabled:opacity-40 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-text-muted disabled:border disabled:border-border-default"
                          title={
                            isDeactivated
                              ? "Cannot edit schedule for a deactivated employee."
                              : isInactive
                              ? "Cannot edit schedule for an inactive employee."
                              : "Edit Schedule & Allocations"
                          }
                          aria-label="Edit Schedule & Allocations"
                        >
                          <Pencil className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Overlap alert banner */}
                  {overlappingScheduleDays.length > 0 && (
                    <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-in fade-in">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                          <p className="font-bold">
                            Schedule Overlap Detected: {overlappingScheduleDays.join(", ")} {overlappingScheduleDays.length === 1 ? "is" : "are"} assigned to multiple stores.
                          </p>
                          <p className="mt-0.5 text-amber-800/80 dark:text-amber-300/80">
                            This roving employee has conflicting duty days across stores. Duty days should be distributed exclusively so store visits do not clash.
                          </p>
                        </div>
                      </div>
                      {isAuthorized && !isDeactivated && !isInactive && (
                        <button
                          type="button"
                          onClick={() => setIsScheduleModalOpen(true)}
                          className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shrink-0 transition cursor-pointer shadow-xs self-start sm:self-auto"
                        >
                          Resolve in Schedule Editor
                        </button>
                      )}
                    </div>
                  )}

                  {/* Store Allocation Cards / Table */}
                  <div className="divide-y divide-border-subtle border border-border-default rounded-xl overflow-hidden bg-surface">
                    {displayStores.map((store) => {
                      const hcShare =
                        store.allocationPercent != null
                          ? (store.allocationPercent / 100).toFixed(2)
                          : (1 / (displayStores.length || 1)).toFixed(2);
                      const storeDays =
                        store.scheduleDays ||
                        (displayStores.length === 1 ? data.scheduleDays : null) ||
                        "—";
                      const storeTime =
                        store.scheduleTime ||
                        (displayStores.length === 1 ? data.scheduleTime : null) ||
                        "08:00 AM - 05:00 PM";
                      const storeHasOverlap = Boolean(
                        store.scheduleDays &&
                        overlappingScheduleDays.some((d) => {
                          const raw = store.scheduleDays!.toUpperCase();
                          return raw.includes(d) || (raw === "MON-SAT" && d !== "SUN") || (raw === "MON-FRI" && d !== "SAT" && d !== "SUN");
                        })
                      );
                      const locationStr = [
                        store.area || data.area,
                        store.province || data.province,
                      ]
                        .filter(Boolean)
                        .join(" • ");

                      return (
                        <div
                          key={store.stableKey}
                          className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-surface-muted/30 transition"
                        >
                          {/* Store Details */}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2.5">
                              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                              <h4 className="font-bold text-text-primary text-sm truncate">
                                {store.storeName}
                              </h4>
                              {store.vcode && (
                                <span className="text-xs font-bold text-brand-700 dark:text-brand-300 bg-brand-50 dark:bg-brand-950/60 border border-brand-200 dark:border-brand-800 px-2 py-0.5 rounded">
                                  {store.vcode}
                                </span>
                              )}
                              {storeHasOverlap && (
                                <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 shrink-0">
                                  <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                  <span>Overlapping</span>
                                </span>
                              )}
                            </div>
                            {locationStr && (
                              <p className="text-xs text-text-secondary pl-5">
                                {locationStr}
                              </p>
                            )}
                          </div>

                          {/* Schedule & HC Details (Right Side) */}
                          <div className="flex flex-wrap items-center gap-4 sm:gap-6 pt-2 md:pt-0 border-t md:border-t-0 border-border-subtle shrink-0 text-xs">
                            <div className="space-y-0.5">
                              <span className="text-[11px] font-medium text-text-muted block">
                                Duty Days
                              </span>
                              <span className="font-semibold text-text-primary inline-flex items-center gap-1.5 flex-wrap">
                                <span>{storeDays}</span>
                                {storeHasOverlap && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700">
                                    <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                                    <span>Overlap</span>
                                  </span>
                                )}
                              </span>
                            </div>
                            <div className="space-y-0.5">
                              <span className="text-[11px] font-medium text-text-muted block">
                                Shift Window
                              </span>
                              <span className="font-semibold text-text-primary">
                                {storeTime}
                              </span>
                            </div>
                            <div className="text-right pl-3 border-l border-border-subtle">
                              <span className="text-[11px] font-semibold text-text-muted block">
                                HC Share
                              </span>
                              <p className="font-extrabold text-brand-primary text-base leading-none mt-0.5">
                                {hcShare}
                              </p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* TAB 3: BENEFITS & STATUTORY */}
            {activeTab === "benefits" && (
              <div className="space-y-6">
                <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs space-y-5">
                  <div className="flex justify-between items-center border-b border-border-subtle pb-4">
                    <div>
                      <h3 className="text-sm font-bold text-text-primary">
                        Government Statutory & Benefit Enrollments
                      </h3>
                      <p className="text-xs text-text-secondary mt-0.5">
                        Statutory contribution accounts and disbursement metadata.
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => syncMutation.mutate()}
                        disabled={syncMutation.isPending || isDeactivated}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-default bg-surface-muted hover:bg-surface-base text-brand-primary transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:text-text-muted"
                        title={
                          isDeactivated
                            ? "Cannot sync a deactivated employee from external HRIS."
                            : undefined
                        }
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${syncMutation.isPending ? "animate-spin" : ""}`} />
                        <span>{syncMutation.isPending ? "Syncing with MIKA…" : "Sync from MIKA"}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (isMasked) {
                            setRevealSecondsLeft(60);
                            setIsMasked(false);
                          } else {
                            setIsMasked(true);
                            setRevealSecondsLeft(0);
                          }
                        }}
                        disabled={!data.lastMikaSyncedAt}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-default bg-surface-muted hover:bg-surface-base text-text-secondary hover:text-text-primary transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        title={
                          !data.lastMikaSyncedAt
                            ? "Sync from MIKA first to view benefit numbers"
                            : isMasked
                              ? "Reveal benefit numbers (auto-masks after 60s)"
                              : "Mask benefit numbers"
                        }
                      >
                        {isMasked ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        <span>
                          {isMasked
                            ? "Reveal Numbers"
                            : `Mask Numbers (${revealSecondsLeft}s)`}
                        </span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {/* SSS */}
                    <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-blue-50 border border-blue-200 text-blue-700 flex items-center justify-center shrink-0 dark:bg-blue-950/40 dark:border-blue-800 dark:text-blue-300">
                          <Shield className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-text-secondary">Social Security System (SSS)</p>
                          <p className="text-sm font-bold text-text-primary mt-0.5">
                            {data.lastMikaSyncedAt
                              ? formatBenefitValue(data.maskedFields?.governmentIds?.sss, isMasked)
                              : "Not synced with MIKA"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* PhilHealth */}
                    <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-700 flex items-center justify-center shrink-0 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300">
                          <HeartPulse className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-text-secondary">PhilHealth Number</p>
                          <p className="text-sm font-bold text-text-primary mt-0.5">
                            {data.lastMikaSyncedAt
                              ? formatBenefitValue(data.maskedFields?.governmentIds?.philhealth, isMasked)
                              : "Not synced with MIKA"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* Pag-IBIG */}
                    <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center shrink-0 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300">
                          <Home className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-text-secondary">Pag-IBIG (HDMF) Number</p>
                          <p className="text-sm font-bold text-text-primary mt-0.5">
                            {data.lastMikaSyncedAt
                              ? formatBenefitValue(data.maskedFields?.governmentIds?.pagibig, isMasked)
                              : "Not synced with MIKA"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* TIN */}
                    <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle flex items-center justify-between">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-purple-50 border border-purple-200 text-purple-700 flex items-center justify-center shrink-0 dark:bg-purple-950/40 dark:border-purple-800 dark:text-purple-300">
                          <IdCard className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-text-secondary">Tax Identification No. (TIN)</p>
                          <p className="text-sm font-bold text-text-primary mt-0.5">
                            {data.lastMikaSyncedAt
                              ? formatBenefitValue(data.maskedFields?.governmentIds?.tin, isMasked)
                              : "Not synced with MIKA"}
                          </p>
                        </div>
                      </div>
                    </div>

                    {/* ATM Card / Disbursement */}
                    <div className="p-4 rounded-xl bg-surface-muted/50 border border-border-subtle flex items-center justify-between col-span-1 md:col-span-2">
                      <div className="flex items-center gap-3">
                        <div className="w-9 h-9 rounded-lg bg-cyan-50 border border-cyan-200 text-cyan-700 flex items-center justify-center shrink-0 dark:bg-cyan-950/40 dark:border-cyan-800 dark:text-cyan-300">
                          <CreditCard className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-text-secondary">Payroll ATM Account</p>
                          <p className="text-sm font-bold text-text-primary mt-0.5">
                            {data.lastMikaSyncedAt
                              ? formatBenefitValue(
                                  data.maskedFields?.governmentIds?.atmNumber ||
                                    data.maskedFields?.governmentIds?.atmNumberMasked,
                                  isMasked,
                                  data.maskedFields?.governmentIds?.atmNumberMasked
                                )
                              : "Not synced with MIKA"}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* TAB 4: ACTIVITY & SYSTEM INFO */}
            {activeTab === "activity" && (
              <div className="space-y-6">
                {/* Audit Timeline */}
                <div className="bg-surface rounded-2xl border border-border-default p-6 shadow-xs">
                  <div className="flex items-center justify-between mb-4">
                    <h3 className="text-sm font-bold text-text-primary flex items-center gap-2">
                      <FileText className="w-4 h-4 text-brand-primary" />
                      <span>Lifecycle Event Log & Audit Timeline</span>
                    </h3>
                    {data.auditTimeline && data.auditTimeline.length > 10 && (
                      <span className="text-xs text-text-muted">
                        Showing {showAllActivity ? data.auditTimeline.length : 10} of{" "}
                        {data.auditTimeline.length}
                      </span>
                    )}
                  </div>

                  <div className="space-y-3">
                    {data.auditTimeline && data.auditTimeline.length > 0 ? (
                      <>
                        {(showAllActivity
                          ? data.auditTimeline
                          : data.auditTimeline.slice(0, 10)
                        ).map((item) => {
                          const l = item.eventLabel.toLowerCase();
                        let iconBadgeClass = "bg-brand-50 border-brand-200 text-brand-700 dark:bg-brand-950/40 dark:border-brand-800 dark:text-brand-300";
                        let IconComponent = Store;

                        if (l.includes("deactivated")) {
                          iconBadgeClass = "bg-rose-50 border-rose-200 text-rose-700 dark:bg-rose-950/40 dark:border-rose-800 dark:text-rose-300";
                          IconComponent = UserMinus;
                        } else if (l.includes("deactivation") || l.includes("pending")) {
                          iconBadgeClass = "bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300";
                          IconComponent = AlertTriangle;
                        } else if (l.includes("on leave") || l.includes("leave")) {
                          iconBadgeClass = "bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-950/40 dark:border-amber-800 dark:text-amber-300";
                          IconComponent = CalendarClock;
                        } else if (l.includes("active") && !l.includes("deactive")) {
                          iconBadgeClass = "bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300";
                          IconComponent = UserCheck;
                        } else if (l.includes("floating")) {
                          iconBadgeClass = "bg-purple-50 border-purple-200 text-purple-700 dark:bg-purple-950/40 dark:border-purple-800 dark:text-purple-300";
                          IconComponent = Share2;
                        } else if (l.includes("separated") || l.includes("resigned") || l.includes("awol") || l.includes("terminated")) {
                          iconBadgeClass = "bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-950/40 dark:border-orange-800 dark:text-orange-300";
                          IconComponent = UserX;
                        } else if (l.includes("schedule") || l.includes("allocation")) {
                          iconBadgeClass = "bg-blue-50 border-blue-200 text-blue-700 dark:bg-blue-950/40 dark:border-blue-800 dark:text-blue-300";
                          IconComponent = Calendar;
                        } else if (l.includes("transfer")) {
                          iconBadgeClass = "bg-indigo-50 border-indigo-200 text-indigo-700 dark:bg-indigo-950/40 dark:border-indigo-800 dark:text-indigo-300";
                          IconComponent = ArrowRightLeft;
                        } else if (l.includes("hr coordinator") || l.includes("hrco")) {
                          iconBadgeClass = "bg-teal-50 border-teal-200 text-teal-700 dark:bg-teal-950/40 dark:border-teal-800 dark:text-teal-300";
                          IconComponent = ShieldCheck;
                        } else if (l.includes("mika")) {
                          iconBadgeClass = "bg-cyan-50 border-cyan-200 text-cyan-700 dark:bg-cyan-950/40 dark:border-cyan-800 dark:text-cyan-300";
                          IconComponent = RefreshCw;
                        } else if (l.includes("deletion")) {
                          iconBadgeClass = "bg-red-50 border-red-200 text-red-700 dark:bg-red-950/40 dark:border-red-800 dark:text-red-300";
                          IconComponent = Trash2;
                        }

                        const { actor, action, note } = getActivitySentence(item, data.primaryStoreName);

                        return (
                          <div
                            key={item.stableKey}
                            className="py-3 px-4 rounded-xl bg-surface-muted/40 border border-border-default flex items-center gap-3.5 hover:bg-surface-muted/70 transition-colors"
                          >
                            <div className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${iconBadgeClass}`}>
                              <IconComponent className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0 flex-1 flex flex-col justify-center">
                              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                                <p className="text-xs text-text-primary">
                                  <span className="font-semibold text-text-primary">{actor}</span>{" "}
                                  <span className="text-text-secondary">{action}</span>
                                </p>
                                <span className="text-[11px] text-text-muted whitespace-nowrap ml-auto">
                                  {formatEventDate(item.createdAt)}
                                </span>
                              </div>
                              {note && (
                                <p className="text-[11px] text-text-muted mt-0.5 truncate">
                                  {note}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {data.auditTimeline.length > 10 && (
                        <div className="pt-2 flex justify-center">
                          <button
                            type="button"
                            onClick={() => setShowAllActivity((prev) => !prev)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/60 px-3.5 py-1.5 text-xs font-semibold text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
                          >
                            {showAllActivity
                              ? "Show Latest 10 Only"
                              : `See All Activity History (${data.auditTimeline.length})`}
                          </button>
                        </div>
                      )}
                      </>
                    ) : (
                      <div className="py-3 px-4 rounded-xl bg-surface-muted/40 border border-border-default flex items-center gap-3.5">
                        <div className="w-7 h-7 rounded-lg bg-brand-50 border border-brand-200 text-brand-700 flex items-center justify-center shrink-0 dark:bg-brand-950/40 dark:border-brand-800 dark:text-brand-300">
                          <Store className="w-3.5 h-3.5" />
                        </div>
                        <div className="min-w-0 flex-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
                          <p className="text-xs text-text-primary">
                            <span className="font-semibold text-text-primary">{data.coordinator || data.hrcoName || "Operations"}</span>{" "}
                            <span className="text-text-secondary">deploy employee to {data.primaryStoreName || "Store"}</span>
                          </p>
                          <span className="text-[11px] text-text-muted whitespace-nowrap ml-auto">
                            {formatEventDate(data.dateDeployed || data.dateHired)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Lifecycle Action Modals */}
      {data && isSeparationModalOpen && (
        <InitiateSeparationModal
          isOpen={isSeparationModalOpen}
          onClose={() => setIsSeparationModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          employeeNo={data.employeeNo}
          positionTitle={data.positionTitle}
          storeName={data.primaryStoreName}
          onSuccess={() => {
            detailQuery.refetch();
          }}
        />
      )}

      {data && isStatusModalOpen && (
        <UpdateEmploymentStatusModal
          isOpen={isStatusModalOpen}
          onClose={() => setIsStatusModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          employeeNo={data.employeeNo}
          currentStatus={data.plantillaStatus}
          onSuccess={() => {
            detailQuery.refetch();
          }}
        />
      )}

      {data && isDeactivationModalOpen && (
        <RequestDeactivationModal
          isOpen={isDeactivationModalOpen}
          onClose={() => setIsDeactivationModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          employeeNo={data.employeeNo}
          currentStatus={data.plantillaStatus}
          onSuccess={() => {
            detailQuery.refetch();
          }}
        />
      )}

      {data && isTransferModalOpen && (
        <TransferPersonnelModal
          isOpen={isTransferModalOpen}
          onClose={() => setIsTransferModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          employeeNo={data.employeeNo}
          positionTitle={data.positionTitle}
          accountId={data.accountId}
          accountName={data.accountName}
          currentStoreId={data.storeId}
          currentStoreName={data.primaryStoreName}
          currentVcode={data.vcode}
          currentProvince={data.province}
          currentIslandGroup={data.islandGroup}
          deploymentType={data.employmentType}
          currentScheduleDays={data.scheduleDays}
          currentScheduleTime={data.scheduleTime}
          currentDayoff={data.dayoff}
          onSuccess={() => {
            detailQuery.refetch();
          }}
        />
      )}

      {data && isScheduleModalOpen && (
        <UpdateScheduleModal
          isOpen={isScheduleModalOpen}
          onClose={() => setIsScheduleModalOpen(false)}
          plantillaId={data.id}
          employeeNo={data.employeeNo}
          employeeName={displayName}
          initialScheduleDays={data.scheduleDays}
          initialScheduleTime={data.scheduleTime}
          initialDayoff={data.dayoff}
          initialStoreAllocations={
            data.coveredStores && data.coveredStores.length > 0
              ? data.coveredStores.map((st) => ({
                  storeId: st.storeId,
                  storeName: st.storeName,
                  vcode: st.vcode || data.vcode || "",
                  scheduleDays:
                    st.scheduleDays ||
                    (data.coveredStores.length === 1 ? data.scheduleDays : "") ||
                    "",
                  scheduleTime:
                    st.scheduleTime ||
                    (data.coveredStores.length === 1 ? data.scheduleTime : "") ||
                    "08:00 AM - 05:00 PM",
                  allocationPercent:
                    st.allocationPercent ??
                    (data.coveredStores.length > 1
                      ? Math.round(100 / data.coveredStores.length)
                      : 100),
                }))
              : [
                  {
                    storeId: data.storeId || "primary",
                    storeName: data.primaryStoreName || "Primary Store Assignment",
                    vcode: data.vcode || "",
                    scheduleDays: data.scheduleDays || "MON-SAT",
                    scheduleTime: data.scheduleTime || "08:00 AM - 05:00 PM",
                    allocationPercent: 100,
                  },
                ]
          }
          onSuccess={() => {
            detailQuery.refetch();
          }}
        />
      )}

      {data && isReassignModalOpen && (
        <ReassignHrcoModal
          isOpen={isReassignModalOpen}
          onClose={() => setIsReassignModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          employeeNo={data.employeeNo}
          currentHrcoName={data.coordinator || data.hrcoName}
          availableHrcos={availableHrcos}
          onSuccess={(newHrcoName) => {
            setActionFeedback({
              type: "success",
              message: `Successfully reassigned HR Coordinator to ${newHrcoName}.`,
            });
            detailQuery.refetch();
          }}
        />
      )}

      {data && isDeletionModalOpen && (
        <RequestPlantillaDeletionModal
          isOpen={isDeletionModalOpen}
          onClose={() => setIsDeletionModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          vcode={data.vcode ?? ""}
          onSuccess={() => {
            setActionFeedback({
              type: "success",
              message: "Deletion request submitted and routed for approval.",
            });
            detailQuery.refetch();
          }}
        />
      )}

      {data && isWorkTermsModalOpen && (
        <EditWorkTermsModal
          isOpen={isWorkTermsModalOpen}
          onClose={() => setIsWorkTermsModalOpen(false)}
          plantillaId={data.id}
          employeeName={displayName}
          initialDailyRate={
            compensationQuery.data?.daily_rate ??
            compensationQuery.data?.rate ??
            null
          }
          initialAllowance={compensationQuery.data?.allowance ?? 0}
          initialCoordinator={
            compensationQuery.data?.coordinator ?? data.coordinator ?? ""
          }
          onSaved={() => {
            setActionFeedback({
              type: "success",
              message: "Successfully updated daily wage, allowance, and coordinator.",
            });
            compensationQuery.refetch();
            detailQuery.refetch();
          }}
        />
      )}
    </div>
  );
}

export default function PlantillaEmployeeDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="flex-1 p-8">
          <DataState
            kind="loading"
            title="Loading employee profile"
            description="Preparing page and parameters..."
          />
        </div>
      }
    >
      <PlantillaEmployeeDetailContent />
    </Suspense>
  );
}
