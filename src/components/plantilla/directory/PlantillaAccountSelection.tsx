"use client";

import React, { useMemo, useState } from "react";
import {
  Building,
  Share2,
  MoreVertical,
  ArrowRightLeft,
  Archive,
  GitFork,
  Briefcase,
  Plus,
  Table2,
  LayoutGrid,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import { DataState } from "@/components/shared/DataState";
import {
  formatAccountName,
  formatDisplayText,
} from "@/lib/utils/displayText";
import type { PlantillaScopedAccountItem } from "@/lib/queries/plantilla";
import type { AccountSummaryMetric, ArchiveModalAccount } from "./types";

type AccountViewMode = "cards" | "table";
type AccountSortKey = "default" | "name" | "group" | "hc" | "vacant" | "pipeline" | "leave" | "mfr";
type SortDirection = "asc" | "desc";

const VIEW_MODE_STORAGE_KEY = "ohm_plantilla_accounts_view_mode";

function formatGroupLabel(groupName?: string | null): string {
  if (!groupName) return "—";
  const trimmed = groupName.trim();
  if (!trimmed) return "—";
  return trimmed.toLowerCase().startsWith("group")
    ? formatDisplayText(trimmed)
    : `Group ${formatDisplayText(trimmed)}`;
}

function getProgressColors(rate: number) {
  if (rate >= 100) {
    return {
      bar: "bg-pct-good-bar",
      text: "text-pct-good-text",
      track: "bg-surface-muted border border-border-subtle/50",
    };
  }
  if (rate >= 95) {
    return {
      bar: "bg-pct-warn-bar",
      text: "text-pct-warn-text",
      track: "bg-surface-muted border border-border-subtle/50",
    };
  }
  return {
    bar: "bg-pct-bad-bar",
    text: "text-pct-bad-text",
    track: "bg-surface-muted border border-border-subtle/50",
  };
}

function formatFillRate(actual: number, required: number, fillRate: number): string {
  if (required <= 0) return "—";
  if (fillRate >= 100) return "100%";
  if (actual < required && fillRate >= 99.95) return "99.9%";
  return `${fillRate % 1 === 0 ? fillRate : fillRate.toFixed(2)}%`;
}

export interface PlantillaAccountSelectionProps {
  allowedAccounts: PlantillaScopedAccountItem[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  accountSearch: string;
  onAccountSearchChange: (value: string) => void;
  uniqueGroups: { id: string; name: string }[];
  effectiveSelectorGroupId: string;
  onSelectorGroupIdChange: (value: string) => void;
  hasAllScope: boolean;
  getAccountSummary: (accId: string) => AccountSummaryMetric;
  onSelectAccount: (accId: string) => void;
  activeMenuAccountId: string | null;
  setActiveMenuAccountId: (id: string | null | ((prev: string | null) => string | null)) => void;
  onAbsorbClick: (account: { id: string; name: string }) => void;
  onArchiveClick: (account: ArchiveModalAccount) => void;
  canTransferGroup?: boolean;
  onTransferGroupClick?: (account: PlantillaScopedAccountItem) => void;
  canManagePositions?: boolean;
  onManagePositionsClick?: (account: { id: string; name: string }) => void;
  canAddAccount?: boolean;
  onAddAccountClick?: () => void;
}

export function PlantillaAccountSelection({
  allowedAccounts,
  isLoading,
  isError,
  onRetry,
  accountSearch,
  onAccountSearchChange,
  uniqueGroups,
  effectiveSelectorGroupId,
  onSelectorGroupIdChange,
  hasAllScope,
  getAccountSummary,
  onSelectAccount,
  activeMenuAccountId,
  setActiveMenuAccountId,
  onAbsorbClick,
  onArchiveClick,
  canTransferGroup,
  onTransferGroupClick,
  canManagePositions,
  onManagePositionsClick,
  canAddAccount,
  onAddAccountClick,
}: PlantillaAccountSelectionProps) {
  const [viewMode, setViewMode] = useState<AccountViewMode>(() => {
    if (typeof window === "undefined") return "cards";
    try {
      const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
      return saved === "table" || saved === "cards" ? saved : "cards";
    } catch {
      return "cards";
    }
  });
  const [sortKey, setSortKey] = useState<AccountSortKey>("default");
  const [sortDir, setSortDir] = useState<SortDirection>("asc");

  const handleViewModeChange = (mode: AccountViewMode) => {
    setViewMode(mode);
    setActiveMenuAccountId(null);
    try {
      window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
    } catch {
      // Ignore storage write errors in restricted browser contexts
    }
  };

  const handleSort = (key: Exclude<AccountSortKey, "default">) => {
    if (sortKey === key) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "name" || key === "group" || key === "mfr" ? "asc" : "desc");
    }
  };

  const sortedAccounts = useMemo(() => {
    const filtered = allowedAccounts.filter((a) => {
      const matchesSearch = a.name.toLowerCase().includes(accountSearch.toLowerCase());
      const matchesGroup = !effectiveSelectorGroupId || a.groupId === effectiveSelectorGroupId;
      return matchesSearch && matchesGroup;
    });

    const enriched = filtered.map((account) => {
      const summary = getAccountSummary(account.id);
      const actual = Math.round(summary.actual);
      const vacant = Math.round(summary.vacant);
      const hrProcess = Math.round(summary.hrProcess);
      const leave = Math.round(summary.leave);
      const required = Math.round(summary.required);
      const fillRate = required > 0 ? (actual / required) * 100 : 0;

      return {
        ...account,
        actual,
        vacant,
        hrProcess,
        leave,
        required,
        fillRate,
      };
    });

    const dir = sortDir === "asc" ? 1 : -1;

    return enriched.sort((a, b) => {
      const aIsPool = !!a.isPoolAccount || a.name.trim().toLowerCase() === "moses hq";
      const bIsPool = !!b.isPoolAccount || b.name.trim().toLowerCase() === "moses hq";

      // 0. MOSES HQ / Pool Account is ALWAYS pinned to the very front
      if (aIsPool && !bIsPool) return -1;
      if (!aIsPool && bIsPool) return 1;

      if (sortKey !== "default") {
        let cmp = 0;
        switch (sortKey) {
          case "name":
            cmp = a.name.localeCompare(b.name);
            break;
          case "group":
            cmp = formatGroupLabel(a.groupName).localeCompare(formatGroupLabel(b.groupName));
            break;
          case "hc":
            cmp = a.actual - b.actual || a.required - b.required;
            break;
          case "vacant":
            cmp = a.vacant - b.vacant;
            break;
          case "pipeline":
            cmp = a.hrProcess - b.hrProcess;
            break;
          case "leave":
            cmp = a.leave - b.leave;
            break;
          case "mfr": {
            const aRate = a.required > 0 ? a.fillRate : -1;
            const bRate = b.required > 0 ? b.fillRate : -1;
            cmp = aRate - bRate;
            break;
          }
        }
        if (cmp !== 0) return cmp * dir;
        return a.name.localeCompare(b.name);
      }

      const aHasRequirements = a.required > 0;
      const bHasRequirements = b.required > 0;

      // 1. Accounts with active headcount requirements precede accounts with blank MFR
      if (aHasRequirements && !bHasRequirements) return -1;
      if (!aHasRequirements && bHasRequirements) return 1;

      // 2. Both have active requirements: lowest fillRate first
      if (aHasRequirements && bHasRequirements) {
        if (a.fillRate !== b.fillRate) {
          return a.fillRate - b.fillRate;
        }
        // Tie-breaker: higher vacant slots first
        if (b.vacant !== a.vacant) {
          return b.vacant - a.vacant;
        }
      }

      // 3. Alphabetical tie-breaker
      return a.name.localeCompare(b.name);
    });
  }, [allowedAccounts, accountSearch, effectiveSelectorGroupId, getAccountSummary, sortKey, sortDir]);

  const tableTotals = useMemo(() => {
    const groups = new Set<string>();
    let actual = 0;
    let required = 0;
    let vacant = 0;
    let pipeline = 0;
    let leave = 0;

    for (const acc of sortedAccounts) {
      const gLabel = formatGroupLabel(acc.groupName);
      if (gLabel !== "—") groups.add(gLabel);
      actual += acc.actual;
      required += acc.required;
      vacant += acc.vacant;
      pipeline += acc.hrProcess;
      leave += acc.leave;
    }

    const mfr = required > 0 ? Math.round((actual / required) * 100) : 0;

    return {
      accounts: sortedAccounts.length,
      groups: groups.size,
      actual,
      vacant,
      pipeline,
      leave,
      mfr,
    };
  }, [sortedAccounts]);

  if (isLoading) {
    return (
      <DataState
        kind="loading"
        title="Loading Accounts"
        description="Fetching your authorized accounts..."
      />
    );
  }

  if (isError) {
    return (
      <DataState
        kind="error"
        title="Failed to Load Accounts"
        description="An error occurred while fetching your authorized billing accounts."
        onRetry={onRetry}
      />
    );
  }

  if (allowedAccounts.length === 0) {
    return (
      <DataState
        kind="access_denied"
        title="No Authorized Accounts"
        description="Your user profile does not have any active billing account scopes assigned. Access remains restricted."
      />
    );
  }

  const renderActionMenu = (
    account: (typeof sortedAccounts)[number],
    openUpward = false,
  ) => (
    <div className="relative">
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setActiveMenuAccountId((prev) =>
            prev === account.id ? null : account.id,
          );
        }}
        className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition cursor-pointer"
        title="Account Actions"
        aria-label="Account actions menu"
      >
        <MoreVertical className="h-4 w-4" />
      </button>

      {activeMenuAccountId === account.id && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute right-0 ${
            openUpward ? "bottom-full mb-1" : "top-full mt-1"
          } w-44 rounded-xl border border-border-default bg-surface-base p-1.5 shadow-lg z-30 animate-fade-in text-left`}
        >
          <button
            type="button"
            onClick={() => {
              setActiveMenuAccountId(null);
              onAbsorbClick({ id: account.id, name: account.name });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover transition cursor-pointer"
          >
            <ArrowRightLeft className="h-3.5 w-3.5 text-brand-600 shrink-0" />
            <span>Absorb Employees</span>
          </button>
          {canTransferGroup && (
            <button
              type="button"
              onClick={() => {
                setActiveMenuAccountId(null);
                onTransferGroupClick?.(account);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover transition cursor-pointer"
            >
              <GitFork className="h-3.5 w-3.5 text-brand-600 shrink-0" />
              <span>Transfer Group</span>
            </button>
          )}
          {canManagePositions && (
            <button
              type="button"
              onClick={() => {
                setActiveMenuAccountId(null);
                onManagePositionsClick?.({ id: account.id, name: account.name });
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-text-primary hover:bg-surface-hover transition cursor-pointer"
            >
              <Briefcase className="h-3.5 w-3.5 text-brand-600 shrink-0" />
              <span>Manage Positions</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setActiveMenuAccountId(null);
              onArchiveClick({
                id: account.id,
                name: account.name,
                actual: account.actual,
                vacant: account.vacant,
                required: account.required,
                groupName: account.groupName,
              });
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium text-danger-text hover:bg-danger-bg/40 transition cursor-pointer"
          >
            <Archive className="h-3.5 w-3.5 text-danger-text shrink-0" />
            <span>Archive Account</span>
          </button>
        </div>
      )}
    </div>
  );

  const renderSortIcon = (key: Exclude<AccountSortKey, "default">) => {
    if (sortKey !== key) {
      return <ArrowUpDown className="h-3 w-3 text-text-muted/60 shrink-0" />;
    }
    return sortDir === "asc" ? (
      <ArrowUp className="h-3 w-3 text-brand-600 shrink-0" />
    ) : (
      <ArrowDown className="h-3 w-3 text-brand-600 shrink-0" />
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <input
            type="text"
            placeholder="Search accounts..."
            value={accountSearch}
            onChange={(e) => onAccountSearchChange(e.target.value)}
            className="h-10 w-full rounded-lg border border-border-default bg-surface-base px-3 text-sm text-text-primary outline-none focus:border-brand-500 transition-colors"
          />
        </div>
        {uniqueGroups.length > 0 && (
          <select
            value={effectiveSelectorGroupId}
            onChange={(e) => onSelectorGroupIdChange(e.target.value)}
            className="h-10 rounded-lg border border-border-default bg-surface-base px-3 text-sm text-text-primary outline-none focus:border-brand-500 transition-colors"
            aria-label="Filter accounts by group"
          >
            <option value="">{hasAllScope ? "All Groups" : "All Assigned Groups"}</option>
            {uniqueGroups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
        )}
        {(accountSearch || effectiveSelectorGroupId) && (
          <button
            type="button"
            onClick={() => {
              onAccountSearchChange("");
              onSelectorGroupIdChange("");
            }}
            className="text-sm font-semibold text-brand-600 hover:text-brand-700 px-2 cursor-pointer"
          >
            Clear Filters
          </button>
        )}

        <div className="ml-auto flex items-center gap-2.5">
          {/* View switch: Table vs Cards */}
          <div
            className="inline-flex h-10 items-center rounded-lg border border-border-default bg-surface-muted p-0.5"
            role="group"
            aria-label="Account view mode"
          >
            <button
              type="button"
              onClick={() => handleViewModeChange("table")}
              aria-pressed={viewMode === "table"}
              aria-label="Table View"
              title="Table View"
              className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === "table"
                  ? "bg-surface-base text-text-primary shadow-xs"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              <Table2 className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Table</span>
            </button>
            <button
              type="button"
              onClick={() => handleViewModeChange("cards")}
              aria-pressed={viewMode === "cards"}
              aria-label="Cards View"
              title="Cards View"
              className={`inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors cursor-pointer ${
                viewMode === "cards"
                  ? "bg-surface-base text-text-primary shadow-xs"
                  : "text-text-muted hover:text-text-primary"
              }`}
            >
              <LayoutGrid className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">Cards</span>
            </button>
          </div>

          {canAddAccount && onAddAccountClick && (
            <button
              type="button"
              onClick={onAddAccountClick}
              className="inline-flex h-10 items-center gap-1.5 rounded-lg bg-brand-button px-3.5 py-2 text-xs font-semibold text-brand-button-text shadow-xs hover:bg-brand-button-hover transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5 shrink-0" />
              <span>Add Account</span>
            </button>
          )}
        </div>
      </div>

      {sortedAccounts.length === 0 ? (
        <DataState
          kind="empty"
          title="No accounts match search"
          description="Try searching with a different term."
        />
      ) : viewMode === "table" ? (
        <div className="rounded-xl border border-border-default bg-surface-base shadow-2xs overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-left">
            <thead>
              <tr className="border-b border-border-default bg-surface-muted/60 text-[11px] font-semibold uppercase tracking-wider text-text-secondary">
                <th className="py-3 pl-4 pr-3">
                  <button
                    type="button"
                    onClick={() => handleSort("name")}
                    className="inline-flex items-center gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>Account ({tableTotals.accounts})</span>
                    {renderSortIcon("name")}
                  </button>
                </th>
                <th className="py-3 px-3">
                  <button
                    type="button"
                    onClick={() => handleSort("group")}
                    className="inline-flex items-center gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>Group ({tableTotals.groups})</span>
                    {renderSortIcon("group")}
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => handleSort("hc")}
                    className="inline-flex items-center justify-end gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>HC ({tableTotals.actual.toLocaleString()})</span>
                    {renderSortIcon("hc")}
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => handleSort("vacant")}
                    className="inline-flex items-center justify-end gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>Vacant ({tableTotals.vacant.toLocaleString()})</span>
                    {renderSortIcon("vacant")}
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => handleSort("pipeline")}
                    className="inline-flex items-center justify-end gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>Pipeline ({tableTotals.pipeline.toLocaleString()})</span>
                    {renderSortIcon("pipeline")}
                  </button>
                </th>
                <th className="py-3 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => handleSort("leave")}
                    className="inline-flex items-center justify-end gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>Leave ({tableTotals.leave.toLocaleString()})</span>
                    {renderSortIcon("leave")}
                  </button>
                </th>
                <th className="py-3 px-3 w-44">
                  <button
                    type="button"
                    onClick={() => handleSort("mfr")}
                    className="inline-flex items-center gap-1.5 hover:text-text-primary transition-colors cursor-pointer"
                  >
                    <span>MFR ({tableTotals.mfr}%)</span>
                    {renderSortIcon("mfr")}
                  </button>
                </th>
                <th className="py-3 pl-3 pr-4 text-right w-14">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-subtle text-sm">
              {sortedAccounts.map((account, idx) => {
                const colors = getProgressColors(account.fillRate);
                const openUpward = sortedAccounts.length > 3 && idx >= sortedAccounts.length - 2;

                return (
                  <tr
                    key={account.id}
                    tabIndex={0}
                    onClick={() => onSelectAccount(account.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onSelectAccount(account.id);
                      }
                    }}
                    className="group hover:bg-surface-hover/60 focus:outline-none focus:bg-surface-hover/70 transition-colors cursor-pointer"
                  >
                    <td className="py-3 pl-4 pr-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className={`shrink-0 rounded-lg p-2 ${
                            account.isPoolAccount
                              ? "bg-surface-muted text-brand-primary border border-border-default"
                              : "bg-brand-50/60 text-brand-primary"
                          }`}
                        >
                          {account.isPoolAccount ? (
                            <Share2 className="h-4 w-4" />
                          ) : (
                            <Building className="h-4 w-4" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-bold text-text-primary truncate">
                              {formatAccountName(account.name)}
                            </span>
                            {account.isPoolAccount ? (
                              <span className="inline-flex shrink-0 items-center rounded-full bg-surface-muted border border-border-default px-2 py-0.5 text-[11px] font-semibold text-text-primary">
                                Pool
                              </span>
                            ) : (
                              account.required > 0 &&
                              account.fillRate < 80 && (
                                <span className="inline-flex shrink-0 items-center rounded-full bg-surface-muted border border-border-default px-2 py-0.5 text-[11px] font-semibold text-text-secondary">
                                  Warning
                                </span>
                              )
                            )}
                          </div>
                          {account.isPoolAccount && (
                            <p className="text-[10px] font-semibold text-text-secondary tracking-wider">
                              Workforce Pool Inside Plantilla
                            </p>
                          )}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-xs text-text-secondary whitespace-nowrap">
                      {account.isPoolAccount ? "—" : formatGroupLabel(account.groupName)}
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums whitespace-nowrap">
                      <strong className="text-text-primary font-bold">{account.actual}</strong>
                      <span className="text-text-secondary">/{account.required}</span>
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums whitespace-nowrap">
                      {account.isPoolAccount ? (
                        <span
                          className={account.vacant > 0 ? "font-bold text-text-primary" : "text-text-secondary"}
                          title="Workforce Pool open slots (excluded from regular client Vacancy / CENCOM counts)"
                        >
                          {account.vacant}{" "}
                          <span className="text-[10px] font-medium text-text-secondary">(Pool)</span>
                        </span>
                      ) : (
                        <span className={account.vacant > 0 ? "font-bold text-text-primary" : "text-text-secondary"}>
                          {account.vacant}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums whitespace-nowrap text-text-secondary">
                      {account.isPoolAccount ? (
                        "—"
                      ) : (
                        <span className={account.hrProcess > 0 ? "font-semibold text-text-primary" : ""}>
                          {account.hrProcess}
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-3 text-right text-xs tabular-nums whitespace-nowrap text-text-secondary">
                      {account.leave > 0 ? (
                        <span className="font-semibold text-text-primary">{account.leave}</span>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="py-3 px-3">
                      {account.isPoolAccount ? (
                        <span className="text-xs text-text-muted">—</span>
                      ) : (
                        <div className="flex items-center gap-2.5">
                          <div
                            className={`relative flex-1 h-2 rounded-full overflow-hidden ${
                              account.required > 0
                                ? colors.track
                                : "bg-surface-muted border border-border-subtle/50"
                            }`}
                          >
                            {account.required > 0 && (
                              <div
                                className={`absolute left-0 top-0 h-full rounded-full transition-all duration-500 ${colors.bar}`}
                                style={{ width: `${Math.min(100, account.fillRate)}%` }}
                              />
                            )}
                          </div>
                          <span
                            className={`text-xs font-semibold tabular-nums shrink-0 w-12 text-right ${
                              account.required > 0 ? colors.text : "text-text-muted"
                            }`}
                          >
                            {formatFillRate(account.actual, account.required, account.fillRate)}
                          </span>
                        </div>
                      )}
                    </td>
                    <td className="py-3 pl-3 pr-4 text-right">
                      <div className="inline-flex justify-end">
                        {renderActionMenu(account, openUpward)}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {sortedAccounts.map((account) => {
            const colors = getProgressColors(account.fillRate);

            return (
              <div
                key={account.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelectAccount(account.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    onSelectAccount(account.id);
                  }
                }}
                className="group relative flex w-full items-start gap-4 rounded-xl border border-border-default bg-surface-base p-5 text-left transition-all duration-300 hover:-translate-y-0.5 hover:border-brand-primary hover:shadow-md focus:outline-none focus:ring-2 focus:ring-brand-primary focus:ring-offset-2 cursor-pointer"
              >
                <div
                  className={`shrink-0 rounded-lg p-2.5 ${
                    account.isPoolAccount
                      ? "bg-surface-muted text-brand-primary border border-border-default"
                      : "bg-brand-50/60 text-brand-primary"
                  }`}
                >
                  {account.isPoolAccount ? (
                    <Share2 className="h-5 w-5" />
                  ) : (
                    <Building className="h-5 w-5" />
                  )}
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-text-primary truncate">
                        {!account.isPoolAccount && account.groupName && (
                          <span className="text-text-secondary font-normal text-sm mr-1">
                            {formatGroupLabel(account.groupName)} •
                          </span>
                        )}
                        {formatAccountName(account.name)}
                      </h3>
                      {account.isPoolAccount && (
                        <p className="text-[10px] font-bold text-text-secondary tracking-wider mt-0.5">
                          Workforce Pool Inside Plantilla
                        </p>
                      )}
                    </div>

                    <div className="shrink-0 flex items-center gap-1.5">
                      {account.isPoolAccount ? (
                        <span className="inline-flex items-center rounded-full bg-surface-muted border border-border-default px-2 py-0.5 text-xs font-semibold text-text-primary">
                          Pool
                        </span>
                      ) : (
                        account.required > 0 && account.fillRate < 80 && (
                          <span className="inline-flex items-center rounded-full bg-surface-muted border border-border-default px-2 py-0.5 text-xs font-semibold text-text-secondary">
                            Warning
                          </span>
                        )
                      )}

                      {renderActionMenu(account)}
                    </div>
                  </div>

                  <div className="mt-2.5 text-xs text-text-secondary flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span>
                      HC <strong className="text-text-primary font-bold">{account.actual}</strong>/
                      <strong className="text-text-primary font-bold">{account.required}</strong>
                    </span>
                    <span className="text-text-secondary/40">•</span>
                    <span
                      title={
                        account.isPoolAccount
                          ? "Workforce Pool open slots (excluded from regular client Vacancy / CENCOM counts)"
                          : undefined
                      }
                    >
                      {account.isPoolAccount ? "Pool Open" : "Vacant"}{" "}
                      <strong className="text-text-primary font-bold">{account.vacant}</strong>
                    </span>
                    {!account.isPoolAccount && (
                      <>
                        <span className="text-text-secondary/40">•</span>
                        <span>
                          Pipeline <strong className="text-text-primary font-bold">{account.hrProcess}</strong>
                        </span>
                      </>
                    )}
                    {account.leave > 0 && (
                      <>
                        <span className="text-text-secondary/40">•</span>
                        <span>
                          Leave <strong className="text-text-primary font-bold">{account.leave}</strong>
                        </span>
                      </>
                    )}
                  </div>

                  {!account.isPoolAccount && (
                    <div className="mt-3.5 flex items-center gap-3">
                      <span className="text-[10px] font-bold text-text-secondary shrink-0 w-8">
                        MFR
                      </span>
                      <div
                        className={`relative flex-1 h-2 rounded-full overflow-hidden ${
                          account.required > 0 ? colors.track : "bg-surface-muted border border-border-subtle/50"
                        }`}
                      >
                        {account.required > 0 && (
                          <div
                            className={`absolute left-0 top-0 h-full rounded-full transition-all duration-500 ${colors.bar}`}
                            style={{ width: `${Math.min(100, account.fillRate)}%` }}
                          />
                        )}
                      </div>
                      <span
                        className={`text-xs font-semibold shrink-0 text-right ${
                          account.required > 0 ? colors.text : "text-text-muted"
                        }`}
                      >
                        {formatFillRate(account.actual, account.required, account.fillRate)}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
