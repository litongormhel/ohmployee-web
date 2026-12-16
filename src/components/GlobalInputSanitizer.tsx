"use client";

import { useEffect, useRef, useState } from "react";
import {
  getEffectiveMaxLength,
  getInputValidationMode,
  hasDisallowedPersonNameChars,
  hasDisallowedStandardChars,
  MAX_LENGTH_ERROR_MESSAGE,
  normalizeCodeCase,
  normalizePersonNameCase,
  normalizePhMobile,
  normalizeWhitespace,
  PERSON_NAME_ERROR_MESSAGE,
  sanitizeCodeText,
  sanitizePersonName,
  sanitizeStandardText,
  STANDARD_TEXT_ERROR_MESSAGE,
  stripInvisibleAndEmoji,
  type InputValidationMode,
} from "@/lib/utils/inputValidation";

const DOUBLE_SUBMIT_COOLDOWN_MS = 600;
const PH_MOBILE_TYPING_REGEX = /^[0-9+\-\s()]+$/;

function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string
) {
  const prototype =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
}

function isNAInProgress(nextValue: string): boolean {
  const upper = nextValue.trim().toUpperCase();
  return upper === "N/" || upper === "N/A";
}

function isDataEntryForm(form: HTMLFormElement | null): form is HTMLFormElement {
  if (!form || !form.isConnected) return false;
  if (form.dataset.ignoreUnsaved === "true") return false;
  if (form.getAttribute("role") === "search") return false;
  // Require an explicit submit control so search/filter wrapper forms don't trigger unload prompts
  return form.querySelector('button[type="submit"], input[type="submit"]') !== null;
}

function sanitizeByMode(value: string, mode: InputValidationMode): string {
  switch (mode) {
    case "name":
      return sanitizePersonName(value);
    case "name-na":
      return sanitizePersonName(value, { allowNA: true });
    case "code":
      return sanitizeCodeText(value);
    case "ph-mobile":
      return normalizePhMobile(value);
    case "standard":
      return sanitizeStandardText(value);
    default:
      return value;
  }
}

function errorMessageForMode(mode: InputValidationMode): string {
  if (mode === "name" || mode === "name-na") return PERSON_NAME_ERROR_MESSAGE;
  return STANDARD_TEXT_ERROR_MESSAGE;
}

/**
 * Global form input guard & data-hygiene layer mounted at the root provider level.
 *
 * Enforces all 7 global rules across all `<input>` / `<textarea>` / `<form>` elements:
 * 0. Smart Special-Character Allowlist (names, codes, standard text, with safe exemptions)
 * 1. Invisible Unicode & Emoji Stripper
 * 2. Auto-Trim & Collapse Extra Spaces (on blur)
 * 3. PH Mobile Number Auto-Normalizer (+63 -> 09XXXXXXXXX on paste & blur)
 * 4. Global Max-Length Ceilings (80 name, 40 code, 120 input, 1000 textarea)
 * 5. Double-Submit Prevention (600ms cooldown + disabled submit button lock)
 * 6. Unsaved Changes Tab-Close Guard (`beforeunload` for dirty data-entry forms)
 * 7. Casing Normalization on Blur (Title Case for names, UPPERCASE for codes)
 */
