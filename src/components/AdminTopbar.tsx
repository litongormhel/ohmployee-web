"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  Sparkles,
  Sun,
  Moon,
  RefreshCw,
  Search,
  Bell,
  Settings,
  LogOut,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { getActiveModule, type WebModule } from "@/lib/modules";
import { useUnreadNotificationsCount } from "@/lib/queries/notifications";
import { useTheme } from "@/providers/ThemeProvider";

type AdminTopbarProps = {
  visibleModules: WebModule[];
  moduleCapabilities: Record<string, string[]>;
  userName?: string;
  userRole?: string;
  isSidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  onOpenOhmni?: () => void;
  onOpenGlobalSearch?: () => void;
  onOpenSwitchRole?: () => void;
  isActingRole?: boolean;
};

function getCapabilitySummary(moduleKey: string, capabilities: Record<string, string[]>) {
  const capabilityCount = capabilities[moduleKey]?.length ?? 0;

  return capabilityCount > 0
    ? `${capabilityCount} capabilities available`
    : "No module actions available";
}

export function AdminTopbar({
  visibleModules,
  moduleCapabilities,
  userName = "Admin",
  userRole = "Super admin",
  isSidebarCollapsed = false,
  onToggleSidebar,
  onOpenOhmni,
  onOpenGlobalSearch,
  onOpenSwitchRole,
  isActingRole = false,
}: AdminTopbarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeModule = getActiveModule(pathname, visibleModules);
  const { resolvedTheme, setTheme } = useTheme();
  const { data: unreadNotificationsCount = 0 } = useUnreadNotificationsCount();
  const hasSettings = visibleModules.some((m) => m.key === "settings");
  const hasNotifications = visibleModules.some((m) => m.key === "notifications");

  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const toggleTheme = () => {
    setTheme(resolvedTheme === "dark" ? "light" : "dark");
  };

  const logout = async () => {
    setMenuOpen(false);
    queryClient.cancelQueries();
    queryClient.clear();
    try {
      localStorage.setItem("ohmployee_theme_mode", "light");
      window.dispatchEvent(new Event("ohmployee-theme-change"));
    } catch {}
    const supabase = createClient();
    await supabase.auth.signOut();
    router.replace("/login");
    router.refresh();
  };

  return (
    <header className="sticky top-0 z-20 border-b border-[var(--line)] bg-[var(--bg)]">
      <div className="flex min-h-13 items-center justify-between gap-3 px-4 py-2">
        <div className="flex items-center gap-2.5 min-w-0">
          {onToggleSidebar && (
            <button
              type="button"
              onClick={onToggleSidebar}
              title={isSidebarCollapsed ? "Show Sidebar (Ctrl+B)" : "Hide Sidebar (Ctrl+B)"}
              aria-label={isSidebarCollapsed ? "Show Sidebar" : "Hide Sidebar"}
              className="hidden lg:inline-flex items-center justify-center rounded-lg border border-[var(--line)] bg-[var(--card)] p-1.5 text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--soft)] transition cursor-pointer"
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen size={16} aria-hidden="true" />
              ) : (
                <PanelLeftClose size={16} aria-hidden="true" />
              )}
            </button>
          )}
          <Link
            href="/vacancy"
            className="hidden sm:inline text-xs font-semibold text-text-muted shrink-0 hover:text-text-primary"
          >
            Admin panel
          </Link>
          <span className="hidden sm:inline text-text-muted/60 text-xs shrink-0">/</span>
          <h1 className="text-sm font-bold text-text-primary truncate min-w-0">
            {activeModule.title}
          </h1>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
          {onOpenGlobalSearch && (
            <button
              type="button"
              onClick={onOpenGlobalSearch}
              title="Search records (⌘K / Ctrl+K)"
              aria-label="Search records"
              className="flex items-center justify-center rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <Search size={16} aria-hidden="true" />
            </button>
          )}

          {hasNotifications && (
            <Link
              href="/notifications"
              title={
                unreadNotificationsCount > 0
                  ? `Notifications (${unreadNotificationsCount} unread)`
                  : "Notifications"
              }
              aria-label="Notifications"
              className="relative flex items-center justify-center rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--text)] transition cursor-pointer"
            >
              <Bell size={16} aria-hidden="true" />
              {unreadNotificationsCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] rounded-full bg-brand-600 px-1 py-0.2 text-center text-[10px] font-bold leading-tight text-white">
                  {unreadNotificationsCount > 99 ? "99+" : unreadNotificationsCount}
                </span>
              )}
            </Link>
          )}

          {onOpenSwitchRole && (
            <button
              type="button"
              onClick={onOpenSwitchRole}
              title={isActingRole ? "Switch Role (Acting Mode Active)" : "Switch Role"}
              aria-label="Switch Role"
              className={`relative flex items-center justify-center rounded-lg p-1.5 transition cursor-pointer ${
                isActingRole
                  ? "text-amber-600 dark:text-amber-400 bg-amber-500/10 hover:bg-amber-500/20"
                  : "text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--text)]"
              }`}
            >
              <RefreshCw size={16} aria-hidden="true" />
              {isActingRole && (
                <span className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-amber-500" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={toggleTheme}
            title={resolvedTheme === "dark" ? "Switch to Light Mode" : "Switch to Dark Mode"}
            aria-label="Toggle theme mode"
            className="flex items-center justify-center rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--text)] transition cursor-pointer"
          >
            {resolvedTheme === "dark" ? (
              <Moon size={16} aria-hidden="true" />
            ) : (
              <Sun size={16} aria-hidden="true" />
            )}
          </button>

          {onOpenOhmni && (
            <button
              type="button"
              onClick={onOpenOhmni}
              title="Ask OHMni AI Co-Pilot"
              className="flex lg:hidden items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800 hover:bg-amber-100 transition cursor-pointer"
            >
              <Sparkles size={12} className="text-amber-600" />
              <span>OHMni</span>
            </button>
          )}

          <nav className="flex lg:hidden max-w-[32vw] gap-2 overflow-x-auto no-scrollbar scrollbar-none">
          {visibleModules.map((module) => {
            const isActive = activeModule.href === module.href;

            return (
              <Link
                key={module.href}
                href={module.href}
                title={getCapabilitySummary(module.key, moduleCapabilities)}
                className={`whitespace-nowrap rounded-[8px] px-3 py-1.5 text-xs transition ${
                  isActive
                    ? "bg-[var(--soft)] text-[var(--text)] font-semibold border border-[var(--line)]"
                    : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--soft)]"
                }`}
              >
                {module.title}
              </Link>
            );
          })}
        </nav>

          {/* User Profile Dropdown (Settings + Logout) */}
          <div className="relative ml-1 pl-2 border-l border-[var(--line)]" ref={menuRef}>
            <button
              type="button"
              onClick={() => setMenuOpen((prev) => !prev)}
              aria-expanded={menuOpen}
              aria-haspopup="menu"
              className="flex items-center gap-2 rounded-lg px-2 py-1 text-left hover:bg-[var(--soft)] transition cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <div className="hidden sm:block text-right leading-tight max-w-[150px]">
                <b className="block truncate text-[12.5px] font-semibold text-[var(--text)]">
                  {userName}
                </b>
                <span className="block truncate text-[11px] text-[var(--muted)]">
                  {userRole}
                </span>
              </div>
              <ChevronDown
                size={14}
                className={`text-[var(--muted)] transition-transform ${menuOpen ? "rotate-180" : ""}`}
                aria-hidden="true"
              />
            </button>

            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 mt-1.5 w-48 rounded-xl border border-[var(--line)] bg-[var(--card)] p-1.5 shadow-lg z-50"
              >
                <div className="sm:hidden px-2.5 py-1.5 border-b border-[var(--line)] mb-1">
                  <b className="block truncate text-xs font-semibold text-[var(--text)]">
                    {userName}
                  </b>
                  <span className="block truncate text-[11px] text-[var(--muted)]">
                    {userRole}
                  </span>
                </div>
                {hasSettings && (
                  <Link
                    href="/settings"
                    role="menuitem"
                    onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text)] hover:bg-[var(--soft)] transition"
                  >
                    <Settings size={14} className="text-[var(--muted)]" aria-hidden="true" />
                    <span>Settings</span>
                  </Link>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={logout}
                  className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-[var(--soft)] transition cursor-pointer text-left"
                >
                  <LogOut size={14} aria-hidden="true" />
                  <span>Sign Out</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
