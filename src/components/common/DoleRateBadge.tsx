'use client';

import React, { useState } from 'react';

interface DoleRateBadgeProps {
  baseRate: number;
  standardAllowance: number;
  wageOrderNumber?: string;
}

export function DoleRateBadge({
  baseRate,
  standardAllowance,
  wageOrderNumber,
}: DoleRateBadgeProps) {
  const [expanded, setExpanded] = useState(false);
  const combined = Number(baseRate || 0) + Number(standardAllowance || 0);

  return (
    <div className="inline-flex flex-col items-start">
      <button
        type="button"
        onClick={() => setExpanded((prev) => !prev)}
        title={`Base: ₱${Number(baseRate).toFixed(2)} + Allowance: ₱${Number(standardAllowance).toFixed(2)}`}
        className="inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-800 hover:bg-slate-200"
      >
        <span>₱{combined.toFixed(2)}</span>
        {wageOrderNumber && <span className="text-[10px] text-slate-500">({wageOrderNumber})</span>}
      </button>
      {expanded && (
        <div className="mt-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] text-slate-600 shadow-sm">
          Base: ₱{Number(baseRate).toFixed(2)} · Allowance: ₱{Number(standardAllowance).toFixed(2)}
        </div>
      )}
    </div>
  );
}
