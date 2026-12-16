"use client";

import { useEffect, useRef, useState } from "react";
import {
  getInputValidationMode,
  hasDisallowedPersonNameChars,
  hasDisallowedStandardChars,
  PERSON_NAME_ERROR_MESSAGE,
  sanitizePersonName,
  sanitizeStandardText,
  STANDARD_TEXT_ERROR_MESSAGE,
} from "@/lib/utils/inputValidation";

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

/**
 * Global form input guard mounted at the root provider level.
 * Blocks disallowed special characters across all `<input type="text">` and `<textarea>`
 * elements while exempting `email`, `password`, `url`, `search`, `number`, `date`, `tel`,
 * and elements opted out via `data-allow-special-chars="true"`.
 */
export function GlobalInputSanitizer() {
  const [notice, setNotice] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSanitizingRef = useRef(false);

  useEffect(() => {
    const showNotice = (message: string) => {
      setNotice(message);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        setNotice(null);
      }, 2200);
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
      const prospective =
        target.value.slice(0, start) + e.data + target.value.slice(end);

      if (mode === "name-na" && isNAInProgress(prospective)) {
        return;
      }

      const hasInvalid =
        mode === "name" || mode === "name-na"
          ? hasDisallowedPersonNameChars(e.data)
          : hasDisallowedStandardChars(e.data);

      if (!hasInvalid) return;

      e.preventDefault();
      showNotice(
        mode === "name" || mode === "name-na"
          ? PERSON_NAME_ERROR_MESSAGE
          : STANDARD_TEXT_ERROR_MESSAGE
      );

      // For multi-character insertions (e.g. paste/drop), insert the sanitized version
      if (e.data.length > 1) {
        const cleaned =
          mode === "name" || mode === "name-na"
            ? sanitizePersonName(e.data, { allowNA: mode === "name-na" })
            : sanitizeStandardText(e.data);
        if (cleaned) {
          const nextValue =
            target.value.slice(0, start) + cleaned + target.value.slice(end);
          isSanitizingRef.current = true;
          setNativeInputValue(target, nextValue);
          const cursorPos = start + cleaned.length;
          target.setSelectionRange?.(cursorPos, cursorPos);
          target.dispatchEvent(new Event("input", { bubbles: true }));
          isSanitizingRef.current = false;
        }
      }
    };

    const handleInput = (event: Event) => {
      if (isSanitizingRef.current) return;
      const target = event.target;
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

      const sanitized =
        mode === "name" || mode === "name-na"
          ? sanitizePersonName(current, { allowNA: mode === "name-na" })
          : sanitizeStandardText(current);

      if (sanitized !== current) {
        isSanitizingRef.current = true;
        const prevStart = target.selectionStart ?? sanitized.length;
        const diff = current.length - sanitized.length;
        setNativeInputValue(target, sanitized);
        const nextPos = Math.max(0, prevStart - diff);
        target.setSelectionRange?.(nextPos, nextPos);
        target.dispatchEvent(new Event("input", { bubbles: true }));
        isSanitizingRef.current = false;
        showNotice(
          mode === "name" || mode === "name-na"
            ? PERSON_NAME_ERROR_MESSAGE
            : STANDARD_TEXT_ERROR_MESSAGE
        );
      }
    };

    document.addEventListener("beforeinput", handleBeforeInput, true);
    document.addEventListener("input", handleInput, true);

    return () => {
      document.removeEventListener("beforeinput", handleBeforeInput, true);
      document.removeEventListener("input", handleInput, true);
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
