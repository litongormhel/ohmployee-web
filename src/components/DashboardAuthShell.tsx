"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AdminTopbar } from "@/components/AdminTopbar";
import { SwitchRoleModal } from "@/components/more/SwitchRoleModal";
import { Sidebar } from "@/components/Sidebar";
import { IdleWarningModal } from "@/components/IdleWarningModal";
import { OhmniDrawer } from "@/components/ohmni/OhmniDrawer";
import { GlobalSearchModal } from "@/components/global-search/GlobalSearchModal";
import { ForceChangePasswordModal } from "@/components/settings/ForceChangePasswordModal";
import { useIdleTimer } from "@/hooks/useIdleTimer";
import { useMotionLevel } from "@/hooks/useMotionLevel";
import {
  getVisibleModules,
  loadCurrentUserContext,
  type WebBlockedAccess,
  type WebCurrentUserContext,
} from "@/lib/auth";
import { getMatchedModule } from "@/lib/modules";
import { isModuleAllowedForUser, hasFullAccess, isOwner, getRoleLevel } from "@/lib/rbac";
import { createClient } from "@/lib/supabase/client";
import { useActiveActingSession, useStopActingSession } from "@/lib/queries/more";

// ── Idle timer inner shell ─────────────────────────────────────────────────────

/**
 * Inner component rendered only when a user is confirmed authenticated.
 * Owns the idle timer and warning modal so they only run for authenticated sessions.
 */
