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
  return (
    <div
      className={
        className ||
        "grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-3 mb-3 max-w-full"
      }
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