// components/vacancy/VacancyDetailDrawer.tsx
"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchTeamDirectory } from "@/lib/queries/team_directory";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRightCircle,
  Building2,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Edit3,
  FileText,
  MapPin,
  Phone,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  User,
  UserCheck,
  UserPlus,
  Users,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  formatGroupName,
  getVacancyDetail,
  useUpdateEffectiveVacancyDate,
  useWithdrawVacancyClosureRequest,
  VacancyDataError,
} from "@/lib/queries/vacancy";
import { Modal } from "@/components/shared/Modal";
import { SegmentedTabs, type TabItem } from "@/components/shared/SegmentedTabs";
import { CapabilityActionBar } from "@/components/shared/CapabilityActionBar";
import { StatusBadge } from "@/components/ui/StatusBadge";
import {
  formatPersonName,
  formatPosition,
  formatAccountName,
  formatStoreName,
  formatAgingBucket,
  formatVacancySource,
} from "@/lib/utils/displayText";
import { useCurrentUser } from "@/lib/auth";
import {
  canAddApplicant,
  canEditApplicantProfile,
  canEditHiredDate,
  canManageApplicantPipeline,
  canRequestVacancyClosure,
  canRequestHeadcountAdjustment,
  canReviseHeadcountQuota,
  hasFullAccess,
  isOpsTeam,
} from "@/lib/rbac";
import { ReviseHeadcountQuotaModal } from "@/components/modals/ReviseHeadcountQuotaModal";
import { AssignRelieverModal } from "@/components/plantilla/AssignRelieverModal";
import { RequestHeadcountAdjustmentModal } from "@/components/modals/RequestHeadcountAdjustmentModal";
import { AddApplicantModal } from "@/components/vacancy/AddApplicantModal";
import { AdvancePipelineModal } from "@/components/vacancy/AdvancePipelineModal";
import { MarkHiredModal } from "@/components/vacancy/MarkHiredModal";
import { FailBackoutModal } from "@/components/vacancy/FailBackoutModal";
import { ReopenVacancyModal } from "@/components/vacancy/ReopenVacancyModal";
import { RequestVacancyClosureModal } from "@/components/vacancy/RequestVacancyClosureModal";
import { EditHiredDateModal } from "@/components/vacancy/EditHiredDateModal";
import {
  EditApplicantModal,
  type EditApplicantTarget,
} from "@/components/vacancy/EditApplicantModal";

type VacancyDetailDrawerProps = {
  vacancyId: string | null;
  onClose: () => void;
  isFreezeModeActive?: boolean;
  status?: string;
};

type VacancyModalTab = "pipeline" | "details" | "ownership" | "history";

/**
 * Formats numbers so that whole numbers have no decimals (e.g. 2.0000 -> "2")
 * and fractional numbers use at most 1 to 2 decimals (e.g. 0.5 -> "0.5", 0.3333 -> "0.33").
 */
function formatHcNumber(val: number | string | null | undefined): string {
  if (val === null || val === undefined || val === "") return "0";
  const num = typeof val === "number" ? val : parseFloat(String(val));
  if (Number.isNaN(num)) return String(val);
  if (Number.isInteger(num) || Math.abs(num - Math.round(num)) < 0.001) {
    return String(Math.round(num));
  }
  return Number(num.toFixed(2)).toString();
}

/**
 * Normalizes any raw decimal numbers embedded inside activity history strings
 * (e.g. "from 2.0000 HC to 3.0000 HC" -> "from 2 HC to 3 HC", "0.5000 HC" -> "0.5 HC").
 */
function cleanNumbersInText(text: string): string {
  return text.replace(/\b(\d+\.\d+)\b/g, (match) => {
    const num = parseFloat(match);
    if (Number.isNaN(num)) return match;
    return formatHcNumber(num);
  });
}

/**
 * Returns color-coded classes for Aging based on thresholds:
 * - Green: <= 7 days
 * - Yellow: 8 - 15 days
 * - Red: > 15 days
 */
export function getAgingColorClasses(days: number | null | undefined): {
  text: string;
  badge: string;
} {
  if (days === null || days === undefined) {
    return {
      text: "text-text-primary",
      badge: "border-border-default bg-surface-muted text-text-secondary",
    };
  }
  if (days <= 7) {
    return {
      text: "text-emerald-600 dark:text-emerald-400",
      badge:
        "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
    };
  }
  if (days <= 15) {
    return {
      text: "text-amber-600 dark:text-amber-400",
      badge:
        "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
    };
  }
  return {
    text: "text-rose-600 dark:text-rose-400",
    badge:
      "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300",
  };
}

