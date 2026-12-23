"use client";

import { useState } from "react";

const OTHER_VALUE = "__other__";

interface RejectionReasonFieldProps {
  options: readonly string[];
  value: string;
  onChange: (value: string) => void;
  error?: boolean;
  disabled?: boolean;
  required?: boolean;
  placeholder?: string;
}

export function RejectionReasonField({
  options,
  value,
  onChange,
  error = false,
  disabled = false,
  required = false,
  placeholder = "Provide additional details...",
}: RejectionReasonFieldProps) {
  const [otherSelected, setOtherSelected] = useState(false);
  const isPreset = options.includes(value);
  const showOther = otherSelected || (!isPreset && value !== "");
  const selectValue = showOther ? OTHER_VALUE : isPreset ? value : "";

  return (
    <div className="mt-1 space-y-2">
      <select
        value={selectValue}
        onChange={(e) => {
          const next = e.target.value;
          if (next === OTHER_VALUE) {
            setOtherSelected(true);
            onChange("");
          } else {
            setOtherSelected(false);
            onChange(next);
          }
        }}
        disabled={disabled}
        required={required}
        className={`w-full rounded-md border p-2 text-xs text-text-primary bg-surface focus:outline-hidden ${
          error
            ? "border-border-danger focus:border-border-danger"
            : "border-border-default focus:border-border-brand"
        }`}
      >
        <option value="">Select rejection reason...</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
        <option value={OTHER_VALUE}>Other (specify)</option>
      </select>

      {showOther && (
        <textarea
          value={otherSelected ? value : isPreset ? "" : value}
          onChange={(e) => onChange(e.target.value)}
          rows={3}
          disabled={disabled}
          required={required}
          placeholder={placeholder}
          className={`w-full rounded-md border p-2 text-xs text-text-primary bg-surface placeholder:text-text-muted focus:outline-hidden ${
            error
              ? "border-border-danger focus:border-border-danger"
              : "border-border-default focus:border-border-brand"
          }`}
        />
      )}
    </div>
  );
}
