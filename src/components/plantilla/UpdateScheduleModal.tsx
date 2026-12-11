"use client";

import React, { useState, useMemo } from "react";
import {
  Loader2,
  Calendar,
  Building2,
  AlertTriangle,
  Lock,
  RotateCcw,
  ChevronDown,
  X,
  Zap,
} from "lucide-react";
import { updatePlantillaSchedule, type StoreAllocationInput } from "@/lib/queries/plantilla";
import { Modal } from "@/components/shared/Modal";
import type { BaseModalProps } from "@/types/modal";

export interface StoreAllocationItem {
  storeId?: string | null;
  storeName: string;
  vcode?: string | null;
  scheduleDays?: string | null;
  scheduleTime?: string | null;
  allocationPercent: number; // 100 = 1.00 HC, 50 = 0.50 HC
}

export interface UpdateScheduleModalProps extends BaseModalProps {
  plantillaId: string;
  employeeNo?: string | null;
  employeeName?: string | null;
  initialScheduleDays?: string | null;
  initialScheduleTime?: string | null;
  initialDayoff?: string | null;
  initialStoreAllocations?: StoreAllocationItem[];
  availableStores?: Array<{ id: string; name: string; vcode?: string | null }>;
  onSuccess: () => void;
}

const DAYS_OF_WEEK = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"] as const;
type DayCode = (typeof DAYS_OF_WEEK)[number];
const DAY_SHORT_NAMES: Record<DayCode, string> = {
  MON: "Mon",
  TUE: "Tue",
  WED: "Wed",
  THU: "Thu",
  FRI: "Fri",
  SAT: "Sat",
  SUN: "Sun",
};

// Dark-aware 8-store categorical palette (static Tailwind utilities)
export const STORE_COLORS = [
  {
    solidBg: "bg-blue-700 dark:bg-blue-500",
    border: "border-blue-700 dark:border-blue-500",
    vcodeBorder: "border-blue-700/40 dark:border-blue-400/40",
    tintBg: "bg-blue-50 dark:bg-blue-950/40",
    inkText: "text-blue-900 dark:text-blue-200",
  },
  {
    solidBg: "bg-amber-700 dark:bg-amber-500",
    border: "border-amber-700 dark:border-amber-500",
    vcodeBorder: "border-amber-700/40 dark:border-amber-400/40",
    tintBg: "bg-amber-50 dark:bg-amber-950/40",
    inkText: "text-amber-900 dark:text-amber-200",
  },
  {
    solidBg: "bg-teal-700 dark:bg-teal-500",
    border: "border-teal-700 dark:border-teal-500",
    vcodeBorder: "border-teal-700/40 dark:border-teal-400/40",
    tintBg: "bg-teal-50 dark:bg-teal-950/40",
    inkText: "text-teal-900 dark:text-teal-200",
  },
  {
    solidBg: "bg-purple-700 dark:bg-purple-500",
    border: "border-purple-700 dark:border-purple-500",
    vcodeBorder: "border-purple-700/40 dark:border-purple-400/40",
    tintBg: "bg-purple-50 dark:bg-purple-950/40",
    inkText: "text-purple-900 dark:text-purple-200",
  },
  {
    solidBg: "bg-fuchsia-700 dark:bg-fuchsia-500",
    border: "border-fuchsia-700 dark:border-fuchsia-500",
    vcodeBorder: "border-fuchsia-700/40 dark:border-fuchsia-400/40",
    tintBg: "bg-fuchsia-50 dark:bg-fuchsia-950/40",
    inkText: "text-fuchsia-900 dark:text-fuchsia-200",
  },
  {
    solidBg: "bg-sky-700 dark:bg-sky-500",
    border: "border-sky-700 dark:border-sky-500",
    vcodeBorder: "border-sky-700/40 dark:border-sky-400/40",
    tintBg: "bg-sky-50 dark:bg-sky-950/40",
    inkText: "text-sky-900 dark:text-sky-200",
  },
  {
    solidBg: "bg-orange-700 dark:bg-orange-500",
    border: "border-orange-700 dark:border-orange-500",
    vcodeBorder: "border-orange-700/40 dark:border-orange-400/40",
    tintBg: "bg-orange-50 dark:bg-orange-950/40",
    inkText: "text-orange-900 dark:text-orange-200",
  },
  {
    solidBg: "bg-zinc-600 dark:bg-zinc-500",
    border: "border-zinc-600 dark:border-zinc-500",
    vcodeBorder: "border-zinc-600/40 dark:border-zinc-400/40",
    tintBg: "bg-zinc-100 dark:bg-zinc-800/60",
    inkText: "text-zinc-900 dark:text-zinc-200",
  },
];

export function getStoreColor(index: number) {
  return STORE_COLORS[index % STORE_COLORS.length];
}

const pad = (n: number) => (n < 10 ? "0" : "") + n;