function AuthenticatedShell({
  currentUser,
  children,
}: {
  currentUser: WebCurrentUserContext;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const motionLevel = useMotionLevel();
  const [idleWarningOpen, setIdleWarningOpen] = useState(false);
  const [isOhmniOpen, setIsOhmniOpen] = useState(false);
  const [isGlobalSearchOpen, setIsGlobalSearchOpen] = useState(false);
  const [isSwitchRoleOpen, setIsSwitchRoleOpen] = useState(false);
  const [mustChangePassword, setMustChangePassword] = useState(
    Boolean(currentUser.mustChangePassword)
  );
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return localStorage.getItem("ohmployee_sidebar_collapsed") === "true";
    } catch {
      return false;
    }
  });

  const toggleSidebar = useCallback(() => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("ohmployee_sidebar_collapsed", String(next));
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) {
          return;
        }
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleSidebar]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Toggle Global Search on Cmd+K or Ctrl+K
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsGlobalSearchOpen((prev) => !prev);
      }
      // Toggle OHMni Co-Pilot on Cmd+J or Ctrl+J
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "j") {
        e.preventDefault();
        setIsOhmniOpen((prev) => !prev);
      }
      // Escape closes open drawer or modal
      if (e.key === "Escape") {
        if (isGlobalSearchOpen) {
          setIsGlobalSearchOpen(false);
        } else if (isOhmniOpen) {
          setIsOhmniOpen(false);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isGlobalSearchOpen, isOhmniOpen]);

  const { data: activeActingSession } = useActiveActingSession();
  const stopActingMutation = useStopActingSession();

  const handleStopActing = useCallback(async () => {
    try {
      await stopActingMutation.mutateAsync();
    } catch (err) {
      console.error("[acting_session] Failed to stop acting session:", err);
    }
  }, [stopActingMutation]);

  const visibleModules = useMemo(
    () => getVisibleModules(currentUser),
    [currentUser],
  );

  const matchedModule = useMemo(
    () => getMatchedModule(pathname),
    [pathname],
  );

  const canViewActiveModule = useMemo(() => {
    if (!matchedModule) {
      return true;
    }
    // RBAC module is exclusively for Super Admin (Level 100)
    if (matchedModule.key === "rbac") {
      return Boolean(currentUser && (isOwner(currentUser) || getRoleLevel(currentUser) >= 100));
    }
    // Administrative Universal Immunity: Super Admin & Head Admin can ALWAYS view any matched module
    if (currentUser && (hasFullAccess(currentUser) || isOwner(currentUser) || getRoleLevel(currentUser) >= 90)) {
      return true;
    }
    const isVisibleInList = visibleModules.some(
      (module) => module.key === matchedModule.key,
    );
    const isAllowedByRbac = isModuleAllowedForUser(matchedModule.key, currentUser);
    return isVisibleInList && isAllowedByRbac;
  }, [matchedModule, visibleModules, currentUser]);

  useEffect(() => {
    if (visibleModules.length > 0 && !canViewActiveModule) {
      const fallbackTarget = visibleModules[0]?.href ?? "/dashboard";
      if (pathname !== fallbackTarget) {
        router.replace(fallbackTarget);
      }
    }
  }, [canViewActiveModule, pathname, router, visibleModules]);

  // Perform idle logout: sign out from Supabase then redirect to login.
  // Do NOT use router.replace here before signOut — let signOut complete first.
  const handleIdleLogout = useCallback(async () => {
    setIdleWarningOpen(false);
    try {
      queryClient.cancelQueries();
      queryClient.clear();
      try {
        localStorage.setItem("ohmployee_theme_mode", "light");
        window.dispatchEvent(new Event("ohmployee-theme-change"));
      } catch {}
      const supabase = createClient();
      await supabase.auth.signOut();
    } finally {
      router.replace("/login");
    }
  }, [queryClient, router]);

  // Wire the idle timer. Only document-level user events reset the clock.
  // React Query refetches, Supabase realtime, and API fetches must NOT
  // call resetTimers — they are not user activity.
  const { resetTimers } = useIdleTimer({
    onWarn: () => setIdleWarningOpen(true),
    onLogout: handleIdleLogout,
  });

  const handleStaySignedIn = useCallback(() => {
    setIdleWarningOpen(false);
    resetTimers();
  }, [resetTimers]);

  if (visibleModules.length === 0) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6">
        <section className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] p-6 shadow-xs">
          <p className="text-xs font-semibold tracking-[0.18em] text-[var(--text-muted)]">
            OHMployee Web
          </p>
          <h1 className="mt-3 text-xl font-semibold text-[var(--foreground)]">
            No Module Access
          </h1>
          <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
            Your account is verified, but no web workspace modules are assigned to your role.
            Please contact an administrator to provision access.
          </p>
          <div className="mt-6">
            <button
              type="button"
              onClick={handleIdleLogout}
              className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] px-4 py-2.5 text-sm font-semibold text-[var(--foreground)] shadow-xs hover:bg-[var(--surface-muted)] cursor-pointer transition-colors"
            >
              Sign Out
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!canViewActiveModule) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6 text-sm font-medium text-[var(--text-muted)]">
        Redirecting to authorized module...
      </div>
    );
  }

  return (
    <>
      <IdleWarningModal
        isOpen={idleWarningOpen}
        onStaySignedIn={handleStaySignedIn}
        onSignOut={handleIdleLogout}
      />
      <div className="flex min-h-screen bg-[var(--background)]">
        <Sidebar
          visibleModules={visibleModules}
          moduleCapabilities={currentUser.moduleCapabilities}
          isCollapsed={isSidebarCollapsed}
          onOpenOhmni={() => setIsOhmniOpen(true)}
          onOpenGlobalSearch={() => setIsGlobalSearchOpen(true)}
        />
        <div className="flex min-w-0 flex-1 flex-col">
          <AdminTopbar
            visibleModules={visibleModules}
            moduleCapabilities={currentUser.moduleCapabilities}
            userName={currentUser.displayName || currentUser.email || "Admin"}
            userRole={currentUser.roleName || currentUser.roleKey || "Super admin"}
            isSidebarCollapsed={isSidebarCollapsed}
            onToggleSidebar={toggleSidebar}
            onOpenOhmni={() => setIsOhmniOpen(true)}
            onOpenGlobalSearch={() => setIsGlobalSearchOpen(true)}
            onOpenSwitchRole={
              (currentUser.roleLevel ?? 0) >= 100 ||
              Boolean(activeActingSession && !activeActingSession.isExpired)
                ? () => setIsSwitchRoleOpen(true)
                : undefined
            }
            isActingRole={Boolean(activeActingSession && !activeActingSession.isExpired)}
          />
          {activeActingSession && !activeActingSession.isExpired && (
            <div className="bg-[var(--surface-sunken)] text-[var(--foreground)] px-4 py-2 text-xs font-semibold flex items-center justify-between border-b border-[var(--border-subtle)] shadow-xs z-10">
              <div className="flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-[var(--foreground)] animate-pulse" />
                <span>
                  ACTING MODE ACTIVE: Previewing scoped access as <strong>{activeActingSession.actingRole}</strong>
                  {activeActingSession.reason ? ` (“${activeActingSession.reason}”)` : ""}
                </span>
              </div>
              <button
                type="button"
                onClick={handleStopActing}
                disabled={stopActingMutation.isPending}
                className="px-2.5 py-1 rounded-md bg-brand-button text-brand-button-text text-xs font-bold hover:bg-brand-button-hover transition-colors shadow-2xs cursor-pointer"
              >
                Revert to Super Admin
              </button>
            </div>
          )}
          <main
            key={pathname}
            className={`flex-1 overflow-auto ${
              motionLevel === "off" ? "" : "page-enter"
            }`}
          >
            <div className="w-full px-4 py-5 sm:px-5 lg:px-6 2xl:px-8">
              {children}
            </div>
          </main>
        </div>
        <OhmniDrawer
          isOpen={isOhmniOpen}
          onClose={() => setIsOhmniOpen(false)}
          currentUser={currentUser}
        />
        <GlobalSearchModal
          isOpen={isGlobalSearchOpen}
          onClose={() => setIsGlobalSearchOpen(false)}
          onOpenOhmni={() => {
            setIsGlobalSearchOpen(false);
            setIsOhmniOpen(true);
          }}
        />
        <ForceChangePasswordModal
          isOpen={mustChangePassword}
          onSuccess={() => setMustChangePassword(false)}
        />
        <SwitchRoleModal
          isOpen={isSwitchRoleOpen}
          onClose={() => setIsSwitchRoleOpen(false)}
        />
      </div>
    </>
  );
}

