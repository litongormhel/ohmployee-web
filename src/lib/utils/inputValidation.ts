/**
 * Global form input validation, sanitization & data-hygiene utilities.
 *
 * Implements all 7 global rules (Web <-> Mobile parity with `lib/core/utils/input_validation.dart`):
 * 0. Smart Special-Character Allowlist (names vs standard text vs exempt)
 * 1. Invisible Unicode & Emoji Stripper
 * 2. Auto-Trim & Collapse Extra Spaces (on blur)
 * 3. PH Mobile Number Auto-Normalizer (+63 / 639 / 9... -> 09XXXXXXXXX)
 * 4. Global Max-Length Ceilings (name: 80, code: 40, input: 120, textarea: 1000)
 * 5. Double-Submit Prevention (enforced in GlobalInputSanitizer)
 * 6. Unsaved Changes Tab-Close Guard (enforced in GlobalInputSanitizer)
 * 7. Casing Normalization on Blur (Title Case for names, UPPERCASE for codes)
 */

export const PERSON_NAME_ALLOWED_REGEX = /^[A-Za-z\u00C0-\u00FF\s.'-]+$/;
export const PERSON_NAME_DISALLOWED_REGEX = /[^A-Za-z\u00C0-\u00FF\s.'-]/g;

export const STANDARD_TEXT_ALLOWED_REGEX = /^[A-Za-z0-9\u00C0-\u00FF\s.,'()/-]+$/;
export const STANDARD_TEXT_DISALLOWED_REGEX = /[^A-Za-z0-9\u00C0-\u00FF\s.,'()/-]/g;

export const CODE_DISALLOWED_REGEX = /[^A-Za-z0-9_-]/g;

// Strips emojis, variation selectors, keycaps, zero-width & bidi control chars, and C0/C1 controls (except \n, \r, \t)
const INVISIBLE_AND_EMOJI_REGEX =
  /[\p{Extended_Pictographic}\uFE0E\uFE0F\u20E3\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;

export const PERSON_NAME_ERROR_MESSAGE =
  "Special characters and numbers are not allowed in names.";

export const STANDARD_TEXT_ERROR_MESSAGE =
  "Special characters are not allowed in this field.";

export const MAX_LENGTH_ERROR_MESSAGE =
  "Maximum character limit reached for this field.";

export const DEFAULT_MAX_LENGTHS = {
  name: 80,
  "name-na": 80,
  code: 40,
  "ph-mobile": 11,
  input: 120,
  textarea: 1000,
} as const;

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
]);

export type InputValidationMode =
  | "exempt"
  | "name"
  | "name-na"
  | "code"
  | "ph-mobile"
  | "standard";

export interface NameValidationOptions {
  allowNA?: boolean;
}

const ROMAN_NUMERALS = new Set(["II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"]);

function isNAPlaceholder(value: string): boolean {
  const normalized = value.trim().toUpperCase();
  return normalized === "N/A" || normalized === "NA" || normalized === "NONE";
}

/** Rule #1: Strip emojis, zero-width spaces, bidi markers, and control characters. */
export function stripInvisibleAndEmoji(value: string): string {
  if (!value) return value;
  return value.replace(INVISIBLE_AND_EMOJI_REGEX, "");
}

/** Rule #2: Trim leading/trailing whitespace and collapse repeated spaces. */
export function normalizeWhitespace(
  value: string,
  options: { multiline?: boolean } = {}
): string {
  if (!value) return value;
  if (options.multiline) {
    return value
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .map((line) => line.replace(/[ \t]+/g, " ").trim())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }
  return value.replace(/\s+/g, " ").trim();
}

/**
 * Rule #3: Normalize pasted/entered Philippine mobile numbers to clean 11-digit `09XXXXXXXXX`.
 * Handles `+63 917 123 4567`, `63917-123-4567`, `(0917) 123 4567`, `9171234567`.
 */
export function normalizePhMobile(value: string): string {
  if (!value) return value;
  const cleaned = stripInvisibleAndEmoji(value);
  let digits = cleaned.replace(/[^0-9]/g, "");

  if (digits.startsWith("639") && digits.length >= 12) {
    digits = `0${digits.slice(2, 12)}`;
  } else if (digits.startsWith("00639") && digits.length >= 14) {
    digits = `0${digits.slice(4, 14)}`;
  } else if (digits.length === 10 && digits.startsWith("9")) {
    digits = `0${digits}`;
  }

  return digits.slice(0, DEFAULT_MAX_LENGTHS["ph-mobile"]);
}

/** Rule #7a: Smart Title Case for person names (preserves N/A, Jr., Sr., Roman numerals, O'Connor, hyphens). */
export function normalizePersonNameCase(
  value: string,
  options: NameValidationOptions = {}
): string {
  const collapsed = normalizeWhitespace(stripInvisibleAndEmoji(value));
  if (!collapsed) return "";

  if (options.allowNA && isNAPlaceholder(collapsed)) {
    const upper = collapsed.toUpperCase();
    return upper === "N/A" ? "N/A" : upper;
  }

  const formatSegment = (segment: string): string => {
    if (!segment) return segment;
    const upper = segment.toUpperCase();
    if (ROMAN_NUMERALS.has(upper)) return upper;
    if (upper === "JR." || upper === "JR") return segment.endsWith(".") ? "Jr." : "Jr";
    if (upper === "SR." || upper === "SR") return segment.endsWith(".") ? "Sr." : "Sr";

    const lower = segment.toLowerCase();
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  };

  return collapsed
    .split(" ")
    .map((word) =>
      word
        .split("-")
        .map((hyphenPart) =>
          hyphenPart
            .split("'")
            .map((aposPart) => formatSegment(aposPart))
            .join("'")
        )
        .join("-")
    )
    .join(" ");
}

/** Rule #7b: Auto-uppercase code values (VCodes, Emploc#, CG codes). */
export function normalizeCodeCase(value: string): string {
  if (!value) return value;
  return stripInvisibleAndEmoji(value).trim().toUpperCase();
}

/** Global Location Display Rule: Proper/Title Case for city, province, and area names. */
export function formatLocationCase(value: string | null | undefined): string {
  if (!value) return "";
  return normalizePersonNameCase(value);
}

export function isValidPersonName(
  value: string,
  options: NameValidationOptions = {}
): boolean {
  const trimmed = stripInvisibleAndEmoji(value).trim();
  if (!trimmed) return false;
  if (options.allowNA && isNAPlaceholder(trimmed)) return true;
  return PERSON_NAME_ALLOWED_REGEX.test(trimmed);
}

export function hasDisallowedPersonNameChars(
  value: string,
  options: NameValidationOptions = {}
): boolean {
  if (!value) return false;
  const stripped = stripInvisibleAndEmoji(value);
  if (stripped !== value) return true;
  if (options.allowNA && isNAPlaceholder(value)) return false;
  return !PERSON_NAME_ALLOWED_REGEX.test(value);
}

export function sanitizePersonName(
  value: string,
  options: NameValidationOptions = {}
): string {
  if (!value) return value;
  const stripped = stripInvisibleAndEmoji(value);
  if (options.allowNA && isNAPlaceholder(stripped)) return stripped;
  return stripped.replace(PERSON_NAME_DISALLOWED_REGEX, "");
}

export function hasDisallowedStandardChars(value: string): boolean {
  if (!value) return false;
  const stripped = stripInvisibleAndEmoji(value);
  if (stripped !== value) return true;
  return !STANDARD_TEXT_ALLOWED_REGEX.test(value);
}

export function sanitizeStandardText(value: string): string {
  if (!value) return value;
  return stripInvisibleAndEmoji(value).replace(STANDARD_TEXT_DISALLOWED_REGEX, "");
}

export function sanitizeCodeText(value: string): string {
  if (!value) return value;
  return stripInvisibleAndEmoji(value).replace(CODE_DISALLOWED_REGEX, "").toUpperCase();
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
): InputValidationMode {
  if (!el || isExemptInputElement(el)) return "exempt";

  const explicit = el.dataset.inputValidation;
  if (
    explicit === "name" ||
    explicit === "name-na" ||
    explicit === "code" ||
    explicit === "ph-mobile"
  ) {
    return explicit;
  }

  if (el.tagName === "INPUT") {
    const inputEl = el as HTMLInputElement;
    const inputType = (inputEl.type || "text").toLowerCase();
    if (inputType === "tel") return "ph-mobile";
  }

  return "standard";
}

/** Rule #4: Resolve effective max length (honors explicit HTML maxLength when set). */
export function getEffectiveMaxLength(
  el: HTMLInputElement | HTMLTextAreaElement,
  mode: InputValidationMode
): number | null {
  if (mode === "exempt") return null;
  if (el.maxLength > 0) return el.maxLength;

  if (mode === "name" || mode === "name-na") return DEFAULT_MAX_LENGTHS.name;
  if (mode === "code") return DEFAULT_MAX_LENGTHS.code;
  if (mode === "ph-mobile") return DEFAULT_MAX_LENGTHS["ph-mobile"];
  return el.tagName === "TEXTAREA"
    ? DEFAULT_MAX_LENGTHS.textarea
    : DEFAULT_MAX_LENGTHS.input;
}