export function fmtLong(h: number): string {
  const norm = Math.max(0, Math.min(23.5, Math.round(h * 2) / 2));
  const hh = Math.floor(norm);
  const mm = norm % 1 ? "30" : "00";
  const displayH = hh % 12 || 12;
  return `${pad(displayH)}:${mm} ${hh >= 12 ? "PM" : "AM"}`;
}

export function fmtShort(h: number): string {
  const norm = Math.max(0, Math.min(23.5, Math.round(h * 2) / 2));
  const hh = Math.floor(norm);
  const mm = norm % 1 ? ":30" : "";
  const displayH = hh % 12 || 12;
  return `${displayH}${mm} ${hh >= 12 ? "PM" : "AM"}`;
}

export function fmtH(n: number): string {
  return (Number.isInteger(n) ? n : n.toFixed(1)) + "h";
}

export function parseTimeToDecimalHours(timeStr?: string | null): number | null {
  if (!timeStr) return null;
  const clean = timeStr.trim().toUpperCase();
  const m = clean.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ampm = m[3] || (h >= 12 ? "PM" : "AM");
  if (ampm === "PM" && h < 12) h += 12;
  if (ampm === "AM" && h === 12) h = 0;
  return h + (min >= 15 && min < 45 ? 0.5 : min >= 45 ? 1 : 0);
}

export function parseShiftToHours(scheduleTime?: string | null): { start: number; end: number } {
  if (!scheduleTime) return { start: 8, end: 17 };
  const parts = scheduleTime.split("-").map((p) => p.trim());
  const start = parseTimeToDecimalHours(parts[0]) ?? 8;
  const end = parseTimeToDecimalHours(parts[1]) ?? 17;
  return { start, end };
}

export function calculateShiftDuration(start: number, end: number): {
  durationHours: number;
  isOvernight: boolean;
  error: string | null;
} {
  if (start === end) {
    return {
      durationHours: 0,
      isOvernight: false,
      error: "Time-in and time-out cannot be identical.",
    };
  }
  const isOvernight = end < start;
  const durationHours = isOvernight ? 24 - start + end : end - start;
  if (durationHours > 16) {
    return {
      durationHours,
      isOvernight,
      error: "Shift duration cannot exceed 16 hours.",
    };
  }
  return {
    durationHours,
    isOvernight,
    error: null,
  };
}

