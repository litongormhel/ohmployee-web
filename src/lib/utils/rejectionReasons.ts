export const ACCOUNT_ARCHIVE_REJECTION_REASONS = [
  "Account still active",
  "Outstanding balance or billing issue",
  "Incorrect account details",
  "Duplicate archive request",
] as const;

export const ACCOUNT_SIGNUP_REJECTION_REASONS = [
  "Duplicate registration attempt",
  "Unverified employee identity",
  "Invalid phone number format",
  "Unauthorized external registration",
  "Other / Role mismatch",
] as const;

export const APPLICANT_MOVEMENT_REJECTION_REASONS = [
  "Slot no longer available",
  "Applicant withdrew or declined",
  "Store requirement changed",
  "Duplicate movement request",
  "Policy or eligibility issue",
] as const;

export const COVERAGE_REJECTION_REASONS = [
  "Invalid or incomplete roving cluster",
  "Store allocation conflict",
  "Schedule or date conflict",
  "ADR-003 or policy issue",
  "Duplicate coverage request",
] as const;

export const DEACTIVATION_REJECTION_REASONS = [
  "Incomplete clearance",
  "Store endorsement pending",
  "Pending accountabilities or assets",
  "Employee withdrew resignation",
  "Duplicate deactivation request",
] as const;

export const HEADCOUNT_REJECTION_REASONS = [
  "HC quota already reached",
  "Invalid position or VCode",
  "Duplicate headcount request",
  "Store or account mismatch",
  "Insufficient justification",
] as const;

export const HR_EMPLOC_DELETION_REJECTION_REASONS = [
  "Incorrect employee or location record",
  "Active assignment — transfer required first",
  "Duplicate deletion request",
  "Pending documents or clearance",
  "Unauthorized request",
] as const;

export const NEW_STORE_REJECTION_REASONS = [
  "Duplicate or existing store",
  "Invalid store details or location",
  "Incomplete requirements",
  "Account or group mismatch",
  "VCode policy conflict",
] as const;

export const POSITION_REQUEST_REJECTION_REASONS = [
  "Duplicate or existing position",
  "Position not standardized",
  "Not aligned with store need",
  "Incomplete justification",
] as const;

export const RELIEVER_REJECTION_REASONS = [
  "Reliever unavailable or already assigned",
  "Target store no longer needs coverage",
  "Date conflict",
  "Ineligible reliever or pool policy",
  "Duplicate endorsement",
] as const;

export const ROLLBACK_REJECTION_REASONS = [
  "Rollback not needed or invalid",
  "Batch already superseded",
  "Wrong batch or scope",
  "Audit or policy issue",
] as const;

export const VACANCY_CLOSURE_REJECTION_REASONS = [
  "Vacancy still needed",
  "Slot already filled or closed",
  "VCode or store mismatch",
  "Duplicate closure request",
  "Incomplete justification",
] as const;

export const IMPORT_BATCH_REJECTION_REASONS = [
  "Invalid or incorrect file",
  "Wrong group or account",
  "VCodes do not match records",
  "Too many data errors",
  "Unauthorized submission",
  "Duplicate import batch",
] as const;
