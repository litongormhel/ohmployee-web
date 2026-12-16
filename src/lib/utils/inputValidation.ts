/**
 * Global form input validation & sanitization utilities.
 *
 * Policy (Smart Global Allowlist):
 * - Person Name fields (`data-input-validation="name"`):
 *   Letters (A-Z, a-z, Ñ/ñ & Latin accents), spaces, hyphen (-), period (.), apostrophe (').
 *   Optionally allows "N/A" when `allowNA` is true (e.g., Middle Name).
 * - Standard text fields (`<input type="text">` and `<textarea>`):
 *   Letters, numbers, Ñ/ñ, spaces, and basic punctuation: . , ' ( ) / -
 * - Exempt fields:
 *   password, email, url, search, number, date, time, datetime-local, month, week,
 *   file, hidden, checkbox, radio, range, color, submit, button, reset,
 *   or any element with `data-allow-special-chars="true"` (or inside such a container).
 */

export const PERSON_NAME_ALLOWED_REGEX = /^[A-Za-z\u00C0-\u00FF\s.'-]+$/;
export const PERSON_NAME_DISALLOWED_REGEX = /[^A-Za-z\u00C0-\u00FF\s.'-]/g;

export const STANDARD_TEXT_ALLOWED_REGEX = /^[A-Za-z0-9\u00C0-\u00FF\s.,'()/-]+$/;
export const STANDARD_TEXT_DISALLOWED_REGEX = /[^A-Za-z0-9\u00C0-\u00FF\s.,'()/-]/g;

export const PERSON_NAME_ERROR_MESSAGE =
  "Special characters and numbers are not allowed in names.";

export const STANDARD_TEXT_ERROR_MESSAGE =
  "Special characters are not allowed in this field.";

export const EXEMPT_INPUT_TYPES = new Set([
  "password",
  "email",
  "url",
  "search",
  "number",
  "date",
  "time",
  "datetime-local",
  "month",
  "week",
  "file",
  "hidden",
  "checkbox",
  "radio",
  "range",
  "color",
  "submit",
  "button",
  "reset",
  "tel",
]);

export interface NameValidationOptions {
  allowNA?: boolean;
}

function isNAPlaceholder(value: string): boolean {
  const normalized = value.trim().toUpperCase();
  return normalized === "N/A" || normalized === "NA" || normalized === "NONE";
}

export function isValidPersonName(
  value: string,
  options: NameValidationOptions = {}
): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (options.allowNA && isNAPlaceholder(trimmed)) return true;
  return PERSON_NAME_ALLOWED_REGEX.test(trimmed);
}

export function hasDisallowedPersonNameChars(
  value: string,
  options: NameValidationOptions = {}
): boolean {
  if (!value) return false;
  if (options.allowNA && isNAPlaceholder(value)) return false;
  return !PERSON_NAME_ALLOWED_REGEX.test(value);
}

export function sanitizePersonName(
  value: string,
  options: NameValidationOptions = {}
): string {
  if (!value) return value;
  if (options.allowNA && isNAPlaceholder(value)) return value;
  return value.replace(PERSON_NAME_DISALLOWED_REGEX, "");
}

export function hasDisallowedStandardChars(value: string): boolean {
  if (!value) return false;
  return !STANDARD_TEXT_ALLOWED_REGEX.test(value);
}

export function sanitizeStandardText(value: string): string {
  if (!value) return value;
  return value.replace(STANDARD_TEXT_DISALLOWED_REGEX, "");
}

export function isExemptInputElement(
  el: HTMLElement | null | undefined
): boolean {
  if (!el) return true;
  if (
    el.dataset.allowSpecialChars === "true" ||
    el.closest('[data-allow-special-chars="true"]') !== null
  ) {
    return true;
  }
  if (el.tagName === "INPUT") {
    const inputType = ((el as HTMLInputElement).type || "text").toLowerCase();
    return EXEMPT_INPUT_TYPES.has(inputType);
  }
  if (el.tagName === "TEXTAREA") {
    return false;
  }
  return true;
}

export function getInputValidationMode(
  el: HTMLElement | null | undefined
): "exempt" | "name" | "name-na" | "standard" {
  if (!el || isExemptInputElement(el)) return "exempt";
  const mode = el.dataset.inputValidation;
  if (mode === "name") return "name";
  if (mode === "name-na") return "name-na";
  return "standard";
}