export function GlobalInputSanitizer() {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSanitizingRef = useRef(false);
  const dirtyFormsRef = useRef<Set<HTMLFormElement>>(new Set());
  const lastSubmitAtRef = useRef<WeakMap<HTMLFormElement, number>>(new WeakMap());

  useEffect(() => {
    const showNotice = (message: string) => {
      setNotice(message);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setNotice(null);
      }, 2200);
    };

    const applyValueUpdate = (
      target: HTMLInputElement | HTMLTextAreaElement,
      nextValue: string,
      cursorPos?: number
    ) => {
      isSanitizingRef.current = true;
      setNativeInputValue(target, nextValue);
      if (typeof cursorPos === "number") {
        try {
          target.setSelectionRange?.(cursorPos, cursorPos);
        } catch {
          // Some input types don't support selection ranges
        }
      }
      target.dispatchEvent(new Event("input", { bubbles: true }));
      isSanitizingRef.current = false;
    };

    const markFormDirtyIfApplicable = (target: EventTarget | null) => {
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement) &&
        !(target instanceof HTMLSelectElement)
      ) {
        return;
      }
      if (target instanceof HTMLInputElement) {
        const type = (target.type || "text").toLowerCase();
        if (type === "search" || type === "hidden") return;
      }
      if (target.dataset.ignoreUnsaved === "true") return;
      const form = target.form;
      if (isDataEntryForm(form)) {
        dirtyFormsRef.current.add(form);
      }
    };

    // Rule #3 (paste intercept): Normalize +63 / 639 PH mobile pastes BEFORE HTML maxLength={11} truncates them
    const handlePaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement)
      ) {
        return;
      }

      const mode = getInputValidationMode(target);
      if (mode !== "ph-mobile") return;

      const pasted = event.clipboardData?.getData("text");
      if (!pasted) return;

      event.preventDefault();
      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      const merged = target.value.slice(0, start) + pasted + target.value.slice(end);
      const normalized = normalizePhMobile(merged);
      applyValueUpdate(target, normalized, normalized.length);
      markFormDirtyIfApplicable(target);
    };

    const handleBeforeInput = (event: Event) => {
      const e = event as InputEvent;
      if (!e.data) return;

      const target = e.target;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement)
      ) {
        return;
      }

      const mode = getInputValidationMode(target);
      if (mode === "exempt") return;

      const start = target.selectionStart ?? target.value.length;
      const end = target.selectionEnd ?? target.value.length;
      const selectedLength = Math.max(0, end - start);
      const maxLen = getEffectiveMaxLength(target, mode);
      const prospective =
        target.value.slice(0, start) + e.data + target.value.slice(end);

      // Rule #3: PH Mobile typing / paste
      if (mode === "ph-mobile") {
        if (e.data.length > 1) {
          e.preventDefault();
          const normalized = normalizePhMobile(prospective);
          applyValueUpdate(target, normalized, normalized.length);
          return;
        }
        if (!PH_MOBILE_TYPING_REGEX.test(e.data)) {
          e.preventDefault();
          showNotice("Only digits are allowed in contact numbers.");
          return;
        }
        return;
      }

      if (mode === "name-na" && isNAInProgress(prospective)) {
        return;
      }

      const stripped = stripInvisibleAndEmoji(e.data);
      const hasInvalid =
        stripped !== e.data ||
        (mode === "name" || mode === "name-na"
          ? hasDisallowedPersonNameChars(e.data)
          : mode === "code"
            ? sanitizeCodeText(e.data) !== e.data.toUpperCase()
            : hasDisallowedStandardChars(e.data));

      const exceedsMax =
        maxLen !== null &&
        target.value.length - selectedLength + e.data.length > maxLen;

      if (!hasInvalid && !exceedsMax) return;

      e.preventDefault();

      if (hasInvalid) {
        showNotice(errorMessageForMode(mode));
      } else if (exceedsMax) {
        showNotice(MAX_LENGTH_ERROR_MESSAGE);
      }

      // Compute sanitized + length-capped insertion
      let cleaned = hasInvalid ? sanitizeByMode(e.data, mode) : e.data;
      if (maxLen !== null) {
        const remaining = Math.max(0, maxLen - (target.value.length - selectedLength));
        if (cleaned.length > remaining) {
          cleaned = cleaned.slice(0, remaining);
          if (!hasInvalid) showNotice(MAX_LENGTH_ERROR_MESSAGE);
        }
      }

      if (cleaned) {
        const nextValue =
          target.value.slice(0, start) + cleaned + target.value.slice(end);
        applyValueUpdate(target, nextValue, start + cleaned.length);
      }
    };

    const handleInput = (event: Event) => {
      if (isSanitizingRef.current) return;
      const target = event.target;
      markFormDirtyIfApplicable(target);

      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement)
      ) {
        return;
      }

      const mode = getInputValidationMode(target);
      if (mode === "exempt") return;

      const current = target.value;
      if (!current) return;
      if (mode === "name-na" && isNAInProgress(current)) return;

      let sanitized = sanitizeByMode(current, mode);
      const maxLen = getEffectiveMaxLength(target, mode);
      let truncated = false;
      if (maxLen !== null && sanitized.length > maxLen) {
        sanitized = sanitized.slice(0, maxLen);
        truncated = true;
      }

      if (sanitized !== current) {
        const prevStart = target.selectionStart ?? sanitized.length;
        const diff = current.length - sanitized.length;
        const nextPos = Math.max(0, prevStart - diff);
        applyValueUpdate(target, sanitized, nextPos);
        showNotice(
          truncated && sanitizeByMode(current, mode) === current
            ? MAX_LENGTH_ERROR_MESSAGE
            : errorMessageForMode(mode)
        );
      }
    };

    // Rules #2 (whitespace hygiene), #3 (PH mobile), #7 (casing on blur)
    const handleFocusOut = (event: FocusEvent) => {
      const target = event.target;
      if (
        !(target instanceof HTMLInputElement) &&
        !(target instanceof HTMLTextAreaElement)
      ) {
        return;
      }
      if (target.readOnly || target.disabled) return;

      const mode = getInputValidationMode(target);
      if (mode === "exempt") return;

      const current = target.value;
      if (!current) return;

      let normalized = current;
      if (mode === "name") {
        normalized = normalizePersonNameCase(current);
      } else if (mode === "name-na") {
        normalized = normalizePersonNameCase(current, { allowNA: true });
      } else if (mode === "code") {
        normalized = normalizeCodeCase(current);
      } else if (mode === "ph-mobile") {
        normalized = normalizePhMobile(current);
      } else {
        normalized = normalizeWhitespace(stripInvisibleAndEmoji(current), {
          multiline: target instanceof HTMLTextAreaElement,
        });
      }

      const maxLen = getEffectiveMaxLength(target, mode);
      if (maxLen !== null && normalized.length > maxLen) {
        normalized = normalized.slice(0, maxLen);
      }

      if (normalized !== current) {
        applyValueUpdate(target, normalized);
      }
    };

    // Rule #5: Double-submit prevention
    const handleSubmit = (event: SubmitEvent) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;

      const submitBtn = form.querySelector<HTMLButtonElement | HTMLInputElement>(
        'button[type="submit"], input[type="submit"]'
      );
      if (
        submitBtn &&
        (submitBtn.disabled || submitBtn.getAttribute("aria-disabled") === "true")
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      const now = Date.now();
      const prev = lastSubmitAtRef.current.get(form) ?? 0;
      if (now - prev < DOUBLE_SUBMIT_COOLDOWN_MS) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }

      lastSubmitAtRef.current.set(form, now);
      dirtyFormsRef.current.delete(form);
    };

    const handleReset = (event: Event) => {
      const form = event.target;
      if (form instanceof HTMLFormElement) {
        dirtyFormsRef.current.delete(form);
      }
    };

    const handleChange = (event: Event) => {
      markFormDirtyIfApplicable(event.target);
    };

    // Rule #6: Unsaved changes browser tab-close / refresh guard
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      // Prune unmounted forms (e.g., closed modals)
      for (const form of Array.from(dirtyFormsRef.current)) {
        if (!form.isConnected) {
          dirtyFormsRef.current.delete(form);
        }
      }
      if (dirtyFormsRef.current.size > 0) {
        event.preventDefault();
        event.returnValue = "";
      }
    };

    document.addEventListener("paste", handlePaste, true);
    document.addEventListener("beforeinput", handleBeforeInput, true);
    document.addEventListener("input", handleInput, true);
    document.addEventListener("change", handleChange, true);
    document.addEventListener("focusout", handleFocusOut, true);
    document.addEventListener("submit", handleSubmit, true);
    document.addEventListener("reset", handleReset, true);
    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      document.removeEventListener("paste", handlePaste, true);
      document.removeEventListener("beforeinput", handleBeforeInput, true);
      document.removeEventListener("input", handleInput, true);
      document.removeEventListener("change", handleChange, true);
      document.removeEventListener("focusout", handleFocusOut, true);
      document.removeEventListener("submit", handleSubmit, true);
      document.removeEventListener("reset", handleReset, true);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!notice) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 left-1/2 z-[9999] -translate-x-1/2 rounded-full border border-amber-300 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900 shadow-lg pointer-events-none"
    >
      {notice}
    </div>
  );
}
