"use client";

import { useState, useId, useMemo } from "react";
import { AlertCircle, CheckCircle, Loader2, UserPlus } from "lucide-react";
import { useEndorseApplicant, useVacancyRequirements, type VacancyRequirementItem } from "@/lib/queries/vacancy";
import { useCurrentUser } from "@/lib/auth";
import { Modal } from "@/components/shared/Modal";
import { RequiredAsterisk } from "@/components/shared/RequiredAsterisk";
import { formatPosition } from "@/lib/utils/displayText";
import { isValidPersonName, PERSON_NAME_ERROR_MESSAGE } from "@/lib/utils/inputValidation";

export interface VacancyContextSummary {
  vcode: string;
  positionTitle?: string | null;
  storeName?: string | null;
  accountName?: string | null;
  groupName?: string | null;
  hrcoName?: string | null;
  vacancyId?: string | null;
  requirements?: VacancyRequirementItem[];
}

export interface AddApplicantModalProps {
  isOpen: boolean;
  onClose: () => void;
  vacancy: VacancyContextSummary | null;
  onSuccess?: (candidateName: string) => void;
}

export function AddApplicantModal({
  isOpen,
  onClose,
  vacancy,
  onSuccess,
}: AddApplicantModalProps) {
  if (!isOpen || !vacancy) return null;

  return (
    <AddApplicantModalContent
      isOpen={isOpen}
      vacancy={vacancy}
      onClose={onClose}
      onSuccess={onSuccess}
    />
  );
}

export const EndorseApplicantModal = AddApplicantModal;
export type EndorseApplicantModalProps = AddApplicantModalProps;

