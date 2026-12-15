import React from "react";
import { VacancyCard } from "./VacancyCard";

export type VacancyCardListProps = {
  rows: import("@/lib/queries/vacancy").VacancyListItem[];
  status?: string;
  onSelect: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onAddApplicant?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onAdvancePipeline?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onMarkHired?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  onWithdrawClosure?: (row: import("@/lib/queries/vacancy").VacancyListItem) => void;
  className?: string;
};

function getCardColumnCount(): number {
  const width = typeof window !== "undefined" ? window.innerWidth : 1200;
  if (width >= 1500) return 5;
  if (width >= 1200) return 4;
  if (width >= 900) return 3;
  if (width >= 600) return 2;
  return 1;
}

export function VacancyCardList({
  rows,
  status,
  onSelect,
  onAddApplicant,
  onAdvancePipeline,
  onMarkHired,
  onWithdrawClosure,
  className,
}: VacancyCardListProps) {
  const colCount = getCardColumnCount();
  const rowStyle = {
    display: "grid",
    gridTemplateColumns: `repeat(${colCount}, 1fr)`,
    gap: "0.75rem",
    marginBottom: "0.75rem",
    maxWidth: "100%",
  };

  return (
    <div
      style={rowStyle}
      className={className || "space-y-2"}
    >
      {rows.map((row, index) => (
        <VacancyCard
          key={`${row.id}-${row.applicantId ?? index}`}
          row={row}
          status={status}
          onSelect={onSelect}
          onAddApplicant={onAddApplicant}
          onAdvancePipeline={onAdvancePipeline}
          onMarkHired={onMarkHired}
          onWithdrawClosure={onWithdrawClosure}
        />
      ))}
    </div>
  );
}