function formatDate(value: string | null) {
  if (!value) return "--";
  const parts = value.split("-");
  if (parts.length === 3 && parts[0].length === 4 && !value.includes("T")) {
    const year = parseInt(parts[0], 10);
    const monthIndex = parseInt(parts[1], 10) - 1;
    const day = parseInt(parts[2], 10);
    const months = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    if (monthIndex >= 0 && monthIndex < 12 && !Number.isNaN(day) && !Number.isNaN(year)) {
      return `${months[monthIndex]} ${day}, ${year}`;
    }
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function formatDateTime(value: string | null) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatDate(value);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function getErrorKind(error: unknown) {
  return error instanceof VacancyDataError ? error.kind : "retryable";
}

function formatActivityHistoryItem(item: {
  eventLabel?: string | null;
  eventDescription?: string | null;
  profileName?: string | null;
}): { title: string; description: string; actor: string } {
  const rawLabel = (item.eventLabel || "").trim();
  const rawDesc = (item.eventDescription || "").trim();
  const actor = (item.profileName || "").trim() || "System";

  const upper = rawLabel.toUpperCase();
  const isRawDmlAction =
    upper === "INSERT" ||
    upper === "UPDATE" ||
    upper === "DELETE" ||
    upper === "SOFT_DELETE" ||
    upper === "APPROVAL" ||
    upper === "APPROVE" ||
    upper === "REJECT" ||
    upper === "REJECTION";

  let title = rawLabel || "Activity Logged";
  if (isRawDmlAction) {
    const lowerMod = rawDesc.toLowerCase();
    if (lowerMod.includes("applicant") || lowerMod.includes("pipeline")) {
      if (upper === "INSERT") title = "Applicant Endorsed to Pipeline";
      else if (upper === "UPDATE") title = "Applicant Pipeline Stage Updated";
      else if (upper === "DELETE") title = "Applicant Removed from Pipeline";
    } else {
      if (upper === "INSERT") title = "Vacancy Requisition Created";
      else if (upper === "UPDATE") title = "Vacancy Requisition Updated";
      else if (upper === "DELETE" || upper === "SOFT_DELETE") title = "Vacancy Requisition Archived";
      else if (upper === "APPROVAL" || upper === "APPROVE") title = "Vacancy Requisition Approved";
      else if (upper === "REJECT" || upper === "REJECTION") title = "Vacancy Requisition Rejected";
    }
  } else if (upper === "VACANCY CREATED") {
    title = "Vacancy Requisition Created";
  } else if (upper === "VACANCY UPDATED") {
    title = "Vacancy Details Updated";
  } else if (upper === "VACANCY ARCHIVED") {
    title = "Vacancy Archived";
  }

  let description = rawDesc;
  if (!description || description.toLowerCase() === "attributes synchronized") {
    if (title.toLowerCase().includes("created")) {
      description = "Vacancy requisition initialized and opened for candidate sourcing.";
    } else if (title.toLowerCase().includes("archived")) {
      description = "Vacancy requisition was archived.";
    } else if (title.toLowerCase().includes("status changed to")) {
      description = `${title}.`;
    } else {
      description = "Synchronized vacancy requisition attributes.";
    }
  }

  return {
    title: cleanNumbersInText(title),
    description: cleanNumbersInText(description),
    actor,
  };
}

export function VacancyDetailDrawer({
  vacancyId,
  onClose,
  isFreezeModeActive = false,
  status,
}: VacancyDetailDrawerProps) {
  // Active tab state inside the modal
  const [activeTab, setActiveTab] = useState<VacancyModalTab>("pipeline");
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [prevVacancyId, setPrevVacancyId] = useState<string | null>(null);

  if (vacancyId !== prevVacancyId) {
    setPrevVacancyId(vacancyId);
    setShowAllHistory(false);
  }

  // Sub-modal states
  const [isReviseQuotaModalOpen, setIsReviseQuotaModalOpen] = useState(false);
  const [isAssignRelieverModalOpen, setIsAssignRelieverModalOpen] = useState(false);
  const [isRequestAdjustmentModalOpen, setIsRequestAdjustmentModalOpen] = useState(false);
  const [isAddApplicantModalOpen, setIsAddApplicantModalOpen] = useState(false);
  const [isAdvancePipelineModalOpen, setIsAdvancePipelineModalOpen] = useState(false);
  const [isMarkHiredModalOpen, setIsMarkHiredModalOpen] = useState(false);
  const [isFailBackoutModalOpen, setIsFailBackoutModalOpen] = useState(false);
  const [isReopenVacancyModalOpen, setIsReopenVacancyModalOpen] = useState(false);
  const [isRequestClosureModalOpen, setIsRequestClosureModalOpen] = useState(false);
  const [isEditHiredDateModalOpen, setIsEditHiredDateModalOpen] = useState(false);
  const [isEditApplicantModalOpen, setIsEditApplicantModalOpen] = useState(false);

  // Selected candidate state
  const [selectedCandidateForEdit, setSelectedCandidateForEdit] = useState<EditApplicantTarget | null>(null);
  const [selectedCandidate, setSelectedCandidate] = useState<{
    id: string;
    fullName: string;
    lastName?: string | null;
    firstName?: string | null;
    middleName?: string | null;
    contactNumber?: string | null;
    status: string;
    vcode: string;
    positionTitle?: string | null;
    hiredDate?: string | null;
    groupId?: string | null;
    accountId?: string | null;
    endorsedByName?: string | null;
    vacancyRequirementId?: string | null;
  } | null>(null);

  // RBAC checks
  const currentUser = useCurrentUser();
  const canReviseQuota = canReviseHeadcountQuota(currentUser);
  const canRequestAdjustment = canRequestHeadcountAdjustment(currentUser);
  const isUserFullAccess = hasFullAccess(currentUser);
  const userCanEditApplicant = canEditApplicantProfile(currentUser);
  const userIsOps = isOpsTeam(currentUser);
  const userCanAddApplicant = canAddApplicant(currentUser);
  const userCanManagePipeline = canManageApplicantPipeline(currentUser);
  const userCanReopenSlot = canManageApplicantPipeline(currentUser);
  const userCanEditHiredDate = canEditHiredDate(currentUser);
  const userCanRequestClosure = canRequestVacancyClosure(currentUser);

  // Mutations
  const withdrawClosureMutation = useWithdrawVacancyClosureRequest();
  const updateEffectiveVacancyDateMutation = useUpdateEffectiveVacancyDate();
  const [isEditingVacantDate, setIsEditingVacantDate] = useState(false);
  const [editedVacantDate, setEditedVacantDate] = useState("");
  const [editDateError, setEditDateError] = useState<string | null>(null);
  const canEditEffectiveVacancyDate = Boolean(
    isUserFullAccess || userIsOps || canReviseQuota || userCanManagePipeline
  );

  // Queries
  const {
    data: detail,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ["vacancy-detail", vacancyId],
    queryFn: () => getVacancyDetail(vacancyId!),
    enabled: !!vacancyId,
    retry: false,
  });

  const { data: teamUsers } = useQuery({
    queryKey: ["vacancy-team-directory", detail?.accountId],
    queryFn: () => fetchTeamDirectory({ accountId: detail!.accountId! }),
    enabled: Boolean(detail?.accountId),
    staleTime: 60_000,
  });

  const leadership = useMemo(() => {
    const users = teamUsers ?? [];
    const om: string[] = [];
    const tl: string[] = [];
    const atl: string[] = [];

    for (const u of users) {
      const role = (u.roleName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const name = u.displayName || (u.firstName && u.lastName ? `${u.firstName} ${u.lastName}` : null);
      if (!name) continue;

      if (role === "om" || role === "operationsmanager") {
        om.push(name);
      } else if (role === "tl" || role === "teamleader") {
        tl.push(name);
      } else if (role === "atl" || role === "assistantteamleader") {
        atl.push(name);
      }
    }

    const formatRoleNames = (list: string[], fallback?: string | null) => {
      const unique = Array.from(new Set(list));
      if (unique.length > 0) return unique.join(", ");
      return fallback || "Unassigned";
    };

    return {
      om: formatRoleNames(om, detail?.omName),
      tl: formatRoleNames(tl, detail?.tlName),
      atl: formatRoleNames(atl, detail?.atlName),
    };
  }, [teamUsers, detail?.omName, detail?.tlName, detail?.atlName]);

  if (!vacancyId) return null;

  const errorKind = isError ? getErrorKind(error) : null;

  const isPendingClosure = Boolean(
    detail?.hasPendingClosure ||
    detail?.closureRequestStatus?.toLowerCase() === "pending" ||
    detail?.derivedStatus === "For Closure"
  );

  const isHiredTab = Boolean(
    status === "hired" ||
    detail?.derivedStatus?.toLowerCase() === "hired" ||
    detail?.pipelineStatus?.toLowerCase() === "hired" ||
    detail?.vacancyStatus?.toLowerCase() === "filled"
  );

  const isHired = Boolean(
    isHiredTab ||
    (detail?.confirmedOnboardCount ?? 0) > 0
  );

  const hasActiveApplicants = Boolean(
    detail &&
    ((detail.activeApplicantCount ?? 0) > 0 ||
      (detail.activeApplicantsList && detail.activeApplicantsList.length > 0))
  );

  const isClosureBlockedByApplicants = hasActiveApplicants;

  const urgencyVariant =
    detail?.urgencyLevel === "High"
      ? "danger"
      : detail?.urgencyLevel === "Medium"
      ? "warning"
      : "neutral";

  const hasPenalty = Boolean(
    detail &&
    (detail.hasPenalty ||
      (detail.penaltyAmount !== null && detail.penaltyAmount > 0) ||
      detail.penaltyExposure > 0)
  );

  const penaltyFormatted =
    detail && detail.penaltyAmount !== null && detail.penaltyAmount > 0
      ? `₱${detail.penaltyAmount.toLocaleString()}`
      : detail && detail.penaltyExposure > 0
      ? `₱${detail.penaltyExposure.toLocaleString()}`
      : null;

  const hasHeadcountContext = Boolean(
    detail &&
    (detail.headcountRequestId ||
      detail.vacancyReason ||
      detail.approvedByName ||
      detail.approvedAt ||
      detail.jobDescription)
  );

  const activityCount = detail?.activityHistory?.length ?? 0;
  const candidateCount =
    detail?.activeApplicantsList && detail.activeApplicantsList.length > 0
      ? detail.activeApplicantsList.length
      : detail?.applicantName
      ? 1
      : 0;

  const modalTabs: TabItem<VacancyModalTab>[] = [
    {
      key: "pipeline",
      label: "Pipeline & Applicants",
      count: candidateCount,
    },
    {
      key: "details",
      label: "Vacancy Details",
    },
    {
      key: "ownership",
      label: "Ownership & Team",
    },
    {
      key: "history",
      label: "Activity History",
      count: activityCount,
    },
  ];

  const isAnySubModalOpen = Boolean(
    isReviseQuotaModalOpen ||
    isAssignRelieverModalOpen ||
    isRequestAdjustmentModalOpen ||
    isAddApplicantModalOpen ||
    isAdvancePipelineModalOpen ||
    isMarkHiredModalOpen ||
    isFailBackoutModalOpen ||
    isReopenVacancyModalOpen ||
    isRequestClosureModalOpen ||
    isEditHiredDateModalOpen ||
    isEditApplicantModalOpen
  );

  return (
    <Modal
      isOpen={!!vacancyId}
      onClose={onClose}
      maxWidthClass="max-w-3xl"
      disableBackdropClick={isAnySubModalOpen}
      isDirty={isAnySubModalOpen || isEditingVacantDate}
      title={
        isLoading ? (
          <div className="h-6 w-56 animate-pulse rounded bg-surface-muted" />
        ) : detail ? (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-base font-bold text-text-primary truncate">
              {detail.storeName ? formatStoreName(detail.storeName) : "Vacancy Detail"}
            </span>
            <Badge className="text-xs font-semibold bg-surface-muted text-text-primary border border-border-default py-0.5 px-2">
              {detail.vcode}
            </Badge>
          </div>
        ) : (
          "Vacancy Detail"
        )
      }
      subtitle={
        !isLoading && detail ? (
          <div className="flex items-center gap-1.5 text-xs text-text-secondary mt-0.5">
            <MapPin className="h-3.5 w-3.5 shrink-0 text-text-muted" />
            <span className="truncate">
              {[
                detail.accountName && detail.accountName !== "Unknown Account"
                  ? formatAccountName(detail.accountName)
                  : null,
                formatGroupName(detail.groupName, detail.accountName),
                detail.position_title ? formatPosition(detail.position_title) : null,
              ]
                .filter(Boolean)
                .join(" / ") || "Global Account"}
            </span>
          </div>
        ) : undefined
      }
      headerActions={
        !isLoading && detail && !isHiredTab && (canReviseQuota || canRequestAdjustment || userCanRequestClosure || isPendingClosure) ? (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {canReviseQuota && detail.derivedStatus?.toLowerCase() !== "closed" && detail.storeId && detail.accountId && (
              <button
                type="button"
                disabled={isPendingClosure || ((detail.hcTotal ?? 1) <= 1 && Boolean(detail.hasReliever))}
                onClick={() => setIsAssignRelieverModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-muted/60 px-2 py-1 text-[11px] font-medium text-text-primary hover:bg-surface-muted hover:border-border-default transition cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                title={
                  isPendingClosure
                    ? "Disabled while a closure request is pending"
                    : (detail.hcTotal ?? 1) <= 1 && detail.hasReliever
                      ? "A reliever is already active on this single-HC store"
                      : "Assign an available reliever from Moses HQ Pool"
                }
              >
                <Users className="h-3 w-3 text-brand-600" />
                <span>Assign Reliever</span>
              </button>
            )}

            {canReviseQuota && (
              <button
                type="button"
                disabled={isPendingClosure}
                onClick={() => setIsReviseQuotaModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-muted/60 px-2 py-1 text-[11px] font-medium text-text-primary hover:bg-surface-muted hover:border-border-default transition cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                title={
                  isPendingClosure
                    ? "Disabled while a closure request is pending"
                    : "Directly revise headcount quota for this requisition slot"
                }
              >
                <SlidersHorizontal className="h-3 w-3 text-brand-600" />
                <span>Adjust Quota</span>
              </button>
            )}

            {canRequestAdjustment && (
              <button
                type="button"
                disabled={isPendingClosure}
                onClick={() => setIsRequestAdjustmentModalOpen(true)}
                className="inline-flex items-center gap-1 rounded-md border border-border-subtle bg-surface-muted/60 px-2 py-1 text-[11px] font-medium text-text-primary hover:bg-surface-muted hover:border-border-default transition cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                title={
                  isPendingClosure
                    ? "Disabled while a closure request is pending"
                    : "Submit a formal headcount quota adjustment request"
                }
              >
                <FileText className="h-3 w-3 text-brand-600" />
                <span>HC Adjustment</span>
              </button>
            )}

            {userCanRequestClosure && !isPendingClosure && detail.derivedStatus?.toLowerCase() !== "closed" && (
              <button
                type="button"
                disabled={isClosureBlockedByApplicants}
                onClick={() => {
                  if (isClosureBlockedByApplicants) return;
                  setIsRequestClosureModalOpen(true);
                }}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition shadow-2xs ${
                  isClosureBlockedByApplicants
                    ? "border-border-subtle bg-surface-muted text-text-muted cursor-not-allowed opacity-60"
                    : "border-border-subtle bg-surface-base text-text-secondary hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                }`}
                title={
                  isClosureBlockedByApplicants
                    ? "Cannot request closure while active applicants exist in pipeline. Process or drop candidates first."
                    : "Request store or vacancy closure clearance"
                }
              >
                <XCircle className={`h-3 w-3 ${isClosureBlockedByApplicants ? "text-text-muted" : "text-brand-600"}`} />
                <span>Request Closure</span>
              </button>
            )}

            {isPendingClosure && (isUserFullAccess || userIsOps || userCanRequestClosure) && (
              <button
                type="button"
                disabled={withdrawClosureMutation.isPending}
                onClick={async () => {
                  if (!detail?.vcode) return;
                  const confirmed = window.confirm(
                    `Are you sure you want to withdraw the pending closure request for ${detail.vcode}? This will restore normal sourcing and pipeline operations.`
                  );
                  if (!confirmed) return;
                  try {
                    await withdrawClosureMutation.mutateAsync({
                      vcode: detail.vcode,
                      userId: currentUser?.authUserId || currentUser?.profileId || null,
                    });
                    refetch();
                  } catch (err: unknown) {
                    alert(err instanceof Error ? err.message : "Failed to withdraw closure request");
                  }
                }}
                className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-muted px-2 py-1 text-[11px] font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary transition shadow-2xs cursor-pointer"
                title="Withdraw in-flight closure clearance request"
              >
                <RotateCcw className="h-3 w-3 text-text-muted" />
                <span>{withdrawClosureMutation.isPending ? "Withdrawing..." : "Withdraw Closure"}</span>
              </button>
            )}
          </div>
        ) : undefined
      }
      footer={
        detail && !isHired && !isPendingClosure ? (
          <div className="w-full flex items-center justify-between gap-2">
            <CapabilityActionBar
              variant="toolbar"
              isReadOnlyEmergencyActive={isFreezeModeActive}
              actions={[
                {
                  label: "Add Applicant",
                  isAvailable:
                    userCanAddApplicant &&
                    !isPendingClosure &&
                    Math.max(
                      0,
                      (detail.headcount ?? 1) -
                        (detail.confirmedOnboardCount ?? 0) -
                        (detail.activeApplicantCount ?? 0),
                    ) > 0 &&
                    (detail.rowCapabilities?.canUpdateApplicantStatus === true ||
                      detail.derivedStatus?.toLowerCase() === "open" ||
                      detail.activeApplicantCount === 0),
                  onClick: () => setIsAddApplicantModalOpen(true),
                  icon: UserPlus,
                  variant: "primary",
                },
                {
                  label: "Reopen Slot",
                  isAvailable:
                    userCanReopenSlot &&
                    !isPendingClosure &&
                    (detail.derivedStatus?.toLowerCase() === "failed_backout" ||
                      detail.derivedStatus?.toLowerCase() === "rejected" ||
                      detail.derivedStatus?.toLowerCase() === "backout" ||
                      detail.derivedStatus?.toLowerCase() === "closed"),
                  onClick: () => setIsReopenVacancyModalOpen(true),
                  icon: RotateCcw,
                  variant: "primary",
                },
                {
                  label: "Edit Hired Date",
                  isAvailable:
                    userCanEditHiredDate &&
                    !isPendingClosure &&
                    Boolean(detail.activeApplicantsList?.[0] || detail.applicantName) &&
                    (detail.derivedStatus?.toLowerCase() === "hired" || detail.confirmedOnboardCount > 0),
                  onClick: () => {
                    if (detail.activeApplicantsList?.[0]) {
                      setSelectedCandidate({
                        id: detail.activeApplicantsList[0].applicantId,
                        fullName: detail.activeApplicantsList[0].displayName,
                        lastName: detail.activeApplicantsList[0].lastName,
                        firstName: detail.activeApplicantsList[0].firstName,
                        middleName: detail.activeApplicantsList[0].middleName,
                        contactNumber: detail.activeApplicantsList[0].contactNumber,
                        status: detail.activeApplicantsList[0].statusLabel,
                        vcode: detail.vcode,
                        positionTitle: detail.position_title,
                        hiredDate: detail.activeApplicantsList[0].onboardDate,
                      });
                    }
                    setIsEditHiredDateModalOpen(true);
                  },
                  icon: Calendar,
                  variant: "secondary",
                },
              ]}
            />
          </div>
        ) : undefined
      }
    >
      {isLoading ? (
        <LoadingSkeleton />
      ) : errorKind === "access_denied" ? (
        <AccessDeniedState />
      ) : errorKind === "not_found" ? (
        <NotFoundState />
      ) : isError ? (
        <ErrorState
          errorMsg={error instanceof Error ? error.message : "Unable to load vacancy details"}
          onRetry={refetch}
        />
      ) : !detail ? (
        <NotFoundState />
      ) : (
        <div className="space-y-3.5">
          {/* Pending Closure Clearance Notice (Top Priority Alert) */}
          {(detail.hasPendingClosure ||
            detail.closureRequestStatus?.toLowerCase() === "pending" ||
            detail.derivedStatus === "For Closure") && (
            <div className="rounded-lg border border-danger-border bg-danger-bg p-3 text-danger-text flex items-start gap-2.5">
              <Clock3 className="h-4 w-4 shrink-0 mt-0.5 text-danger-text" />
              <div className="text-xs space-y-1 w-full">
                <div className="font-semibold flex items-center gap-1.5 text-danger-text">
                  <span>Closure Clearance In-Flight</span>
                  {detail.closureRequestStatus && (
                    <span className="rounded-full bg-surface-base px-2 py-0.5 text-[10px] font-semibold text-danger-text border border-danger-border shadow-2xs">
                      {detail.closureRequestStatus}
                    </span>
                  )}
                </div>
                <div className="text-danger-text/90 leading-relaxed">
                  This vacancy slot has an active Store / Vacancy Closure request under review. Sourcing and pipeline transitions are paused pending management clearance.
                </div>
                {detail.closureReason && (
                  <div className="mt-1 font-medium text-danger-text">
                    Reason: {detail.closureReason}
                  </div>
                )}
                {detail.closureRequestedBy && (
                  <div className="text-[11px] text-danger-text/80">
                    Requested by {detail.closureRequestedBy}
                    {detail.closureRequestedAt && ` • ${new Date(detail.closureRequestedAt).toLocaleDateString()}`}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Sourced Headcount & Capacity Metrics + Tab Content */}
          {(() => {
            const hiredCount = detail.confirmedOnboardCount ?? 0;
            const totalHc = detail.headcount ?? 1;
            const pipelineCount = detail.activeApplicantCount ?? 0;
            const availableSlots = Math.max(0, totalHc - hiredCount - pipelineCount);
            const agingColors = getAgingColorClasses(detail.agingDays);

            // Multi-store resolution
            const storesList: string[] = [];
            if (Array.isArray(detail.assignedStores) && detail.assignedStores.length > 0) {
              for (const s of detail.assignedStores) {
                const clean = s?.trim();
                if (clean && !storesList.includes(clean)) {
                  storesList.push(clean);
                }
              }
            }
            if (detail.storeName) {
              const parts = detail.storeName.includes(",")
                ? detail.storeName.split(",").map((s) => s.trim()).filter(Boolean)
                : [detail.storeName.trim()];
              for (const p of parts) {
                if (p && !storesList.includes(p)) {
                  storesList.push(p);
                }
              }
            }
            if (storesList.length === 0) {
              const isPool =
                detail.vcode?.includes("GHQ") ||
                detail.accountName?.toLowerCase() === "moses hq" ||
                detail.source === "pool";
              if (isPool) {
                storesList.push("Moses HQ");
              }
            }

            return (
              <>
                {/* 1. Always-Visible Top KPI Strip */}
                <div className="rounded-lg border border-border-subtle bg-surface-base p-3 shadow-2xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center sm:divide-x divide-border-subtle">
                    <div className="px-1">
                      <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider block">
                        Hired
                      </span>
                      <span className="text-sm font-bold text-text-primary tabular-nums block mt-0.5">
                        {formatHcNumber(hiredCount)}/{formatHcNumber(totalHc)}
                      </span>
                    </div>
                    <div className="px-1">
                      <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider block">
                        Pipeline
                      </span>
                      <span className="text-sm font-bold text-text-primary tabular-nums block mt-0.5">
                        {formatHcNumber(pipelineCount)}
                      </span>
                    </div>
                    <div className="px-1">
                      <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider block">
                        Avail
                      </span>
                      <span className="text-sm font-bold text-text-primary tabular-nums block mt-0.5">
                        {formatHcNumber(availableSlots)}
                      </span>
                    </div>
                    <div className="px-1">
                      <span className="text-[10px] font-semibold text-text-muted uppercase tracking-wider block">
                        Aging
                      </span>
                      <div className="mt-0.5 flex flex-col items-center justify-center">
                        <span className={`text-sm font-bold tabular-nums ${agingColors.text}`}>
                          {detail.agingDays !== null ? `${detail.agingDays}d` : "--"}
                        </span>
                        {detail.agingBucket && (
                          <span className={`text-[9px] leading-tight font-semibold ${agingColors.text}`}>
                            {formatAgingBucket(detail.agingBucket)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Active Penalty Callout Strip */}
                  {hasPenalty && (
                    <div className="mt-2 pt-2 border-t border-border-subtle flex items-center justify-center gap-1.5 text-[11px] font-semibold text-danger-text">
                      <AlertTriangle className="h-3.5 w-3.5 text-danger shrink-0" />
                      <span>Penalty Active {penaltyFormatted ? `(${penaltyFormatted})` : ""}</span>
                    </div>
                  )}

                  {/* Multi-position breakdown */}
                  {detail.requirements && detail.requirements.length > 1 && (
                    <div className="mt-2.5 pt-2 border-t border-border-subtle space-y-1">
                      <span className="text-[10px] font-bold text-text-secondary uppercase tracking-wider block">
                        Position Breakdown
                      </span>
                      {detail.requirements.map((req, idx) => {
                        const pipe = req.pipelineCount ?? 0;
                        const avail = Math.max(0, req.hcNeeded - req.hcFilled - pipe);
                        return (
                          <div key={req.id || `req-${idx}`} className="flex items-center justify-between text-xs py-0.5">
                            <span className="font-medium text-text-primary truncate max-w-[220px]">
                              {req.positionName}
                            </span>
                            <span className="text-[11px] text-text-secondary">
                              Hired: <strong className="text-text-primary">{formatHcNumber(req.hcFilled)}/{formatHcNumber(req.hcNeeded)}</strong> &bull; Pipe:{" "}
                              <strong className="text-text-primary">{formatHcNumber(pipe)}</strong> &bull; Avail:{" "}
                              <strong className="text-text-primary">{formatHcNumber(avail)}</strong>
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* 2. Modal Segmented Tabs */}
                <div className="overflow-x-auto max-w-full">
                  <SegmentedTabs
                    tabs={modalTabs}
                    activeKey={activeTab}
                    onChange={setActiveTab}
                    ariaLabel="Vacancy detail sections"
                  />
                </div>

                {/* =====================================================================
                    TAB 1: PIPELINE & APPLICANTS
                   ===================================================================== */}
                {activeTab === "pipeline" && (
                  <div className="rounded-lg border border-border-subtle bg-surface-base p-3.5 space-y-3 shadow-2xs">
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-text-secondary flex items-center gap-1.5">
                        <Users className="h-4 w-4 text-brand-600 shrink-0" />
                        <span>Applicant</span>
                      </h3>
                      <div className="flex items-center gap-1.5 text-xs text-text-secondary font-medium">
                        <span className="tabular-nums font-semibold text-text-primary">{formatHcNumber(detail.activeApplicantCount)}</span>
                        <span>Active</span>
                        <span>&bull;</span>
                        <span className="tabular-nums font-semibold text-text-primary">{formatHcNumber(detail.confirmedOnboardCount)}</span>
                        <span>Onboarded</span>
                      </div>
                    </div>

                    {/* Candidate cards */}
                    <div className="space-y-2">
                      {detail.activeApplicantsList && detail.activeApplicantsList.length > 0 ? (
                        detail.activeApplicantsList.map((candidate, index) => {
                          const isCandidateHired =
                            isHired ||
                            candidate.statusLabel.toLowerCase().includes("hired") ||
                            candidate.statusLabel.toLowerCase().includes("confirm");

                          const candidateAging = candidate.agingDays ?? detail.agingDays ?? null;
                          const candAgingColors = getAgingColorClasses(candidateAging);
                          const canEditThisCandidate =
                            !isCandidateHired &&
                            userCanEditApplicant &&
                            (isUserFullAccess || (candidate.profileEditCount ?? 0) === 0);

                          return (
                            <div
                              key={candidate.applicantId || `candidate-${index}`}
                              className="rounded-lg border border-border-subtle bg-surface-muted/30 p-3 text-xs hover:bg-surface-muted/60 transition space-y-2"
                            >
                              {/* Candidate Header */}
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2">
                                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-50 text-brand-700 dark:bg-brand-950/60 dark:text-brand-300 font-bold text-xs">
                                    {candidate.displayName.charAt(0)}
                                  </div>
                                  <div>
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-bold text-text-primary text-xs">
                                        {formatPersonName(candidate.displayName)}
                                      </span>
                                      {canEditThisCandidate && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedCandidateForEdit({
                                              applicantId: candidate.applicantId,
                                              displayName: candidate.displayName,
                                              lastName: candidate.lastName,
                                              firstName: candidate.firstName,
                                              middleName: candidate.middleName,
                                              contactNumber: candidate.contactNumber,
                                              profileEditCount: candidate.profileEditCount,
                                              statusLabel: candidate.statusLabel,
                                              vcode: detail.vcode,
                                              positionTitle: detail.position_title,
                                            });
                                            setIsEditApplicantModalOpen(true);
                                          }}
                                          className="p-0.5 rounded text-text-muted hover:text-brand-600 hover:bg-surface-muted transition cursor-pointer"
                                          title="Edit applicant name & contact number"
                                          aria-label={`Edit ${candidate.displayName}`}
                                        >
                                          <Edit3 className="h-3 w-3" />
                                        </button>
                                      )}
                                    </div>
                                    {candidate.position && (
                                      <div className="text-[10px] text-text-secondary font-medium">
                                        Role: {formatPosition(candidate.position)}
                                      </div>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <Badge className="text-[10px] py-0.5 px-2 font-medium border border-border-default bg-surface-muted text-text-secondary">
                                    {candidate.statusLabel}
                                  </Badge>
                                  {candidateAging !== null && (
                                    <span
                                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold border ${candAgingColors.badge}`}
                                      title="Candidate Aging in Stage"
                                    >
                                      <Clock3 className="h-2.5 w-2.5" />
                                      <span>{candidateAging}d</span>
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Candidate Details */}
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-text-secondary pt-1.5 border-t border-border-subtle/50">
                                <div className="flex items-center gap-1.5 truncate">
                                  <Phone className="h-3.5 w-3.5 text-text-muted shrink-0" />
                                  <span className="truncate">{candidate.contactNumber || "No contact recorded"}</span>
                                </div>
                                {candidate.onboardDate ? (
                                  <div className="flex items-center gap-1.5 truncate">
                                    <Calendar className="h-3.5 w-3.5 text-text-muted shrink-0" />
                                    <span className="truncate">Onboard: {formatDate(candidate.onboardDate)}</span>
                                  </div>
                                ) : candidate.recruiterName ? (
                                  <div className="flex items-center gap-1.5 truncate">
                                    <User className="h-3.5 w-3.5 text-text-muted shrink-0" />
                                    <span className="truncate">Recruiter: {candidate.recruiterName}</span>
                                  </div>
                                ) : null}
                              </div>

                              {/* Candidate Pipeline Action Buttons */}
                              {!isCandidateHired && !isPendingClosure && userCanManagePipeline && (
                                <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border-subtle/50 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedCandidate({
                                        id: candidate.applicantId,
                                        fullName: candidate.displayName,
                                        lastName: candidate.lastName,
                                        firstName: candidate.firstName,
                                        middleName: candidate.middleName,
                                        contactNumber: candidate.contactNumber,
                                        status: candidate.statusLabel,
                                        vcode: detail.vcode,
                                        positionTitle: candidate.position || detail.position_title,
                                        vacancyRequirementId: candidate.vacancyRequirementId || null,
                                        groupId: detail.groupId,
                                        accountId: detail.accountId,
                                        endorsedByName: candidate.recruiterName || candidate.deployedByName || null,
                                      });
                                      setIsAdvancePipelineModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-border-default bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-text-primary hover:bg-surface-hover transition shadow-xs cursor-pointer"
                                    title="Advance stage or select terminal backout/dropout reason"
                                  >
                                    <ArrowRightCircle className="h-3 w-3" />
                                    <span>Update Stage / Backout</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedCandidate({
                                        id: candidate.applicantId,
                                        fullName: candidate.displayName,
                                        lastName: candidate.lastName,
                                        firstName: candidate.firstName,
                                        middleName: candidate.middleName,
                                        contactNumber: candidate.contactNumber,
                                        status: candidate.statusLabel,
                                        vcode: detail.vcode,
                                        positionTitle: candidate.position || detail.position_title,
                                        vacancyRequirementId: candidate.vacancyRequirementId || null,
                                        groupId: detail.groupId,
                                        accountId: detail.accountId,
                                        endorsedByName: candidate.recruiterName || candidate.deployedByName || null,
                                      });
                                      setIsMarkHiredModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-brand-200 bg-brand-50 dark:bg-brand-950/60 dark:border-brand-800 dark:text-brand-300 px-2.5 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-100 transition shadow-xs cursor-pointer"
                                    title="Approve and mark candidate as hired"
                                  >
                                    <CheckCircle2 className="h-3 w-3" />
                                    <span>Mark Hired</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })
                      ) : detail.applicantName && detail.applicantName !== "Candidate" && (detail.activeApplicantCount ?? 0) > 0 ? (
                        /* Fallback Single Candidate Card */
                        (() => {
                          const fbAgingColors = getAgingColorClasses(detail.agingDays);
                          const canEditFallbackCandidate =
                            !isHired &&
                            userCanEditApplicant &&
                            Boolean(detail.applicantId) &&
                            (isUserFullAccess || (detail.profileEditCount ?? 0) === 0);

                          return (
                            <div className="rounded-lg border border-border-subtle bg-surface-muted/30 p-3 text-xs space-y-2">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2">
                                  <div className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-50 text-brand-700 dark:bg-brand-950/60 dark:text-brand-300 font-bold text-xs">
                                    {detail.applicantName.charAt(0)}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-bold text-text-primary text-xs">
                                      {detail.applicantName}
                                    </span>
                                    {canEditFallbackCandidate && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setSelectedCandidateForEdit({
                                            applicantId: detail.applicantId!,
                                            displayName: detail.applicantName,
                                            firstName: detail.applicantFirstName,
                                            middleName: detail.applicantMiddleName,
                                            lastName: detail.applicantLastName,
                                            contactNumber: detail.contactNumber,
                                            profileEditCount: detail.profileEditCount,
                                            statusLabel: detail.pipelineStatus,
                                            vcode: detail.vcode,
                                            positionTitle: detail.position_title,
                                          });
                                          setIsEditApplicantModalOpen(true);
                                        }}
                                        className="p-0.5 rounded text-text-muted hover:text-brand-600 hover:bg-surface-muted transition cursor-pointer"
                                        title="Edit applicant name & contact number"
                                        aria-label={`Edit ${detail.applicantName}`}
                                      >
                                        <Edit3 className="h-3 w-3" />
                                      </button>
                                    )}
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <Badge className="text-[10px] py-0.5 px-2 font-medium border border-border-default bg-surface-muted text-text-secondary">
                                    {detail.pipelineStatus || "In Pipeline"}
                                  </Badge>
                                  {detail.agingDays !== null && (
                                    <span
                                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold border ${fbAgingColors.badge}`}
                                      title="Aging in Pipeline"
                                    >
                                      <Clock3 className="h-2.5 w-2.5" />
                                      <span>{detail.agingDays}d</span>
                                    </span>
                                  )}
                                </div>
                              </div>

                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-text-secondary pt-1.5 border-t border-border-subtle/50">
                                <div className="flex items-center gap-1.5 truncate">
                                  <Phone className="h-3.5 w-3.5 text-text-muted shrink-0" />
                                  <span className="truncate">{detail.contactNumber || "No contact recorded"}</span>
                                </div>
                                {detail.onboardDate && (
                                  <div className="flex items-center gap-1.5 truncate">
                                    <Calendar className="h-3.5 w-3.5 text-text-muted shrink-0" />
                                    <span className="truncate">Onboard: {formatDate(detail.onboardDate)}</span>
                                  </div>
                                )}
                              </div>

                              {!isHired && !isPendingClosure && userCanManagePipeline && (
                                <div className="flex items-center justify-end gap-1.5 pt-2 border-t border-border-subtle/50 flex-wrap">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedCandidate({
                                        id: detail.applicantId || detail.vacancyId,
                                        fullName: detail.applicantName || "Candidate",
                                        lastName: detail.applicantLastName,
                                        firstName: detail.applicantFirstName,
                                        middleName: detail.applicantMiddleName,
                                        contactNumber: detail.contactNumber,
                                        status: detail.pipelineStatus || "Pipeline",
                                        vcode: detail.vcode,
                                        positionTitle: detail.position_title,
                                        groupId: detail.groupId,
                                        accountId: detail.accountId,
                                        endorsedByName: detail.recruiterName || null,
                                        vacancyRequirementId: (detail as { vacancyRequirementId?: string | null }).vacancyRequirementId || null,
                                      });
                                      setIsAdvancePipelineModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-border-default bg-surface-muted px-2.5 py-1 text-[11px] font-semibold text-text-primary hover:bg-surface-hover transition shadow-xs cursor-pointer"
                                    title="Advance stage or select terminal backout/dropout reason"
                                  >
                                    <ArrowRightCircle className="h-3 w-3" />
                                    <span>Update Stage / Backout</span>
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => {
                                      setSelectedCandidate({
                                        id: detail.applicantId || detail.vacancyId,
                                        fullName: detail.applicantName || "Candidate",
                                        lastName: detail.applicantLastName,
                                        firstName: detail.applicantFirstName,
                                        middleName: detail.applicantMiddleName,
                                        contactNumber: detail.contactNumber,
                                        status: detail.pipelineStatus || "Pipeline",
                                        vcode: detail.vcode,
                                        positionTitle: detail.position_title,
                                        groupId: detail.groupId,
                                        accountId: detail.accountId,
                                        endorsedByName: detail.recruiterName || null,
                                        vacancyRequirementId: (detail as { vacancyRequirementId?: string | null }).vacancyRequirementId || null,
                                      });
                                      setIsMarkHiredModalOpen(true);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-brand-200 bg-brand-50 dark:bg-brand-950/60 dark:border-brand-800 dark:text-brand-300 px-2.5 py-1 text-[11px] font-semibold text-brand-700 hover:bg-brand-100 transition shadow-xs cursor-pointer"
                                    title="Approve and mark candidate as hired"
                                  >
                                    <CheckCircle2 className="h-3 w-3" />
                                    <span>Mark Hired</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })()
                      ) : (
                        <div className="text-center py-6 border border-dashed border-border-subtle rounded-lg text-xs text-text-muted">
                          No active applicants in pipeline.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* =====================================================================
                    TAB 2: VACANCY DETAILS & TIMELINE
                   ===================================================================== */}
                {activeTab === "details" && (
                  <div className="space-y-3.5">
                    <div className="rounded-lg border border-border-subtle bg-surface-base p-4 space-y-4 shadow-2xs">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-text-secondary">
                        <Building2 className="h-4 w-4 text-brand-600 shrink-0" />
                        <span>Vacancy Details & Timeline</span>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-3 text-xs">
                        <div>
                          <span className="text-[10px] font-medium text-text-muted block">Source</span>
                          <span className="font-semibold text-text-primary block truncate mt-0.5">
                            {formatVacancySource(detail.source) || (detail.vcode.startsWith("CG-") ? "Coverage Group" : "Plantilla")}
                          </span>
                        </div>

                        <div>
                          <span className="text-[10px] font-medium text-text-muted block">Vacancy Type</span>
                          <span className="font-semibold text-text-primary block truncate mt-0.5">
                            {detail.vacancyType || (detail.source === "Plantilla" ? "Replacement" : "New Demand")}
                          </span>
                        </div>

                        <div>
                          <span className="text-[10px] font-medium text-text-muted block">Urgency Level</span>
                          <div className="mt-0.5">
                            <StatusBadge variant={urgencyVariant} className="text-[11px] py-0 px-2 font-semibold">
                              {detail.urgencyLevel ?? "Normal"}
                            </StatusBadge>
                          </div>
                        </div>

                        <div>
                          <span className="text-[10px] font-medium text-text-muted block">Province / City</span>
                          <span className="font-semibold text-text-primary block truncate mt-0.5">
                            {[detail.areaProvince, detail.areaCity].filter(Boolean).join(" / ") || detail.storeLocation || "--"}
                          </span>
                        </div>

                        {detail.employmentType && (
                          <div>
                            <span className="text-[10px] font-medium text-text-muted block">Employment Type</span>
                            <span className="font-semibold text-text-primary block mt-0.5">
                              {detail.employmentType}
                            </span>
                          </div>
                        )}

                        {/* Assigned Stores cards/tags (multi-store roving assignment) */}
                        {(detail.assignedStoreDetails && detail.assignedStoreDetails.length > 1) ? (
                          <div className="col-span-2 sm:col-span-3 pt-2 border-t border-border-subtle/50">
                            <div className="flex items-center justify-between mb-1.5">
                              <span className="text-[10px] font-medium text-text-muted">
                                Assigned Stores ({detail.assignedStoreDetails.length})
                              </span>
                              {detail.cgCode && (
                                <span className="text-[10px] font-semibold text-brand-700 dark:text-brand-300">
                                  {detail.cgCode}
                                </span>
                              )}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                              {detail.assignedStoreDetails.map((st, i) => (
                                <div
                                  key={st.storeId || i}
                                  className="flex items-center justify-between px-2.5 py-1.5 rounded-lg border border-border-subtle bg-surface-muted/60 text-xs"
                                >
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="font-medium text-text-primary truncate">
                                      {st.storeName}
                                    </span>
                                    {st.isAnchor && (
                                      <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-semibold bg-brand-50 text-brand-700 border border-brand-200 shrink-0 dark:bg-brand-950/60 dark:text-brand-300 dark:border-brand-800">
                                        Anchor
                                      </span>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-2 shrink-0">
                                    {st.vcode && (
                                      <span className="text-[11px] text-text-muted font-medium">
                                        {st.vcode}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : storesList.length > 1 ? (
                          <div className="col-span-2 sm:col-span-3 pt-2 border-t border-border-subtle/50">
                            <span className="text-[10px] font-medium text-text-muted block mb-1">
                              Assigned Stores ({storesList.length})
                            </span>
                            <div className="flex flex-wrap gap-1">
                              {storesList.map((st, i) => (
                                <span
                                  key={i}
                                  className="inline-flex rounded bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-text-primary border border-border-subtle"
                                >
                                  {st}
                                </span>
                              ))}
                            </div>
                          </div>
                        ) : null}
                      </div>

                      {/* Timeline & SLA Fields */}
                      <div className="pt-3 border-t border-border-subtle/50">
                        {isEditingVacantDate ? (
                          <div className="rounded-lg border border-brand-200 bg-brand-50/50 dark:bg-brand-950/40 p-3 my-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex-1 min-w-[160px]">
                                <label className="text-[10px] font-semibold text-text-secondary block mb-1">
                                  Effective Vacancy Date (Aging Override)
                                </label>
                                <input
                                  type="date"
                                  value={editedVacantDate}
                                  onChange={(e) => setEditedVacantDate(e.target.value)}
                                  className="h-8 w-full rounded border border-border-default bg-surface-base px-2.5 text-xs text-text-primary focus:border-brand-500 focus:outline-none"
                                />
                              </div>
                              <div className="flex items-center gap-1.5 self-end">
                                <button
                                  type="button"
                                  disabled={updateEffectiveVacancyDateMutation.isPending}
                                  onClick={async () => {
                                    if (!editedVacantDate) return;
                                    try {
                                      setEditDateError(null);
                                      await updateEffectiveVacancyDateMutation.mutateAsync({
                                        vacancyId: vacancyId || undefined,
                                        vcode: detail.vcode,
                                        vacantDate: editedVacantDate,
                                      });
                                      setIsEditingVacantDate(false);
                                      refetch();
                                    } catch (err: unknown) {
                                      setEditDateError(err instanceof Error ? err.message : "Failed to update date");
                                    }
                                  }}
                                  className="h-8 px-3 rounded bg-brand-600 text-white text-xs font-semibold hover:bg-brand-700 transition disabled:opacity-50 cursor-pointer shadow-2xs"
                                >
                                  {updateEffectiveVacancyDateMutation.isPending ? "Saving..." : "Save"}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setIsEditingVacantDate(false);
                                    setEditDateError(null);
                                  }}
                                  className="h-8 px-2.5 rounded border border-border-default bg-surface-base text-text-secondary text-xs hover:bg-surface-hover transition cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                            {editDateError && (
                              <p className="mt-1 text-[11px] text-danger-text">{editDateError}</p>
                            )}
                          </div>
                        ) : (
                          <div className="grid grid-cols-3 gap-3 text-xs">
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] font-medium text-text-muted block">Vacant Since</span>
                                {canEditEffectiveVacancyDate && !isPendingClosure && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditedVacantDate(
                                        detail.vacantDate ? detail.vacantDate.split("T")[0] : new Date().toISOString().split("T")[0]
                                      );
                                      setIsEditingVacantDate(true);
                                    }}
                                    className="text-[10px] text-brand-600 hover:text-brand-700 font-medium inline-flex items-center gap-0.5 cursor-pointer"
                                    title="Edit Effective Vacancy Date (Override Aging)"
                                  >
                                    <Edit3 className="w-2.5 h-2.5" />
                                    <span>Edit</span>
                                  </button>
                                )}
                              </div>
                              <span className="mt-0.5 text-xs font-bold text-text-primary block truncate">
                                {formatDate(detail.vacantDate)}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-medium text-text-muted block">Target Fill Date</span>
                              <span className="mt-0.5 text-xs font-bold text-text-primary block truncate">
                                {detail.source === "Plantilla" ? "-" : formatDate(detail.targetFillDate)}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-medium text-text-muted block">Date Created</span>
                              <span className="mt-0.5 text-xs font-bold text-text-primary block truncate">
                                {formatDate(detail.createdAt || detail.vacantDate)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* High SLA Breach Risk Warning */}
                      {detail.agingDays !== null && detail.agingDays > 60 && (
                        <div className="mt-1 flex items-center gap-2 rounded-md border border-border-default bg-surface-muted px-3 py-2 text-xs text-text-primary">
                          <AlertCircle className="h-4 w-4 shrink-0 text-text-muted" />
                          <div className="leading-snug text-xs">
                            <strong className="font-semibold">High SLA Breach Risk:</strong> Open &gt; 60 days. Prioritize onboarding to minimize penalty exposure.
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Headcount Origin & Approvals Context */}
                    {hasHeadcountContext && (
                      <div className="rounded-lg border border-border-subtle bg-surface-base p-4 space-y-3 shadow-2xs">
                        <div className="flex items-center gap-1.5 text-xs font-bold text-text-secondary">
                          <ClipboardList className="h-4 w-4 text-brand-600 shrink-0" />
                          <span>Headcount & Approvals Context</span>
                        </div>
                        <div className="space-y-2 text-xs">
                          {detail.headcountRequestId && (
                            <div className="flex justify-between border-b border-border-subtle/50 pb-1.5">
                              <span className="text-[11px] text-text-muted">Headcount Request ID</span>
                              <span className="text-xs text-text-primary truncate max-w-[240px]">
                                {detail.headcountRequestId}
                              </span>
                            </div>
                          )}
                          {detail.vacancyReason && (
                            <div className="flex justify-between border-b border-border-subtle/50 pb-1.5">
                              <span className="text-[11px] text-text-muted">Vacancy Stated Reason</span>
                              <span className="text-xs text-text-primary font-medium">
                                {detail.vacancyReason}
                              </span>
                            </div>
                          )}
                          {detail.approvedByName && (
                            <div className="flex justify-between border-b border-border-subtle/50 pb-1.5">
                              <span className="text-[11px] text-text-muted">Approved By</span>
                              <span className="text-xs text-text-primary font-medium">
                                {detail.approvedByName}
                              </span>
                            </div>
                          )}
                          {detail.approvedAt && (
                            <div className="flex justify-between border-b border-border-subtle/50 pb-1.5">
                              <span className="text-[11px] text-text-muted">Approval Date</span>
                              <span className="text-xs text-text-primary">
                                {formatDate(detail.approvedAt)}
                              </span>
                            </div>
                          )}
                        </div>
                        {detail.jobDescription && (
                          <div className="pt-2">
                            <div className="text-[11px] text-text-muted mb-1">Job Description & Qualifications</div>
                            <p className="text-xs text-text-secondary leading-relaxed bg-surface-muted/50 p-2.5 rounded border border-border-subtle whitespace-pre-line">
                              {detail.jobDescription}
                            </p>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* =====================================================================
                    TAB 3: OWNERSHIP & TEAM
                   ===================================================================== */}
                {activeTab === "ownership" && (
                  <div className="rounded-lg border border-border-subtle bg-surface-base p-4 space-y-4 shadow-2xs">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-text-secondary">
                      <User className="h-4 w-4 text-brand-600 shrink-0" />
                      <span>Ownership & Team Assignments</span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3 text-xs">
                      <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                        <span className="text-[10px] font-medium text-text-muted block">HRCO Assignee</span>
                        <div className="mt-0.5 font-semibold text-text-primary truncate">
                          {detail.hrcoName ? detail.hrcoName : <span className="text-text-muted font-normal italic">Unassigned</span>}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                        <span className="text-[10px] font-medium text-text-muted block">Recruiter</span>
                        <div className="mt-0.5 font-semibold text-text-primary truncate">
                          {detail.recruiterName ? detail.recruiterName : <span className="text-text-muted font-normal italic">Unassigned</span>}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                        <span className="text-[10px] font-medium text-text-muted block">Operations Manager (OM)</span>
                        <div className="mt-0.5 font-semibold text-text-primary truncate">
                          {leadership.om !== "Unassigned" ? leadership.om : <span className="text-text-muted font-normal italic">Unassigned</span>}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                        <span className="text-[10px] font-medium text-text-muted block">Team Leader (TL)</span>
                        <div className="mt-0.5 font-semibold text-text-primary truncate">
                          {leadership.tl !== "Unassigned" ? leadership.tl : <span className="text-text-muted font-normal italic">Unassigned</span>}
                        </div>
                      </div>

                      <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                        <span className="text-[10px] font-medium text-text-muted block">Assistant Team Leader (ATL)</span>
                        <div className="mt-0.5 font-semibold text-text-primary truncate">
                          {leadership.atl !== "Unassigned" ? leadership.atl : <span className="text-text-muted font-normal italic">Unassigned</span>}
                        </div>
                      </div>

                      {isHiredTab ? (
                        <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                          <span className="text-[10px] font-medium text-text-muted block">Deployed By</span>
                          <div className="mt-0.5 font-semibold text-text-primary truncate">
                            {detail.deployedByName ?? "--"}
                          </div>
                        </div>
                      ) : detail.triggeredByName ? (
                        <div className="p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle">
                          <span className="text-[10px] font-medium text-text-muted block">Triggered By</span>
                          <div className="mt-0.5 font-semibold text-text-primary truncate">
                            {detail.triggeredByName}
                          </div>
                        </div>
                      ) : null}

                      {(detail.hasReliever || detail.relieverOnDuty) && (
                        <div className="sm:col-span-2 p-2.5 rounded-lg bg-surface-muted/40 border border-border-subtle flex items-center justify-between text-xs">
                          <span className="text-[10px] font-medium text-text-muted">Reliever on Duty</span>
                          <span className="inline-flex items-center gap-1 rounded bg-surface-muted px-2 py-0.5 text-[11px] font-medium text-text-secondary border border-border-default">
                            <UserCheck className="h-3 w-3 text-text-muted" />
                            {detail.relieverOnDuty ?? "Reliever Assigned"}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* HRCO Remarks */}
                    {detail.hrcoRemarks && detail.hrcoRemarks.trim().length > 0 && (
                      <div className="pt-2 border-t border-border-subtle/50 space-y-1">
                        <span className="text-[10px] font-semibold text-text-muted block">HRCO Remarks</span>
                        <p className="text-xs text-text-primary bg-surface-muted/30 p-2.5 rounded border border-border-subtle leading-relaxed whitespace-pre-line">
                          {detail.hrcoRemarks.trim()}
                        </p>
                      </div>
                    )}
                  </div>
                )}

                {/* =====================================================================
                    TAB 4: ACTIVITY HISTORY (Clean & Simple Timeline, Capped at 10)
                   ===================================================================== */}
                {activeTab === "history" && (
                  <div className="rounded-lg border border-border-subtle bg-surface-base p-4 shadow-2xs space-y-3">
                    {detail.activityHistory && detail.activityHistory.length > 0 ? (
                      <>
                        <div className="relative pl-4 space-y-3 border-l-2 border-border-subtle ml-1.5">
                          {(showAllHistory
                            ? detail.activityHistory
                            : detail.activityHistory.slice(0, 10)
                          ).map((item, index) => {
                            const formatted = formatActivityHistoryItem(item);
                            return (
                              <div
                                key={item.eventId || `activity-${index}`}
                                className="relative pb-3 last:pb-0 border-b border-border-subtle/50 last:border-b-0 text-xs"
                              >
                                {/* Timeline dot */}
                                <div className="absolute -left-[21px] top-1 h-2 w-2 rounded-full border-2 border-surface-base bg-brand-600" />

                                <div className="flex flex-wrap items-baseline justify-between gap-2">
                                  <span className="font-semibold text-text-primary leading-tight">
                                    {formatted.title}
                                  </span>
                                  <span className="text-[10px] text-text-muted shrink-0">
                                    {formatDateTime(item.createdAt)}
                                  </span>
                                </div>

                                {formatted.description && (
                                  <p className="mt-0.5 text-xs text-text-secondary leading-relaxed">
                                    {formatted.description}
                                  </p>
                                )}

                                <div className="mt-0.5 text-[11px] text-text-muted">
                                  By <span className="font-medium text-text-secondary">{formatted.actor}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {detail.activityHistory.length > 10 && (
                          <div className="pt-2 border-t border-border-subtle flex justify-center">
                            <button
                              type="button"
                              onClick={() => setShowAllHistory((prev) => !prev)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-border-default bg-surface-muted/60 px-3.5 py-1.5 text-xs font-semibold text-text-primary hover:bg-surface-hover transition-colors cursor-pointer"
                            >
                              {showAllHistory
                                ? "Show Latest 10 Only"
                                : `See All Activity History (${detail.activityHistory.length})`}
                            </button>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="text-center py-6 border border-dashed border-border-subtle rounded-lg text-xs text-text-muted">
                        No activity history recorded for this vacancy yet.
                      </div>
                    )}
                  </div>
                )}
              </>
            );
          })()}

          {/* All Action Modals */}
          {isAddApplicantModalOpen && (
            <AddApplicantModal
              isOpen={isAddApplicantModalOpen}
              onClose={() => setIsAddApplicantModalOpen(false)}
              vacancy={{
                vcode: detail.vcode,
                positionTitle: detail.position_title,
                storeName: detail.storeName,
                accountName: detail.accountName,
                groupName: detail.groupName,
                hrcoName: detail.hrcoName,
              }}
              onSuccess={() => refetch()}
            />
          )}

          {isAdvancePipelineModalOpen && (
            <AdvancePipelineModal
              isOpen={isAdvancePipelineModalOpen}
              onClose={() => {
                setIsAdvancePipelineModalOpen(false);
                setSelectedCandidate(null);
              }}
              applicant={
                selectedCandidate || {
                  id: detail.vacancyId,
                  fullName: detail.applicantName || "Candidate",
                  contactNumber: detail.contactNumber,
                  status: detail.pipelineStatus || "Pipeline",
                  vcode: detail.vcode,
                  positionTitle: detail.position_title,
                }
              }
              onSuccess={() => {
                setIsAdvancePipelineModalOpen(false);
                setSelectedCandidate(null);
                refetch();
              }}
            />
          )}

          {isMarkHiredModalOpen && (
            <MarkHiredModal
              isOpen={isMarkHiredModalOpen}
              onClose={() => {
                setIsMarkHiredModalOpen(false);
                setSelectedCandidate(null);
              }}
              applicant={
                selectedCandidate
                  ? {
                      ...selectedCandidate,
                      cgCode: detail.cgCode || null,
                      assignedStoreDetails: detail.assignedStoreDetails || null,
                    }
                  : {
                      id: detail.applicantId || detail.vacancyId,
                      fullName: detail.applicantName || "Candidate",
                      lastName: detail.applicantLastName,
                      firstName: detail.applicantFirstName,
                      middleName: detail.applicantMiddleName,
                      contactNumber: detail.contactNumber,
                      vcode: detail.vcode,
                      cgCode: detail.cgCode || null,
                      assignedStoreDetails: detail.assignedStoreDetails || null,
                      positionTitle: detail.position_title,
                      groupId: detail.groupId,
                      accountId: detail.accountId,
                      endorsedByName: detail.recruiterName || null,
                      vacancyRequirementId:
                        detail.requirements && detail.requirements.length === 1 ? detail.requirements[0].id : null,
                    }
              }
              onSuccess={() => {
                setIsMarkHiredModalOpen(false);
                setSelectedCandidate(null);
                refetch();
              }}
            />
          )}

          {isFailBackoutModalOpen && (
            <FailBackoutModal
              isOpen={isFailBackoutModalOpen}
              onClose={() => {
                setIsFailBackoutModalOpen(false);
                setSelectedCandidate(null);
              }}
              applicant={
                selectedCandidate || {
                  id: detail.applicantId || detail.vacancyId,
                  fullName: detail.applicantName || "Candidate",
                  status: detail.pipelineStatus || "Pipeline",
                  vcode: detail.vcode,
                  positionTitle: detail.position_title,
                }
              }
              onSuccess={() => {
                setIsFailBackoutModalOpen(false);
                setSelectedCandidate(null);
                refetch();
              }}
            />
          )}

          {isEditHiredDateModalOpen && (
            <EditHiredDateModal
              isOpen={isEditHiredDateModalOpen}
              onClose={() => {
                setIsEditHiredDateModalOpen(false);
                setSelectedCandidate(null);
              }}
              applicant={
                selectedCandidate || {
                  id: detail.vacancyId,
                  fullName: detail.applicantName || "Candidate",
                  vcode: detail.vcode,
                  hiredDate: detail.onboardDate,
                }
              }
              onSuccess={() => {
                setIsEditHiredDateModalOpen(false);
                setSelectedCandidate(null);
                refetch();
              }}
            />
          )}

          {isEditApplicantModalOpen && selectedCandidateForEdit && (
            <EditApplicantModal
              isOpen={isEditApplicantModalOpen}
              onClose={() => {
                setIsEditApplicantModalOpen(false);
                setSelectedCandidateForEdit(null);
              }}
              applicant={selectedCandidateForEdit}
              onSuccess={() => {
                setIsEditApplicantModalOpen(false);
                setSelectedCandidateForEdit(null);
                refetch();
              }}
            />
          )}

          {isReopenVacancyModalOpen && (
            <ReopenVacancyModal
              isOpen={isReopenVacancyModalOpen}
              onClose={() => setIsReopenVacancyModalOpen(false)}
              vacancy={{
                vcode: detail.vcode,
                positionTitle: detail.position_title,
                storeName: detail.storeName,
                accountName: detail.accountName,
              }}
              onSuccess={() => {
                setIsReopenVacancyModalOpen(false);
                refetch();
              }}
            />
          )}

          {isRequestClosureModalOpen && (
            <RequestVacancyClosureModal
              isOpen={isRequestClosureModalOpen}
              onClose={() => setIsRequestClosureModalOpen(false)}
              vacancy={{
                vcode: detail.vcode,
                positionTitle: detail.position_title,
                storeName: detail.storeName,
              }}
              onSuccess={() => {
                setIsRequestClosureModalOpen(false);
                refetch();
              }}
            />
          )}

          {isAssignRelieverModalOpen && detail.storeId && detail.accountId && (
            <AssignRelieverModal
              isOpen={isAssignRelieverModalOpen}
              onClose={() => setIsAssignRelieverModalOpen(false)}
              accountId={detail.accountId}
              vacancy={{
                id: vacancyId ?? detail.vcode,
                vcode: detail.vcode,
                storeId: detail.storeId,
                storeName: detail.storeName,
                positionTitle: detail.position_title,
              }}
            />
          )}

          {isReviseQuotaModalOpen && (
            <ReviseHeadcountQuotaModal
              isOpen={isReviseQuotaModalOpen}
              onClose={() => setIsReviseQuotaModalOpen(false)}
              vcode={detail.vcode}
              storeName={detail.storeName}
              positionTitle={detail.position_title}
              initialQuota={detail.headcount}
              onSuccess={() => refetch()}
            />
          )}

          {isRequestAdjustmentModalOpen && (
            <RequestHeadcountAdjustmentModal
              isOpen={isRequestAdjustmentModalOpen}
              onClose={() => setIsRequestAdjustmentModalOpen(false)}
              vcode={detail.vcode}
              storeName={detail.storeName}
              positionTitle={detail.position_title}
              initialQuota={detail.headcount}
              accountId={detail.accountId}
              storeId={detail.storeId}
              onSuccess={() => refetch()}
            />
          )}
        </div>
      )}
    </Modal>
  );
}

// Sub-components for states
function LoadingSkeleton() {
  return (
    <div className="space-y-3.5 animate-pulse" aria-label="Loading vacancy details">
      {/* KPI strip */}
      <div className="rounded-lg border border-border-subtle bg-surface-base p-3 shadow-2xs">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:divide-x divide-border-subtle">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex flex-col items-center gap-1.5 px-1">
              <div className="h-2.5 w-12 rounded bg-surface-muted" />
              <div className="h-4 w-9 rounded bg-surface-muted" />
            </div>
          ))}
        </div>
      </div>

      {/* Segmented tab bar */}
      <div className="grid grid-cols-4 gap-1.5 rounded-lg border border-border-subtle bg-surface-base p-1 shadow-2xs">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-8 rounded-md bg-surface-muted" />
        ))}
      </div>

      {/* Tab content card */}
      <div className="space-y-2.5 rounded-lg border border-border-subtle bg-surface-base p-3.5 shadow-2xs">
        <div className="h-5 w-40 rounded bg-surface-muted" />
        <div className="h-16 rounded-md bg-surface-muted" />
        <div className="h-16 rounded-md bg-surface-muted" />
      </div>
    </div>
  );
}

function AccessDeniedState() {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-center">
      <div className="rounded-full bg-surface-muted p-3 text-text-muted shadow-xs border border-border-default">
        <ShieldAlert className="h-8 w-8" />
      </div>
      <h4 className="mt-4 text-sm font-semibold text-text-primary">Access Denied</h4>
      <p className="mt-1 text-xs text-text-muted max-w-xs">
        You do not have permission to view this vacancy record. Access is restricted to your assigned scope.
      </p>
    </div>
  );
}

function NotFoundState() {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-center">
      <div className="rounded-full bg-surface-muted p-3 text-text-muted border border-border-default shadow-xs">
        <AlertCircle className="h-8 w-8" />
      </div>
      <h4 className="mt-4 text-sm font-semibold text-text-primary">Record Not Found</h4>
      <p className="mt-1 text-xs text-text-muted max-w-xs">
        The selected vacancy could not be located on the server. It may have been recently removed or closed.
      </p>
    </div>
  );
}

type ErrorStateProps = {
  errorMsg: string;
  onRetry: () => void;
};

function ErrorState({ errorMsg, onRetry }: ErrorStateProps) {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-center">
      <div className="rounded-full bg-surface-muted p-3 text-text-muted border border-border-default shadow-xs">
        <AlertCircle className="h-8 w-8" />
      </div>
      <h4 className="mt-4 text-sm font-semibold text-text-primary">Unable to Load Details</h4>
      <p className="mt-1 text-xs text-text-muted max-w-xs">
        {errorMsg}
      </p>
      <button
        className="mt-4 inline-flex items-center gap-1.5 rounded-md border border-border-default bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary shadow-xs hover:bg-surface-hover hover:text-text-primary transition cursor-pointer"
        onClick={onRetry}
        type="button"
      >
        <RefreshCw className="h-3 w-3" />
        Retry
      </button>
    </div>
  );
}