function AddApplicantModalContent({
  isOpen,
  vacancy,
  onClose,
  onSuccess,
}: {
  isOpen: boolean;
  vacancy: VacancyContextSummary;
  onClose: () => void;
  onSuccess?: (candidateName: string) => void;
}) {
  const firstNameId = useId();
  const middleNameId = useId();
  const lastNameId = useId();
  const suffixId = useId();
  const contactNumberId = useId();
  const targetOnboardDateId = useId();
  const hrcoRemarksId = useId();

  const currentUser = useCurrentUser();
  const endorseMutation = useEndorseApplicant();

  // Requirements resolution for multi-position stores (ADR-001/002)
  const { data: fetchedRequirements, isLoading: isLoadingRequirements } = useVacancyRequirements(
    vacancy.requirements && vacancy.requirements.length > 0 ? null : (vacancy.vacancyId || vacancy.vcode),
    isOpen,
  );

  const requirements = useMemo(() => {
    return (vacancy.requirements && vacancy.requirements.length > 0)
      ? vacancy.requirements
      : (fetchedRequirements || []);
  }, [vacancy.requirements, fetchedRequirements]);

  const [userSelectedRequirementId, setUserSelectedRequirementId] = useState<string | null>(null);

  // Derive effective requirement without triggering setState inside useEffect
  const effectiveRequirementId = useMemo(() => {
    if (userSelectedRequirementId) {
      const selectedReq = requirements.find((r) => r.id === userSelectedRequirementId);
      if (selectedReq) {
        const pipe = selectedReq.pipelineCount ?? 0;
        const avail = Math.max(0, selectedReq.hcNeeded - selectedReq.hcFilled - pipe);
        if (avail > 0) return userSelectedRequirementId;
      }
    }
    if (requirements.length === 1) {
      const single = requirements[0];
      const pipe = single.pipelineCount ?? 0;
      const avail = Math.max(0, single.hcNeeded - single.hcFilled - pipe);
      return avail > 0 ? single.id : null;
    }
    if (requirements.length > 1) {
      const nonFull = requirements.filter((r) => {
        const pipe = r.pipelineCount ?? 0;
        const avail = Math.max(0, r.hcNeeded - r.hcFilled - pipe);
        return avail > 0;
      });
      if (nonFull.length === 1) return nonFull[0].id;
    }
    return null;
  }, [userSelectedRequirementId, requirements]);

  const isAllRequirementsFull = useMemo(() => {
    if (!requirements || requirements.length === 0) return false;
    return requirements.every((r) => {
      const pipe = r.pipelineCount ?? 0;
      const avail = Math.max(0, r.hcNeeded - r.hcFilled - pipe);
      return avail <= 0;
    });
  }, [requirements]);

  // Form State initialized fresh on mount
  const [firstName, setFirstName] = useState("");
  const [middleName, setMiddleName] = useState("");
  const [lastName, setLastName] = useState("");
  const [suffix, setSuffix] = useState("");
  const [contactNumber, setContactNumber] = useState("");
  const [targetOnboardDate, setTargetOnboardDate] = useState("");
  const [hrcoRemarks, setHrcoRemarks] = useState("");

  const [formError, setFormError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<{
    firstName?: boolean;
    middleName?: boolean;
    lastName?: boolean;
    contactNumber?: boolean;
  }>({});

  // Validation
  const trimmedFirstName = firstName.trim();
  const trimmedMiddleName = middleName.trim();
  const trimmedLastName = lastName.trim();
  const digitsOnlyContact = contactNumber.replace(/[^0-9]/g, "");

  // Normalize for validation check: must either be 10 digits starting with 9 or 11 digits starting with 09
  const normalizedContact =
    digitsOnlyContact.length === 10 && digitsOnlyContact.startsWith("9")
      ? `0${digitsOnlyContact}`
      : digitsOnlyContact;

  const isContactValid =
    normalizedContact.length === 11 && normalizedContact.startsWith("09");

  const isFirstNameValid = isValidPersonName(trimmedFirstName);
  const isMiddleNameValid = isValidPersonName(trimmedMiddleName, { allowNA: true });
  const isLastNameValid = isValidPersonName(trimmedLastName);

  const isFormValid =
    isFirstNameValid &&
    isMiddleNameValid &&
    isLastNameValid &&
    isContactValid &&
    !isAllRequirementsFull &&
    (!requirements || requirements.length === 0 || !!effectiveRequirementId) &&
    !endorseMutation.isPending;

  const handleContactChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Keep numeric characters only
    const val = e.target.value.replace(/[^0-9]/g, "");
    if (val.length <= 11) {
      setContactNumber(val);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    setFormError(null);

    if (!trimmedFirstName) {
      setFormError("First name is required.");
      return;
    }
    if (!isFirstNameValid) {
      setFormError(`First name: ${PERSON_NAME_ERROR_MESSAGE}`);
      return;
    }
    if (!trimmedMiddleName) {
      setFormError("Middle name is required.");
      return;
    }
    if (!isMiddleNameValid) {
      setFormError(`Middle name: ${PERSON_NAME_ERROR_MESSAGE}`);
      return;
    }
    if (!trimmedLastName) {
      setFormError("Last name is required.");
      return;
    }
    if (!isLastNameValid) {
      setFormError(`Last name: ${PERSON_NAME_ERROR_MESSAGE}`);
      return;
    }
    if (!isContactValid) {
      setFormError(
        "Contact number must be an 11-digit mobile number starting with 09 (e.g., 09171234567)."
      );
      return;
    }

    if (requirements.length > 0) {
      if (!effectiveRequirementId) {
        setFormError(
          isAllRequirementsFull
            ? "All position requirements are filled. Candidate endorsement is blocked until an active applicant backs out."
            : "Please select which position requirement this candidate fills."
        );
        return;
      }
      const chosen = requirements.find((r) => r.id === effectiveRequirementId);
      if (chosen) {
        const pipe = chosen.pipelineCount ?? 0;
        const avail = Math.max(0, chosen.hcNeeded - chosen.hcFilled - pipe);
        if (avail <= 0) {
          setFormError(`Position "${chosen.positionName}" is already full (0 available slots). Cannot add another applicant unless an active applicant backs out.`);
          return;
        }
      }
    }

    endorseMutation.mutate(
      {
        vcode: vacancy.vcode,
        vacancyRequirementId: effectiveRequirementId || undefined,
        firstName: trimmedFirstName,
        middleName: trimmedMiddleName,
        lastName: trimmedLastName,
        suffix: suffix || null,
        contactNumber: normalizedContact,
        targetOnboardDate: targetOnboardDate || null,
        recruiterName: currentUser?.displayName || null,
        recruiterId: currentUser?.profileId || null,
        hrcoRemarks: hrcoRemarks.trim() || null,
      },
      {
        onSuccess: (result) => {
          onSuccess?.(result.fullName);
          onClose();
        },
        onError: (err) => {
          setFormError(err.message || "Failed to endorse candidate into vacancy.");
        },
      }
    );
  };

  const accountGroupText =
    vacancy.accountName && vacancy.groupName
      ? `${vacancy.accountName} (${vacancy.groupName})`
      : vacancy.accountName ||
        (vacancy.groupName ? `(${vacancy.groupName})` : "—");

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Add / Endorse Applicant"
      subtitle="Endorse candidate into active requisition and transition to Pipeline"
      icon={UserPlus}
      maxWidthClass="max-w-xl"
      disableBackdropClick={true}
      isSubmitting={endorseMutation.isPending}
      isDirty={Boolean(firstName || middleName || lastName || contactNumber || targetOnboardDate || hrcoRemarks)}
    >
      <form
        onSubmit={handleSubmit}
        className="flex flex-col space-y-4 text-xs"
      >
          {/* Target Requisition Context Header Strip */}
          <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg border border-border-subtle bg-surface-subtle text-xs">
            <span className="font-bold text-text-primary bg-surface-base px-2 py-0.5 rounded border border-border-subtle shadow-2xs">
              {vacancy.vcode}
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-text-secondary">
              <span className="font-semibold text-text-primary">
                {requirements.length > 1
                  ? `Multi-Position (${requirements.length} Positions)`
                  : requirements.length === 1
                  ? formatPosition(requirements[0].positionName)
                  : formatPosition(vacancy.positionTitle || "General Staff")}
              </span>
              <span className="text-text-muted">•</span>
              <span>{vacancy.storeName || "—"}</span>
              <span className="text-text-muted">•</span>
              <span>{accountGroupText}</span>
            </div>
          </div>

          {/* Full-Capacity Warning (Single- or Multi-Position) */}
          {!isLoadingRequirements && requirements.length > 0 && isAllRequirementsFull && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-xs">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
              <span>All position requirements are currently filled (0 available slots). No additional applicant can be added unless an active candidate backs out.</span>
            </div>
          )}

          {/* Multi-Position Requirement Selector */}
          {isLoadingRequirements && requirements.length === 0 ? (
            <div className="flex items-center gap-2 p-3 rounded-lg border border-border-subtle bg-surface-subtle text-xs text-text-secondary">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-brand-600" />
              <span>Checking position requirements...</span>
            </div>
          ) : requirements.length > 1 ? (
            <div className="space-y-2 p-3 rounded-lg border border-border-default bg-surface-subtle">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-text-primary flex items-center gap-1.5">
                  <span>Select Position Requirement</span>
                  <RequiredAsterisk />
                </span>
                <span className="text-[11px] text-text-muted">
                  Choose the position this applicant fills
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {requirements.map((req) => {
                  const pipeCount = req.pipelineCount ?? 0;
                  const available = Math.max(0, req.hcNeeded - req.hcFilled - pipeCount);
                  const isFull = available <= 0;
                  const isSelected = effectiveRequirementId === req.id;
                  return (
                    <button
                      key={req.id}
                      type="button"
                      disabled={isFull}
                      onClick={() => {
                        setUserSelectedRequirementId(req.id);
                        setFormError(null);
                      }}
                      className={`flex flex-col p-2.5 rounded-md border text-left transition-all ${
                        isSelected
                          ? "border-brand-500 bg-brand-50/70 dark:bg-brand-950/40 ring-1 ring-brand-500 shadow-2xs"
                          : isFull
                          ? "opacity-60 bg-surface-muted border-border-subtle cursor-not-allowed"
                          : "border-border-subtle bg-surface-base hover:border-border-default hover:bg-surface-subtle"
                      }`}
                    >
                      <div className="flex items-center justify-between w-full">
                        <span
                          className={`text-xs font-bold truncate ${
                            isSelected
                              ? "text-brand-700 dark:text-brand-300"
                              : isFull
                              ? "text-text-muted line-through"
                              : "text-text-primary"
                          }`}
                        >
                          {formatPosition(req.positionName)}
                        </span>
                        {isFull ? (
                          <span className="text-[10px] font-semibold text-danger-text bg-danger-bg px-1.5 py-0.5 rounded border border-danger-border shrink-0">
                            Full
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-brand-700 bg-brand-50 border border-brand-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700 px-1.5 py-0.5 rounded shrink-0">
                            {available} {available === 1 ? "Slot" : "Slots"}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11px] text-text-secondary">
                        <span>Hired: <strong>{req.hcFilled}/{req.hcNeeded}</strong></span>
                        <span className="text-text-muted">•</span>
                        <span>Pipe: <strong>{pipeCount}</strong></span>
                        <span className="text-text-muted">•</span>
                        <span>Avail: <strong>{available}</strong></span>
                      </div>
                    </button>
                  );
                })}
              </div>
              {submitted && !effectiveRequirementId && (
                <p className="text-[11px] font-medium text-danger-text">
                  Please select a position requirement for this candidate.
                </p>
              )}
            </div>
          ) : null}

          {/* Candidate Form Fields */}
          <div className="space-y-3.5">
            <h3 className="text-xs font-semibold text-text-muted">
              Candidate information
            </h3>

            {/* 4-Column Name Row: First Name *, Middle Name *, Last Name *, Suffix (Optional) */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
              <div className="sm:col-span-4">
                <label
                  htmlFor={firstNameId}
                  className="block text-xs font-medium text-text-primary mb-1"
                >
                  First Name <RequiredAsterisk />
                </label>
                <input
                  id={firstNameId}
                  type="text"
                  data-input-validation="name"
                  required
                  value={firstName}
                  onBlur={() =>
                    setTouched((prev) => ({ ...prev, firstName: true }))
                  }
                  onChange={(e) => setFirstName(e.target.value)}
                  placeholder="e.g. Juan"
                  className={`w-full h-9 rounded-md border bg-surface-base px-3 text-xs text-text-primary outline-none placeholder:text-text-muted focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors ${
                    (submitted || touched.firstName) && !isFirstNameValid
                      ? "border-border-strong focus:border-brand-500"
                      : "border-border-subtle"
                  }`}
                />
                {(submitted || touched.firstName) && !isFirstNameValid && (
                  <p className="mt-1 text-[11px] text-danger-text">
                    {!trimmedFirstName ? "First name is required." : PERSON_NAME_ERROR_MESSAGE}
                  </p>
                )}
              </div>

              <div className="sm:col-span-3">
                <label
                  htmlFor={middleNameId}
                  className="block text-xs font-medium text-text-primary mb-1"
                >
                  Middle Name <RequiredAsterisk />
                </label>
                <input
                  id={middleNameId}
                  type="text"
                  data-input-validation="name-na"
                  required
                  value={middleName}
                  onBlur={() =>
                    setTouched((prev) => ({ ...prev, middleName: true }))
                  }
                  onChange={(e) => setMiddleName(e.target.value)}
                  placeholder="e.g. Santos"
                  className={`w-full h-9 rounded-md border bg-surface-base px-3 text-xs text-text-primary outline-none placeholder:text-text-muted focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors ${
                    (submitted || touched.middleName) && !isMiddleNameValid
                      ? "border-danger-border focus:border-danger-text"
                      : "border-border-subtle"
                  }`}
                />
                {(submitted || touched.middleName) && !isMiddleNameValid && (
                  <p className="mt-1 text-[11px] text-danger-text">
                    {!trimmedMiddleName ? "Middle name is required." : PERSON_NAME_ERROR_MESSAGE}
                  </p>
                )}
              </div>

              <div className="sm:col-span-3">
                <label
                  htmlFor={lastNameId}
                  className="block text-xs font-medium text-text-primary mb-1"
                >
                  Last Name <RequiredAsterisk />
                </label>
                <input
                  id={lastNameId}
                  type="text"
                  data-input-validation="name"
                  required
                  value={lastName}
                  onBlur={() =>
                    setTouched((prev) => ({ ...prev, lastName: true }))
                  }
                  onChange={(e) => setLastName(e.target.value)}
                  placeholder="e.g. Dela Cruz"
                  className={`w-full h-9 rounded-md border bg-surface-base px-3 text-xs text-text-primary outline-none placeholder:text-text-muted focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors ${
                    (submitted || touched.lastName) && !isLastNameValid
                      ? "border-danger-border focus:border-danger-text"
                      : "border-border-subtle"
                  }`}
                />
                {(submitted || touched.lastName) && !isLastNameValid && (
                  <p className="mt-1 text-[11px] text-danger-text">
                    {!trimmedLastName ? "Last name is required." : PERSON_NAME_ERROR_MESSAGE}
                  </p>
                )}
              </div>

              <div className="sm:col-span-2">
                <label
                  htmlFor={suffixId}
                  className="block text-xs font-medium text-text-primary mb-1"
                >
                  Suffix
                </label>
                <select
                  id={suffixId}
                  value={suffix}
                  onChange={(e) => setSuffix(e.target.value)}
                  className="w-full h-9 rounded-md border border-border-subtle bg-surface-base px-2 text-xs text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors"
                >
                  <option value="">None</option>
                  <option value="JR">JR</option>
                  <option value="SR">SR</option>
                  <option value="II">II</option>
                  <option value="III">III</option>
                  <option value="IV">IV</option>
                  <option value="V">V</option>
                </select>
              </div>
            </div>

            {/* Contact & Onboard Row */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor={contactNumberId}
                    className="block text-xs font-medium text-text-primary"
                  >
                    11-Digit Contact Number <RequiredAsterisk />
                  </label>
                  <span
                    className={`text-[10px] ${
                      isContactValid
                        ? "text-text-primary font-semibold"
                        : "text-text-muted"
                    }`}
                  >
                    {digitsOnlyContact.length}/11 digits
                  </span>
                </div>
                <input
                  id={contactNumberId}
                  type="tel"
                  required
                  value={contactNumber}
                  onBlur={() =>
                    setTouched((prev) => ({ ...prev, contactNumber: true }))
                  }
                  onChange={handleContactChange}
                  placeholder="09XXXXXXXXX"
                  className={`w-full h-9 rounded-md border bg-surface-base px-3 text-xs outline-none placeholder:text-text-muted transition-colors ${
                    (submitted ||
                      touched.contactNumber ||
                      contactNumber.length > 0) &&
                    !isContactValid
                      ? "border-border-strong bg-surface-muted/30 text-text-primary focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                      : "border-border-subtle text-text-primary focus:border-brand-500 focus:ring-1 focus:ring-brand-500"
                  }`}
                />
                {(submitted ||
                  touched.contactNumber ||
                  contactNumber.length > 0) &&
                  !isContactValid && (
                    <p className="mt-1 text-[11px] text-danger-text">
                      Must be 11 digits starting with 09 (e.g. 09171234567)
                    </p>
                  )}
              </div>

              <div>
                <label
                  htmlFor={targetOnboardDateId}
                  className="block text-xs font-medium text-text-primary mb-1"
                >
                  Target Onboard Date
                </label>
                <input
                  id={targetOnboardDateId}
                  type="date"
                  value={targetOnboardDate}
                  onChange={(e) => setTargetOnboardDate(e.target.value)}
                  className="w-full h-9 rounded-md border border-border-subtle bg-surface-base px-3 text-xs text-text-primary outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors"
                />
              </div>
            </div>

            {/* HRCO Remarks / Notes */}
            <div>
              <label
                htmlFor={hrcoRemarksId}
                className="block text-xs font-medium text-text-primary mb-1"
              >
                HRCO Remarks / Notes{" "}
                <span className="text-text-muted font-normal">(optional)</span>
              </label>
              <textarea
                id={hrcoRemarksId}
                rows={2}
                value={hrcoRemarks}
                onChange={(e) => setHrcoRemarks(e.target.value)}
                placeholder="Candidate background, endorsements, interview findings, or operational notes..."
                className="w-full rounded-md border border-border-subtle bg-surface-base p-2.5 text-xs text-text-primary outline-none placeholder:text-text-muted focus:border-brand-500 focus:ring-1 focus:ring-brand-500 transition-colors"
              />
            </div>
          </div>

          {/* Form Error Message */}
          {formError && (
            <div className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-bg p-2.5 text-xs text-danger-text">
              <AlertCircle className="h-4 w-4 shrink-0 text-danger-text mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          {/* Modal Footer Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-4 mt-auto">
            {/* Endorser Metadata Indicator */}
            <div className="flex items-center gap-1.5 text-xs text-text-secondary">
              <span className="text-text-muted">Endorsed by:</span>
              <span className="inline-flex items-center gap-1 rounded bg-surface-muted px-2 py-0.5 text-xs font-medium text-text-primary border border-border-subtle">
                {currentUser?.displayName || "Current User"}
              </span>
            </div>

            {/* Actions */}
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                disabled={endorseMutation.isPending}
                className="h-9 rounded-md border border-border-subtle bg-surface-base px-3.5 text-xs font-medium text-text-secondary hover:bg-surface-hover hover:text-text-primary transition-colors disabled:opacity-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!isFormValid}
                className="inline-flex h-9 items-center gap-1.5 rounded-md bg-brand-500 px-4 text-xs font-semibold text-white shadow-xs hover:bg-brand-600 disabled:bg-surface-muted disabled:text-text-secondary disabled:border disabled:border-border-default disabled:shadow-none disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {endorseMutation.isPending ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Endorsing...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle className="h-3.5 w-3.5" />
                    <span>Endorse Candidate</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
    </Modal>
  );
}