// ── DashboardAuthShell ─────────────────────────────────────────────────────────

const WORKSPACE_BOOTSTRAP_TIMEOUT_MS = 8000;

export function DashboardAuthShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [currentUser, setCurrentUser] = useState<WebCurrentUserContext | null>(
    null,
  );
  const [blockedAccess, setBlockedAccess] = useState<WebBlockedAccess | null>(
    null,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isTimedOut, setIsTimedOut] = useState(false);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [retryKey, setRetryKey] = useState(0);

  // Keep DashboardAuthShell in sync with React Query currentUserContext cache invalidations
  useEffect(() => {
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event?.query?.queryKey?.[0] === "currentUserContext" &&
        event.type === "updated"
      ) {
        const queryState = event.query.state.data as
          | { currentUser: WebCurrentUserContext | null; blockedAccess: WebBlockedAccess | null }
          | undefined;
        if (queryState?.currentUser) {
          console.info(
            "[DashboardAuthShell] Reactive currentUser update from query cache:",
            queryState.currentUser.roleName || queryState.currentUser.roleKey
          );
          setCurrentUser(queryState.currentUser);
        }
      }
    });
    return () => unsubscribe();
  }, [queryClient]);

  // Redirect to /login if Supabase Auth signs out (e.g. invalid/expired refresh token)
  useEffect(() => {
    const supabase = createClient();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        queryClient.clear();
        setCurrentUser(null);
        setIsRedirecting(true);
        router.replace("/login");
      }
    });
    return () => subscription.unsubscribe();
  }, [queryClient, router]);

  useEffect(() => {
    let isMounted = true;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    // Safety timeout: dismiss spinner after 8 seconds if context resolution stalls
    timerId = setTimeout(() => {
      if (isMounted) {
        console.warn(
          `[DashboardAuthShell] Workspace bootstrap timed out after ${WORKSPACE_BOOTSTRAP_TIMEOUT_MS}ms.`
        );
        setIsTimedOut(true);
        setIsLoading(false);
      }
    }, WORKSPACE_BOOTSTRAP_TIMEOUT_MS);

    async function loadUser() {
      try {
        console.info("[DashboardAuthShell] Resolving session & web current user context...");
        const { currentUser: loadedUser, blockedAccess: loadedBlockedAccess, error } =
          await loadCurrentUserContext();

        if (!isMounted) {
          return;
        }

        if (timerId) {
          clearTimeout(timerId);
        }

        if (error) {
          console.warn("[DashboardAuthShell] loadCurrentUserContext returned non-blocking error:", error);
        }

        if (loadedBlockedAccess) {
          console.warn("[DashboardAuthShell] User access blocked by backend policy:", loadedBlockedAccess.reason);
          setBlockedAccess(loadedBlockedAccess);
          setIsLoading(false);
          return;
        }

        if (!loadedUser) {
          console.info("[DashboardAuthShell] No valid session or user context found. Immediately redirecting to /login...");
          setIsLoading(false);
          setIsRedirecting(true);
          router.replace("/login");
          return;
        }

        console.info("[DashboardAuthShell] Authenticated user loaded:", loadedUser.displayName || loadedUser.email);
        setCurrentUser(loadedUser);
        setBlockedAccess(null);
        setIsLoading(false);
      } catch (err) {
        if (!isMounted) {
          return;
        }
        if (timerId) {
          clearTimeout(timerId);
        }
        console.error("[DashboardAuthShell] Critical failure during loadUser bootstrap:", err);
        setLoadError(
          err instanceof Error ? err.message : "An unexpected error occurred while loading your workspace."
        );
        setIsLoading(false);
      }
    }

    loadUser();

    return () => {
      isMounted = false;
      if (timerId) {
        clearTimeout(timerId);
      }
    };
  }, [router, retryKey]);

  const handleRetry = useCallback(() => {
    console.info("[DashboardAuthShell] User triggered workspace bootstrap retry.");
    setIsLoading(true);
    setIsTimedOut(false);
    setIsRedirecting(false);
    setLoadError(null);
    setRetryKey((prev) => prev + 1);
  }, []);

  const handleGoToLogin = useCallback(async () => {
    setIsRedirecting(true);
    try {
      queryClient.cancelQueries();
      queryClient.clear();
      try {
        localStorage.setItem("ohmployee_theme_mode", "light");
        window.dispatchEvent(new Event("ohmployee-theme-change"));
      } catch {}
      const supabase = createClient();
      await supabase.auth.signOut();
    } catch {
      // Ignore sign-out errors and still redirect to login
    } finally {
      router.replace("/login");
    }
  }, [queryClient, router]);

  if (blockedAccess) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6">
        <section className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] p-6 shadow-xs">
          <p className="text-xs font-semibold tracking-[0.18em] text-[var(--text-muted)]">
            OHMployee Web
          </p>
          <h1 className="mt-3 text-xl font-semibold text-[var(--foreground)]">
            {blockedAccess.title}
          </h1>
          <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
            {blockedAccess.message}
          </p>
          <p className="mt-5 rounded-md bg-[var(--surface-sunken)] px-3 py-2 text-xs font-medium text-[var(--text-muted)] border border-[var(--border-subtle)]">
            Access state: {blockedAccess.reason.replaceAll("_", " ")}
          </p>
          <div className="mt-6">
            <button
              type="button"
              onClick={handleGoToLogin}
              className="inline-flex w-full items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] px-4 py-2.5 text-sm font-semibold text-[var(--foreground)] shadow-xs hover:bg-[var(--surface-muted)] cursor-pointer transition-colors"
            >
              Back to Login
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (isTimedOut) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6">
        <section className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] p-6 shadow-xs">
          <p className="text-xs font-semibold tracking-[0.18em] text-[var(--text-muted)]">
            OHMployee Web
          </p>
          <h1 className="mt-3 text-xl font-semibold text-[var(--foreground)]">
            Workspace Loading Delayed
          </h1>
          <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
            Connecting to the secure workspace is taking longer than expected. This can happen on slow connections or during server cold-starts.
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex flex-1 items-center justify-center rounded-lg bg-[var(--primary)] text-white px-4 py-2.5 text-sm font-semibold shadow-xs hover:opacity-90 cursor-pointer transition-colors"
            >
              Retry Connection
            </button>
            <button
              type="button"
              onClick={handleGoToLogin}
              className="inline-flex flex-1 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] px-4 py-2.5 text-sm font-semibold text-[var(--foreground)] shadow-xs hover:bg-[var(--surface-muted)] cursor-pointer transition-colors"
            >
              Back to Login
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6">
        <section className="w-full max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--card)] p-6 shadow-xs">
          <p className="text-xs font-semibold tracking-[0.18em] text-[var(--text-muted)]">
            OHMployee Web
          </p>
          <h1 className="mt-3 text-xl font-semibold text-[var(--foreground)]">
            Workspace Connection Error
          </h1>
          <p className="mt-3 text-sm leading-6 text-[var(--text-muted)]">
            {loadError}
          </p>
          <div className="mt-6 flex flex-col gap-3 sm:flex-row">
            <button
              type="button"
              onClick={handleRetry}
              className="inline-flex flex-1 items-center justify-center rounded-lg bg-[var(--primary)] text-white px-4 py-2.5 text-sm font-semibold shadow-xs hover:opacity-90 cursor-pointer transition-colors"
            >
              Try Again
            </button>
            <button
              type="button"
              onClick={handleGoToLogin}
              className="inline-flex flex-1 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--card)] px-4 py-2.5 text-sm font-semibold text-[var(--foreground)] shadow-xs hover:bg-[var(--surface-muted)] cursor-pointer transition-colors"
            >
              Back to Login
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (isRedirecting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6 text-sm font-medium text-[var(--text-muted)]">
        Redirecting to login...
      </div>
    );
  }

  if (isLoading || !currentUser) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[var(--surface-muted)] px-6 text-sm font-medium text-[var(--text-muted)]">
        Loading secure workspace...
      </div>
    );
  }

  return <AuthenticatedShell currentUser={currentUser}>{children}</AuthenticatedShell>;
}