function parseDayoffString(raw?: string | null): DayCode[] {
  if (!raw || !raw.trim()) return ["SUN"];
  const dayMap: Record<string, DayCode> = {
    MONDAY: "MON",
    MON: "MON",
    TUESDAY: "TUE",
    TUE: "TUE",
    WEDNESDAY: "WED",
    WED: "WED",
    THURSDAY: "THU",
    THU: "THU",
    FRIDAY: "FRI",
    FRI: "FRI",
    SATURDAY: "SAT",
    SAT: "SAT",
    SUNDAY: "SUN",
    SUN: "SUN",
  };
  const parts = raw
    .toUpperCase()
    .split(/[,/&\s-]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const matched = parts.map((p) => dayMap[p]).filter((d): d is DayCode => Boolean(d));
  if (matched.length > 0) {
    return Array.from(new Set(matched));
  }
  return ["SUN"];
}

function parseDaysToSet(daysStr?: string | null): Set<DayCode> {
  const set = new Set<DayCode>();
  if (!daysStr) return set;
  const upper = daysStr.toUpperCase().trim();
  if (upper === "MON-SAT") return new Set<DayCode>(["MON", "TUE", "WED", "THU", "FRI", "SAT"]);
  if (upper === "MON-FRI") return new Set<DayCode>(["MON", "TUE", "WED", "THU", "FRI"]);
  if (upper === "MON-WED") return new Set<DayCode>(["MON", "TUE", "WED"]);
  if (upper === "THU-SAT") return new Set<DayCode>(["THU", "FRI", "SAT"]);

  const tokens = upper.split(/[,/&\s]+/).map((t) => t.trim()).filter(Boolean);
  for (const token of tokens) {
    if (token === "MON-SAT") {
      ["MON", "TUE", "WED", "THU", "FRI", "SAT"].forEach((d) => set.add(d as DayCode));
    } else if (token === "MON-FRI") {
      ["MON", "TUE", "WED", "THU", "FRI"].forEach((d) => set.add(d as DayCode));
    } else if (token === "MON-WED") {
      ["MON", "TUE", "WED"].forEach((d) => set.add(d as DayCode));
    } else if (token === "THU-SAT") {
      ["THU", "FRI", "SAT"].forEach((d) => set.add(d as DayCode));
    } else {
      DAYS_OF_WEEK.forEach((d) => {
        if (token === d) set.add(d);
      });
    }
  }
  return set;
}

function formatDaysFromSet(days: Set<string>): string {
  const ordered = DAYS_OF_WEEK.filter((d) => days.has(d));
  if (ordered.length === 6 && !days.has("SUN")) return "MON-SAT";
  if (ordered.length === 5 && !days.has("SAT") && !days.has("SUN")) return "MON-FRI";
  if (ordered.length === 3 && days.has("MON") && days.has("TUE") && days.has("WED")) return "MON-WED";
  if (ordered.length === 3 && days.has("THU") && days.has("FRI") && days.has("SAT")) return "THU-SAT";
  return ordered.join(", ");
}

export function UpdateScheduleModal({
  isOpen,
  onClose,
  plantillaId,
  employeeNo,
  initialScheduleDays,
  initialScheduleTime,
  initialDayoff,
  initialStoreAllocations,
  onSuccess,
}: UpdateScheduleModalProps) {
  const defaultAllocations: StoreAllocationItem[] = useMemo(() => {
    if (initialStoreAllocations && initialStoreAllocations.length > 0) {
      return initialStoreAllocations;
    }
    return [
      {
        storeId: null,
        storeName: "Primary Store Assignment",
        vcode: "",
        scheduleDays: initialScheduleDays ?? "",
        scheduleTime: initialScheduleTime || "08:00 AM - 05:00 PM",
        allocationPercent: 100,
      },
    ];
  }, [initialStoreAllocations, initialScheduleDays, initialScheduleTime]);

  const [selectedDayoffs, setSelectedDayoffs] = useState<DayCode[]>(() =>
    parseDayoffString(initialDayoff)
  );
  const [allocations, setAllocations] = useState<StoreAllocationItem[]>(defaultAllocations);
  const [expandedStoreIdx, setExpandedStoreIdx] = useState<number | null>(0);
  const [restDayNotice, setRestDayNotice] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const resetAll = () => {
    // Retain at least 1 designated Rest Day per DOLE Article 91 (default SUN or employee's first rest day)
    const defaultRestDays = parseDayoffString(initialDayoff);
    const preservedRestDay: DayCode[] = defaultRestDays.length > 0 ? [defaultRestDays[0]] : ["SUN"];
    setSelectedDayoffs(preservedRestDay);
    setAllocations((curr) =>
      curr.map((alloc) => ({
        ...alloc,
        scheduleDays: "",
      }))
    );
    setExpandedStoreIdx(0);
    setRestDayNotice(null);
    setErrorMessage(null);
  };

  const dismissNotice = () => setRestDayNotice(null);

  // Track all stores assigned per day to detect conflicts/overlaps
  const dayStoreAssignments = useMemo(() => {
    const map: Record<DayCode, number[]> = {
      MON: [],
      TUE: [],
      WED: [],
      THU: [],
      FRI: [],
      SAT: [],
      SUN: [],
    };
    allocations.forEach((alloc, idx) => {
      const set = parseDaysToSet(alloc.scheduleDays);
      set.forEach((day) => {
        if (map[day]) map[day].push(idx);
      });
    });
    return map;
  }, [allocations]);

  const overlappingDays = useMemo(() => {
    return DAYS_OF_WEEK.filter((d) => (dayStoreAssignments[d]?.length ?? 0) > 1);
  }, [dayStoreAssignments]);

  // Auto-split non-rest working days evenly across all assigned stores
  const handleAutoSplitDays = () => {
    dismissNotice();
    const workingDays = DAYS_OF_WEEK.filter((d) => !selectedDayoffs.includes(d));
    if (workingDays.length === 0 || allocations.length <= 1) return;

    const numStores = allocations.length;
    const baseCount = Math.floor(workingDays.length / numStores);
    let remainder = workingDays.length % numStores;
    let dayPointer = 0;

    const updatedAllocations = allocations.map((alloc) => {
      const countForThisStore = baseCount + (remainder > 0 ? 1 : 0);
      if (remainder > 0) remainder--;

      const assignedDays = workingDays.slice(dayPointer, dayPointer + countForThisStore);
      dayPointer += countForThisStore;

      return {
        ...alloc,
        scheduleDays: assignedDays.join(", "),
      };
    });

    setAllocations(updatedAllocations);
    setExpandedStoreIdx(0);
  };

  // Toggle Rest Day (Support multi-day rest or single)
  const handleToggleRestDay = (day: DayCode) => {
    dismissNotice();
    setSelectedDayoffs((prev) => {
      let updated: DayCode[];
      if (prev.includes(day)) {
        if (prev.length === 1) {
          setRestDayNotice("Employee must have at least one designated Rest Day per week (DOLE Article 91).");
          return prev;
        }
        updated = prev.filter((d) => d !== day);
      } else {
        updated = [...prev, day];
        // Remove day from all stores' duty days
        setAllocations((curr) =>
          curr.map((alloc) => {
            const set = parseDaysToSet(alloc.scheduleDays);
            if (set.has(day)) {
              set.delete(day);
              return {
                ...alloc,
                scheduleDays: formatDaysFromSet(set),
              };
            }
            return alloc;
          })
        );
      }
      return updated;
    });
  };

  // Toggle Duty Day on a store
  const handleToggleDutyDay = (storeIdx: number, day: DayCode) => {
    dismissNotice();
    if (selectedDayoffs.includes(day)) {
      setRestDayNotice(
        `${day} is a designated Rest Day. Please untoggle it from Rest Days first.`
      );
      return;
    }

    setAllocations((prev) => {
      return prev.map((item, i) => {
        if (i !== storeIdx) return item;
        const set = parseDaysToSet(item.scheduleDays);
        if (set.has(day)) {
          set.delete(day);
        } else {
          set.add(day);
        }
        return {
          ...item,
          scheduleDays: formatDaysFromSet(set),
        };
      });
    });
  };

  // Adjust shift time by delta (e.g. +0.5 or -0.5 hours) with 24h wrap-around
  const adjustShift = (storeIdx: number, key: "start" | "end", delta: number) => {
    dismissNotice();
    setAllocations((prev) =>
      prev.map((a, i) => {
        if (i !== storeIdx) return a;
        const { start, end } = parseShiftToHours(a.scheduleTime);
        let newStart = start;
        let newEnd = end;
        if (key === "start") {
          newStart = (start + delta + 24) % 24;
        } else {
          newEnd = (end + delta + 24) % 24;
        }
        return {
          ...a,
          scheduleTime: `${fmtLong(newStart)} - ${fmtLong(newEnd)}`,
        };
      })
    );
  };

  // Apply shift time to all stores
  const handleApplyTimeToAll = (sourceIdx: number) => {
    dismissNotice();
    const sourceTime = allocations[sourceIdx]?.scheduleTime || "08:00 AM - 05:00 PM";
    setAllocations((prev) =>
      prev.map((a) => ({
        ...a,
        scheduleTime: sourceTime,
      }))
    );
  };

  // Calculations for preview, status bar, and validation
  let totalWeeklyHours = 0;
  let timeErrorsCount = 0;
  const storeDayOwner: Record<DayCode, number> = {} as Record<DayCode, number>;

  allocations.forEach((a, idx) => {
    const { start, end } = parseShiftToHours(a.scheduleTime);
    const { durationHours, error } = calculateShiftDuration(start, end);
    if (error) {
      timeErrorsCount++;
    } else {
      const daysCount = parseDaysToSet(a.scheduleDays).size;
      totalWeeklyHours += durationHours * daysCount;
    }

    const set = parseDaysToSet(a.scheduleDays);
    set.forEach((day) => {
      storeDayOwner[day] = idx;
    });
  });

  // Calculate gaps (duty days that are neither rest day nor assigned to any store)
  const unassignedDutyDays = DAYS_OF_WEEK.filter(
    (d) => !selectedDayoffs.includes(d) && storeDayOwner[d] === undefined
  );
  const unassignedGapsCount = unassignedDutyDays.length;

  const totalHc = allocations.reduce((sum, a) => sum + (a.allocationPercent || 0), 0);
  const hasRestDay = selectedDayoffs.length >= 1;
  const isHcValid = Math.abs(totalHc - 100) <= 2;

  const statusText =
    timeErrorsCount > 0
      ? `${timeErrorsCount} time error${timeErrorsCount > 1 ? "s" : ""} to fix`
      : !hasRestDay
      ? `At least 1 Rest Day is required (DOLE Art. 91)`
      : overlappingDays.length > 0
      ? `${overlappingDays.length} overlapping day${overlappingDays.length > 1 ? "s" : ""} to resolve · ${fmtH(totalWeeklyHours)}/week`
      : unassignedGapsCount > 0
      ? `${unassignedGapsCount} day${unassignedGapsCount > 1 ? "s" : ""} without a store · ${fmtH(totalWeeklyHours)}/week`
      : `Ready to save · ${fmtH(totalWeeklyHours)}/week`;

  const statusTone =
    timeErrorsCount > 0 || !hasRestDay
      ? { text: "text-danger-text", dot: "bg-pct-bad-bar" }
      : overlappingDays.length > 0 || unassignedGapsCount > 0
      ? { text: "text-pct-warn-text", dot: "bg-pct-warn-bar" }
      : { text: "text-status-success-text", dot: "bg-pct-good-bar" };

  const canSave = timeErrorsCount === 0 && isHcValid && hasRestDay && !isSubmitting;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSave) return;
    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const primaryScheduleDays = allocations[0]?.scheduleDays?.trim() || "";
      const primaryScheduleTime = allocations[0]?.scheduleTime || "08:00 AM - 05:00 PM";
      const dayoffString = selectedDayoffs.join(", ");

      const storeAllocationsPayload: StoreAllocationInput[] = allocations.map((a) => ({
        storeId: a.storeId,
        storeName: a.storeName,
        vcode: a.vcode,
        scheduleDays: a.scheduleDays?.trim() || "",
        scheduleTime: a.scheduleTime || "08:00 AM - 05:00 PM",
        allocationPercent: a.allocationPercent,
      }));

      await updatePlantillaSchedule({
        plantillaId,
        employeeNo,
        scheduleDays: primaryScheduleDays,
        scheduleTime: primaryScheduleTime,
        dayoff: dayoffString,
        storeAllocations: storeAllocationsPayload,
      });

      onSuccess();
      onClose();
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to update schedule. Please try again."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title="Edit Schedule & Work Terms"
      subtitle="Configuring rest days, per-store duty days, and shift time windows"
      isSubmitting={isSubmitting}
      disableBackdropClick
      maxWidthClass="max-w-4xl"
    >
      <form onSubmit={handleSave} className="space-y-4">
        {/* Banner Notice (if rest day conflict or notice) */}
        {restDayNotice && (
          <div className="p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl text-amber-800 dark:text-amber-300 text-xs flex items-center justify-between gap-3 animate-in fade-in">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{restDayNotice}</span>
            </div>
            <button
              type="button"
              onClick={dismissNotice}
              className="text-amber-700 hover:text-amber-900 dark:text-amber-400 p-0.5 rounded cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* SCHEDULE CONFLICT / OVERLAP BANNER */}
        {overlappingDays.length > 0 && (
          <div className="p-3.5 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 rounded-xl text-amber-900 dark:text-amber-200 text-xs flex items-start justify-between gap-3 animate-in fade-in">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">
                  Schedule Overlap Detected: {overlappingDays.map((d) => DAY_SHORT_NAMES[d]).join(", ")} {overlappingDays.length === 1 ? "is" : "are"} assigned to multiple stores.
                </p>
                <p className="mt-0.5 text-amber-800/80 dark:text-amber-300/80">
                  This employee cannot be deployed to multiple stores on the same day. Tap day chips below to reassign exclusively, or use Auto-Split to distribute working days evenly.
                </p>
                {allocations.length > 1 && (
                  <div className="mt-2.5 flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={handleAutoSplitDays}
                      className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-bold rounded-lg bg-amber-600 hover:bg-amber-700 text-white transition cursor-pointer shadow-xs"
                    >
                      <Zap className="w-3.5 h-3.5" />
                      <span>
                        Auto-Split Days Evenly (
                        {Math.floor(DAYS_OF_WEEK.filter((d) => !selectedDayoffs.includes(d)).length / allocations.length)}–
                        {Math.ceil(DAYS_OF_WEEK.filter((d) => !selectedDayoffs.includes(d)).length / allocations.length)}d / store)
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={resetAll}
                      className="px-2.5 py-1 text-xs font-semibold rounded-lg bg-white dark:bg-slate-800 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200 transition cursor-pointer"
                    >
                      Clear All (Reset)
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* REST DAY SELECTOR */}
        <div className="bg-surface-subtle p-3.5 rounded-xl border border-border-default flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs font-bold text-text-primary mr-2">
              <Calendar className="w-4 h-4 text-brand-primary" />
              <span>Rest Day:</span>
            </div>
            <div className="flex items-center gap-1.5 flex-wrap">
              {DAYS_OF_WEEK.map((day) => {
                const isSelected = selectedDayoffs.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => handleToggleRestDay(day)}
                    className={`px-3 py-1.5 text-xs font-bold rounded-lg transition cursor-pointer select-none ${
                      isSelected
                        ? "bg-brand-button text-brand-button-text hover:bg-brand-button-hover shadow-xs"
                        : "bg-surface-base text-text-secondary border border-border-default hover:bg-surface-hover"
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="text-xs font-semibold text-text-muted shrink-0">
            {selectedDayoffs.length} Rest {selectedDayoffs.length === 1 ? "Day" : "Days"}
          </div>
        </div>

        {/* WEEKLY COVERAGE PREVIEW */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-text-primary uppercase tracking-wide">
              WEEKLY COVERAGE PREVIEW
            </h4>
            <span className="text-[11px] font-medium text-text-muted">
              Live sync
            </span>
          </div>

          <div className="grid grid-cols-7 gap-1.5 text-center">
            {DAYS_OF_WEEK.map((day) => {
              const isRest = selectedDayoffs.includes(day);
              const assignedStoreIndices = dayStoreAssignments[day] || [];
              const isConflict = assignedStoreIndices.length > 1;
              const ownerIdx = isConflict ? undefined : storeDayOwner[day];
              const isAssigned = ownerIdx !== undefined;
              const storeColor = isAssigned ? getStoreColor(ownerIdx) : null;
              const storeAlloc = isAssigned ? allocations[ownerIdx] : null;
              const { start, end } = storeAlloc ? parseShiftToHours(storeAlloc.scheduleTime) : { start: 8, end: 17 };
              const shiftTimeStr = `${fmtShort(start)} – ${fmtShort(end)}`;

              if (isRest) {
                return (
                  <div
                    key={day}
                    className="p-2 rounded-xl border border-border-default bg-surface-subtle flex flex-col items-center justify-center min-h-[78px] gap-1 select-none"
                  >
                    <span className="text-xs font-bold text-text-muted">
                      {day}
                    </span>
                    <span className="text-[10px] font-bold text-text-muted bg-surface-muted px-2 py-0.5 rounded-md">
                      Rest
                    </span>
                  </div>
                );
              }

              if (isConflict) {
                return (
                  <div
                    key={day}
                    className="p-2 rounded-xl border-2 border-amber-500 bg-pct-warn-bg text-pct-warn-text transition flex flex-col items-center justify-between min-h-[78px] gap-1 shadow-2xs select-none"
                    title={`Overlapping assignments: ${assignedStoreIndices.map((i) => allocations[i]?.storeName || `Store ${i + 1}`).join(", ")}`}
                  >
                    <div className="flex items-center gap-1">
                      <span className="text-xs font-bold text-pct-warn-text">
                        {day}
                      </span>
                      <AlertTriangle className="w-3.5 h-3.5 text-pct-warn-text shrink-0" />
                    </div>
                    <span className="text-[10px] font-extrabold bg-amber-200 dark:bg-amber-800/60 px-1.5 py-0.5 rounded text-amber-900 dark:text-amber-100 whitespace-nowrap">
                      {assignedStoreIndices.length} Stores
                    </span>
                    <span className="text-[10px] font-bold text-pct-warn-text">
                      Overlap
                    </span>
                  </div>
                );
              }

              if (isAssigned && storeColor && storeAlloc) {
                return (
                  <div
                    key={day}
                    className={`p-2 rounded-xl border transition flex flex-col items-center justify-between min-h-[78px] gap-1 shadow-2xs select-none ${storeColor.tintBg} ${storeColor.border}`}
                  >
                    <div className="flex items-center gap-1">
                      <span className={`text-xs font-bold ${storeColor.inkText}`}>
                        {day}
                      </span>
                      <span
                        className={`w-4 h-4 rounded-full text-white text-[10px] font-bold flex items-center justify-center shrink-0 ${storeColor.solidBg}`}
                      >
                        {ownerIdx + 1}
                      </span>
                    </div>
                    <span
                      className={`font-mono text-[11px] font-bold truncate max-w-full ${storeColor.inkText}`}
                      title={storeAlloc.vcode || storeAlloc.storeName}
                    >
                      {storeAlloc.vcode || `Store ${ownerIdx + 1}`}
                    </span>
                    <span
                      className={`text-[10px] font-medium leading-none whitespace-nowrap ${storeColor.inkText}`}
                    >
                      {shiftTimeStr}
                    </span>
                  </div>
                );
              }

              // Unassigned Duty Day
              return (
                <div
                  key={day}
                  className="p-2 rounded-xl border border-dashed border-border-default bg-surface-base flex flex-col items-center justify-center min-h-[78px] gap-1 select-none"
                >
                  <span className="text-xs font-bold text-text-muted">
                    {day}
                  </span>
                  <span className="text-[10px] font-medium text-text-muted">
                    Unassigned
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        {/* ASSIGNED STORES & SHIFT WINDOWS (ACCORDIONS) */}
        <div className="space-y-3 pt-1">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-text-primary flex items-center gap-2 uppercase tracking-wide">
              <Building2 className="w-4 h-4 text-brand-primary" />
              <span>Assigned Stores & Shift Windows</span>
            </h4>
            <span className="text-[11px] font-medium text-text-muted">
              Click header to expand or collapse
            </span>
          </div>

          <div className="space-y-2.5">
            {allocations.map((alloc, idx) => {
              const color = getStoreColor(idx);
              const isExpanded = expandedStoreIdx === idx;
              const currentDaySet = parseDaysToSet(alloc.scheduleDays);
              const { start, end } = parseShiftToHours(alloc.scheduleTime);
              const { durationHours, isOvernight, error: timeError } = calculateShiftDuration(start, end);
              const isBadTime = timeError !== null;
              const hcFraction = (alloc.allocationPercent / 100).toFixed(2);

              const dayNames = DAYS_OF_WEEK.filter((d) => currentDaySet.has(d))
                .map((d) => DAY_SHORT_NAMES[d])
                .join(", ") || "No duty days";
              const shiftSummary = isBadTime
                ? "Invalid shift"
                : `${fmtShort(start)} – ${fmtShort(end)}${isOvernight ? " (Overnight)" : ""}`;
              const summaryText = `${dayNames} · ${shiftSummary}`;

              const storeHasOverlap = DAYS_OF_WEEK.some(
                (d) => currentDaySet.has(d) && (dayStoreAssignments[d]?.length ?? 0) > 1
              );

              return (
                <div
                  key={idx}
                  className={`rounded-[14px] border transition overflow-hidden bg-surface-base shadow-2xs ${
                    isExpanded
                      ? color.border
                      : storeHasOverlap
                      ? "border-amber-500"
                      : "border-border-default"
                  }`}
                >
                  {/* Card Header (Accordion Toggle) */}
                  <button
                    type="button"
                    onClick={() => {
                      dismissNotice();
                      setExpandedStoreIdx((prev) => (prev === idx ? null : idx));
                    }}
                    className="w-full text-left p-3 flex items-center gap-3 cursor-pointer bg-surface-base hover:bg-surface-hover transition"
                  >
                    {/* Numbered Badge Circle */}
                    <span
                      className={`w-[26px] h-[26px] rounded-full text-white text-[13px] font-bold flex items-center justify-center shrink-0 select-none shadow-xs ${color.solidBg}`}
                    >
                      {idx + 1}
                    </span>

                    {/* Store Info Column */}
                    <div className="flex flex-col gap-0.5 flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-text-primary text-sm truncate">
                          {alloc.storeName}
                        </span>
                        {alloc.vcode && (
                          <span
                            className={`font-mono text-[11px] font-medium px-1.5 py-0.5 rounded-[5px] border shrink-0 ${color.inkText} ${color.vcodeBorder} ${color.tintBg}`}
                          >
                            {alloc.vcode}
                          </span>
                        )}
                        {storeHasOverlap && (
                          <span className="inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded bg-pct-warn-bg text-pct-warn-text border border-pct-warn-border shrink-0">
                            <AlertTriangle className="w-3 h-3 shrink-0" />
                            <span>Overlapping</span>
                          </span>
                        )}
                      </div>
                      <span className="text-[12.5px] text-text-secondary">
                        {summaryText}
                      </span>
                    </div>

                    {/* HC text */}
                    <span className="text-xs text-text-muted whitespace-nowrap">
                      {hcFraction} HC · {alloc.allocationPercent}%
                    </span>

                    {/* Chevron */}
                    <ChevronDown
                      className="w-4 h-4 text-text-secondary shrink-0 transition-transform duration-150"
                      style={{ transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)" }}
                    />
                  </button>

                  {/* Expanded Store Body */}
                  {isExpanded && (
                    <div className="border-t border-border-subtle p-3.5 space-y-3.5 bg-surface-base">
                      {/* Sub-header info */}
                      <div className="flex items-center justify-between text-xs text-text-muted pb-1">
                        <span>Duty days and shift hours for {alloc.storeName}</span>
                        <span className="font-semibold text-text-primary">
                          HC Share: {hcFraction} ({alloc.allocationPercent}%)
                        </span>
                      </div>

                      {/* DUTY DAYS CHIPS */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <label className="text-xs font-bold tracking-[0.05em] text-text-secondary">
                            DUTY DAYS
                          </label>
                          <span className="text-[11px] font-medium text-text-muted">
                            {currentDaySet.size} {currentDaySet.size === 1 ? "day" : "days"} assigned
                          </span>
                        </div>

                        <div className="grid grid-cols-7 gap-1.5">
                          {DAYS_OF_WEEK.map((day) => {
                            const isMine = currentDaySet.has(day);
                            const otherOwnerIdx = allocations.findIndex(
                              (a, i) => i !== idx && parseDaysToSet(a.scheduleDays).has(day)
                            );
                            const isOther = otherOwnerIdx >= 0;
                            const isOverlapping = isMine && isOther;
                            const isRest = selectedDayoffs.includes(day);

                            let chipClass = "bg-surface-base border-border-default text-text-secondary hover:bg-surface-hover";
                            let subText = "";

                            if (isRest) {
                              chipClass = "bg-surface-muted border-border-subtle text-text-muted";
                              subText = "Rest";
                            } else if (isOverlapping) {
                              chipClass = "bg-pct-warn-bg border-amber-500 text-pct-warn-text";
                              subText = "⚠️ Overlap";
                            } else if (isMine) {
                              chipClass = `${color.tintBg} ${color.border} ${color.inkText}`;
                              subText = "✓";
                            } else if (isOther) {
                              chipClass = "bg-surface-muted border-border-subtle text-text-muted hover:bg-surface-hover";
                              subText = `In ${otherOwnerIdx + 1}`;
                            }

                            return (
                              <button
                                key={day}
                                type="button"
                                disabled={isRest}
                                onClick={() => handleToggleDutyDay(idx, day)}
                                className={`h-[52px] rounded-[10px] border flex flex-col items-center justify-center gap-0.5 text-xs font-bold transition cursor-pointer select-none disabled:cursor-not-allowed ${chipClass}`}
                              >
                                <span>{day}</span>
                                <span className="text-[10px] font-semibold min-h-[12px]">
                                  {subText}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* SHIFT TIME WINDOW (STEPPERS WITH − AND +) */}
                      <div className="space-y-2">
                        <div className="text-xs font-bold tracking-[0.05em] text-text-secondary">
                          SHIFT TIME WINDOW
                        </div>

                        <div className="flex items-center gap-2.5 flex-wrap">
                          {/* TIME-IN BOX */}
                          <div className="flex items-center border border-border-default rounded-xl overflow-hidden bg-surface-base">
                            <button
                              type="button"
                              aria-label="Time-in 30 minutes earlier"
                              onClick={() => adjustShift(idx, "start", -0.5)}
                              className="w-11 h-11 border-0 bg-surface-subtle hover:bg-surface-hover text-lg font-bold text-text-primary flex items-center justify-center cursor-pointer transition select-none"
                            >
                              −
                            </button>
                            <div className="px-3.5 text-center min-w-[96px]">
                              <div className="text-[10px] text-text-muted font-semibold tracking-wider">
                                TIME-IN
                              </div>
                              <div className="font-mono text-sm font-bold text-text-primary">
                                {fmtLong(start)}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="Time-in 30 minutes later"
                              onClick={() => adjustShift(idx, "start", 0.5)}
                              className="w-11 h-11 border-0 bg-surface-subtle hover:bg-surface-hover text-lg font-bold text-text-primary flex items-center justify-center cursor-pointer transition select-none"
                            >
                              +
                            </button>
                          </div>

                          {/* ARROW */}
                          <span className="text-text-muted font-bold">→</span>

                          {/* TIME-OUT BOX */}
                          <div className="flex items-center border border-border-default rounded-xl overflow-hidden bg-surface-base">
                            <button
                              type="button"
                              aria-label="Time-out 30 minutes earlier"
                              onClick={() => adjustShift(idx, "end", -0.5)}
                              className="w-11 h-11 border-0 bg-surface-subtle hover:bg-surface-hover text-lg font-bold text-text-primary flex items-center justify-center cursor-pointer transition select-none"
                            >
                              −
                            </button>
                            <div className="px-3.5 text-center min-w-[96px]">
                              <div className="text-[10px] text-text-muted font-semibold tracking-wider">
                                TIME-OUT
                              </div>
                              <div className="font-mono text-sm font-bold text-text-primary">
                                {fmtLong(end)}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="Time-out 30 minutes later"
                              onClick={() => adjustShift(idx, "end", 0.5)}
                              className="w-11 h-11 border-0 bg-surface-subtle hover:bg-surface-hover text-lg font-bold text-text-primary flex items-center justify-center cursor-pointer transition select-none"
                            >
                              +
                            </button>
                          </div>

                          {/* DURATION BADGE */}
                          <span
                            className={`text-[12.5px] font-bold ${
                              isBadTime ? "text-danger-text" : "text-text-secondary"
                            }`}
                          >
                            {isBadTime ? "Invalid" : `${fmtH(durationHours)}/day${isOvernight ? " (Overnight)" : ""}`}
                          </span>
                        </div>

                        {/* ERROR NOTICE */}
                        {timeError && (
                          <div className="text-[12.5px] text-danger-text font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                            <span>{timeError}</span>
                          </div>
                        )}

                        {/* APPLY TO ALL */}
                        {allocations.length > 1 && (
                          <div className="pt-0.5">
                            <button
                              type="button"
                              onClick={() => handleApplyTimeToAll(idx)}
                              className="border-0 bg-transparent text-brand-primary hover:opacity-80 text-[12.5px] font-semibold p-0 cursor-pointer underline transition"
                            >
                              Apply this time to all stores
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Total HC Share & Invariant Notice */}
        <div className="pt-2 border-t border-border-subtle space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-text-primary">
              Total Headcount Share:{" "}
              <span className={`font-mono font-bold ${isHcValid ? "text-status-success-text" : "text-danger-text"}`}>
                {isHcValid ? `${Math.round(totalHc / 100)} HC` : `${(totalHc / 100).toFixed(2)} HC`}
              </span>
            </span>
            <span className="text-text-muted">
              {allocations.length} {allocations.length === 1 ? "store allocation" : "store allocations"}
            </span>
          </div>

          <div className="p-2.5 rounded-lg bg-surface-subtle border border-border-default text-[11px] text-text-muted flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-text-muted shrink-0" />
            <span>
              Store assignments, VCodes, and Headcount (HC) Shares are governed strictly by official Plantilla and Movement approvals.
            </span>
          </div>
        </div>

        {/* Error message */}
        {errorMessage && (
          <div className="p-3 bg-danger-bg border border-danger-border rounded-xl text-danger-text text-xs flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-danger-text shrink-0" />
            <span>{errorMessage}</span>
          </div>
        )}

        {/* MODAL FOOTER */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-border-subtle">
          <button
            type="button"
            onClick={resetAll}
            title="Clear all schedule"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border-default hover:bg-surface-hover text-text-secondary transition cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>

          {/* Status badge */}
          <div className={`flex items-center gap-2 text-xs font-bold ${statusTone.text}`}>
            <span className={`w-2 h-2 rounded-full shrink-0 ${statusTone.dot}`} />
            <span>{statusText}</span>
          </div>

          <div className="flex items-center gap-2 self-end sm:self-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 text-xs font-semibold rounded-xl border border-border-default bg-surface-base hover:bg-surface-hover text-text-secondary transition cursor-pointer disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSave}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-xl bg-brand-button hover:bg-brand-button-hover text-brand-button-text shadow-xs transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isSubmitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Save Schedule & Work Terms</span>
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
