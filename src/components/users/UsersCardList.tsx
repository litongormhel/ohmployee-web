"use client";

import {
  User as UserIcon,
  Lock,
  Power,
  KeyRound,
  Archive,
  Bell,
  Mail,
  Shield,
} from "lucide-react";
import { formatPersonName } from "@/lib/utils/displayText";
import { TablePagination } from "@/components/shared/TablePagination";
import type { UsersTableProps } from "./UsersTable";

function getDaysSince(isoDate: string | null | undefined): number | null {
  if (!isoDate) return null;
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return null;
  return Math.floor((Date.now() - ts) / (1000 * 60 * 60 * 24));
}

export function UsersCardList({
  users,
  selectedUser,
  onSelectUser,
  isLoading = false,
  canManageUser,
  page,
  pageSize,
  totalCount,
  onPageChange,
  onPageSizeChange,
  onToggleStatus,
  onResetPassword,
  onArchiveUser,
  isSuperAdmin = false,
  lastLoginMap,
  onNotifyDormant,
}: UsersTableProps) {
  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-border-default bg-surface-base p-12 text-center">
        <div className="h-7 w-7 animate-spin rounded-full border-2 border-brand-primary border-t-transparent" />
        <p className="mt-3 text-sm font-medium text-text-secondary">Loading directory users...</p>
      </div>
    );
  }

  if (totalCount === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-xl border border-border-default bg-surface-base p-12 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-surface-muted text-text-muted">
          <UserIcon className="h-6 w-6" />
        </div>
        <p className="mt-3 text-sm font-semibold text-text-primary">No users found</p>
        <p className="mt-1 text-xs text-text-secondary">
          Try adjusting your search or filter criteria.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {users.map((u) => {
          const isSelected = selectedUser?.id === u.id;
          const isActive = u.status === "Active";
          const manageable = canManageUser(u);
          const lastLoginIso = lastLoginMap?.[u.id] ?? null;
          const daysSinceLogin = getDaysSince(lastLoginIso);
          const isDormant = isActive && daysSinceLogin !== null && daysSinceLogin >= 15;
          const scopeLabel =
            u.scopes && u.scopes.length > 0
              ? u.scopes.map((s) => (s.accountName ? `${s.groupName} (${s.accountName})` : s.groupName)).join(", ")
              : "No scopes assigned";

          return (
            <div
              key={u.id}
              onClick={() => onSelectUser(u)}
              className={`group relative flex cursor-pointer flex-col justify-between rounded-xl border p-3.5 transition ${
                isSelected
                  ? "border-brand-primary bg-brand-primary/5 shadow-sm"
                  : "border-border-default bg-surface-base hover:border-brand-primary/40 hover:bg-surface-hover/50 hover:shadow-xs"
              }`}
            >
              {/* Top Row: Status + Dormant + Actions */}
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                        isActive
                          ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                          : "bg-rose-500/10 text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isActive ? "bg-emerald-500" : "bg-rose-500"
                        }`}
                      />
                      {u.status}
                    </span>

                    {isDormant && (
                      <span
                        title={`Inactive for ${daysSinceLogin} days`}
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-600 dark:text-amber-400"
                      >
                        {daysSinceLogin}d idle
                      </span>
                    )}
                  </div>

                  {/* Compact Icon Actions */}
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    {!manageable ? (
                      <span
                        title="Protected role"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-text-muted"
                      >
                        <Lock className="h-3.5 w-3.5" />
                      </span>
                    ) : (
                      <>
                        {isDormant && onNotifyDormant && (
                          <button
                            type="button"
                            onClick={() => onNotifyDormant(u)}
                            title="Send 1-time dormant alert"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-500/10 text-amber-600 transition hover:bg-amber-500/20 cursor-pointer"
                          >
                            <Bell className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onToggleStatus && (
                          <button
                            type="button"
                            onClick={() => onToggleStatus(u)}
                            title={isActive ? "Deactivate user" : "Activate user"}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-subtle text-text-secondary transition hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                          >
                            <Power className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onResetPassword && (
                          <button
                            type="button"
                            onClick={() => onResetPassword(u)}
                            title="Reset password"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-surface-subtle text-text-secondary transition hover:bg-surface-hover hover:text-text-primary cursor-pointer"
                          >
                            <KeyRound className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {isSuperAdmin && onArchiveUser && (
                          <button
                            type="button"
                            onClick={() => onArchiveUser(u)}
                            title="Archive user"
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-rose-500/10 text-rose-600 transition hover:bg-rose-500/20 cursor-pointer"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Name & Email */}
                <div className="mt-2.5">
                  <h3 className="line-clamp-2 text-sm font-semibold leading-snug text-text-primary">
                    {formatPersonName(u.fullName) || u.email}
                  </h3>
                  <p className="mt-0.5 flex items-center gap-1 truncate text-xs text-text-secondary">
                    <Mail className="h-3 w-3 shrink-0 text-text-muted" />
                    <span className="truncate">{u.email}</span>
                  </p>
                </div>

                {/* Role & Scopes */}
                <div className="mt-3 space-y-1.5">
                  <div className="flex items-center gap-1.5">
                    <Shield className="h-3.5 w-3.5 shrink-0 text-brand-primary" />
                    <span className="inline-flex items-center rounded-md border border-border-default bg-surface-subtle px-2 py-0.5 text-[11px] font-semibold text-text-primary">
                      {u.roleName || "Unassigned"}
                    </span>
                  </div>
                  <p className="line-clamp-2 text-[11px] text-text-secondary" title={scopeLabel}>
                    {scopeLabel}
                  </p>
                </div>
              </div>

              {/* Footer */}
              <div className="mt-3 flex items-center justify-between border-t border-border-default/60 pt-2 text-[11px] text-text-muted">
                <span>
                  {lastLoginIso
                    ? `Last login: ${new Date(lastLoginIso).toLocaleDateString()}`
                    : "Never logged in"}
                </span>
                <span className="font-medium text-brand-primary opacity-0 transition group-hover:opacity-100">
                  View →
                </span>
              </div>
            </div>
          );
        })}
      </div>

      <TablePagination
        page={page}
        pageSize={pageSize}
        totalCount={totalCount}
        pageSizeOptions={[12, 24, 48]}
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
        isLoading={isLoading}
      />
    </div>
  );
}
