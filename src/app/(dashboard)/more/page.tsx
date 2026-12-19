"use client";
import { DoleWageOrdersMatrix } from "@/components/more/DoleWageOrdersMatrix";
import { VacancyPenaltyRatesMatrix } from "@/components/more/VacancyPenaltyRatesMatrix";
import { Modal } from "@/components/shared/Modal";

import { Suspense, useCallback, useMemo, useState, type ComponentType } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  Archive,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  FileSpreadsheet,
  FileText,
  History,
  Key,
  Layers,
  Lock,
  LogOut,
  Send,
  Settings,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  TrendingUp,
  Upload,
  User,
  UserCheck,
  UserPlus,
  Users2,
  Wrench,
  Briefcase,
} from "lucide-react";
import { useCurrentUser } from "@/lib/auth";
import {
  getRoleLevel,
  isOwner,
  normalizeRole,
  AppRole,
} from "@/lib/rbac";
import { useActiveTempPermission, useGovernanceControls } from "@/lib/queries/more";
import { createClient } from "@/lib/supabase/client";

// Modals
import { AccountPositionManagerModal } from "@/components/more/AccountPositionManagerModal";
import { AccountSignupControlModal } from "@/components/more/AccountSignupControlModal";
import { DataArchivalCenterModal } from "@/components/more/DataArchivalCenterModal";
import { EditLockControlModal } from "@/components/more/EditLockControlModal";
import { TempPermissionModal } from "@/components/more/TempPermissionModal";
import { AccessControlCenterModal } from "@/components/more/AccessControlCenterModal";
import { GlobalStoreTransferModal } from "@/components/more/GlobalStoreTransferModal";
import { AccountRequestsModal } from "@/components/more/AccountRequestsModal";
import { HrEmplocImportModal } from "@/components/more/HrEmplocImportModal";
import { PlantillaImportModal } from "@/components/more/PlantillaImportModal";
import { VacancyImportModal } from "@/components/more/VacancyImportModal";
import { MikaImportModal } from "@/components/more/MikaImportModal";
import { PayrollImportModal } from "@/components/more/PayrollImportModal";
import { PayrollReviewCenterModal } from "@/components/more/PayrollReviewCenterModal";
import { OhmsSafespaceModal } from "@/components/more/OhmsSafespaceModal";
import { SwitchRoleModal } from "@/components/more/SwitchRoleModal";
import { RovingCoverageGroupsModal } from "@/components/more/RovingCoverageGroupsModal";
import { QaCenterModal } from "@/components/more/QaCenterModal";
import { PermissionMatrixModal } from "@/components/more/PermissionMatrixModal";
import { RolePermissionsModal } from "@/components/more/RolePermissionsModal";
import { PermissionDriftModal } from "@/components/more/PermissionDriftModal";
import { SecurityEventsModal } from "@/components/more/SecurityEventsModal";
import { AuditLogsModal } from "@/components/more/AuditLogsModal";
import { SystemDiagnosticsModal } from "@/components/more/SystemDiagnosticsModal";
import { GhostDetectionCenterModal } from "@/components/more/GhostDetectionCenterModal";


// ============================================================================
// Types & Definitions
// ============================================================================

export type MoreTabKey = "overview" | "admin_tools" | "permissions" | "audit" | "data_control";
export type DataControlSubTab = "operations" | "batch_imports";
export type BatchImportKey = "plantilla" | "hr_emploc" | "vacancy" | "mika" | "payroll";
const VALID_BATCH_IMPORTS = new Set<string>(["plantilla", "hr_emploc", "vacancy", "mika", "payroll"]);

export interface MoreFeatureTile {
  id: string;
  title: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
  href?: string;
  onClick?: () => void;
  badgeLabel?: string;
  badgeVariant?: "blue" | "amber" | "emerald" | "rose" | "purple";
  minRoleLevel?: number;
}

interface MoreTabItem {
  key: MoreTabKey;
  label: string;
  icon: ComponentType<{ className?: string }>;
}

const MORE_TABS: MoreTabItem[] = [
  {
    key: "overview",
    label: "Overview",
    icon: User,
  },
  {
    key: "admin_tools",
    label: "Admin Tools",
    icon: Wrench,
  },
  {
    key: "permissions",
    label: "Permissions & Access",
    icon: Key,
  },
  {
    key: "audit",
    label: "Audit & Integrity",
    icon: FileText,
  },
  {
    key: "data_control",
    label: "Data Control",
    icon: Database,
  },
];

// ============================================================================
// Main Page Content
// ============================================================================

function MorePageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const currentUser = useCurrentUser();

  const { data: activeTempAccess } = useActiveTempPermission(
    currentUser?.profileId ?? null
  );

  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const targetModal = searchParams.get("open") || searchParams.get("modal") || searchParams.get("tool");

  // Modal Open States
  const [dataArchivalOpen, setDataArchivalOpen] = useState(
    () => targetModal === "data_archival" || targetModal === "data_archival_center"
  );
  const [editLockOpen, setEditLockOpen] = useState(
    () => targetModal === "edit_lock" || targetModal === "edit_lock_control"
  );
  const [tempPermissionOpen, setTempPermissionOpen] = useState(
    () => targetModal === "temp_permission"
  );
  const [accessControlOpen, setAccessControlOpen] = useState(
    () => targetModal === "access_control" || targetModal === "access_control_center"
  );
  const [storeTransferOpen, setStoreTransferOpen] = useState(false);
  const [accountRequestsOpen, setAccountRequestsOpen] = useState(
    () => targetModal === "account_requests"
  );
  const [accountPositionsOpen, setAccountPositionsOpen] = useState(
    () => targetModal === "account_positions" || targetModal === "positions"
  );
  const [payrollReviewCenterOpen, setPayrollReviewCenterOpen] = useState(false);
  const [doleWageOrdersOpen, setDoleWageOrdersOpen] = useState(false);
  const [vacancyPenaltyRatesOpen, setVacancyPenaltyRatesOpen] = useState(
    () => targetModal === "vacancy_penalty_rates" || targetModal === "penalty_rates"
  );
  const [ohmsSafespaceOpen, setOhmsSafespaceOpen] = useState(
    () => targetModal === "ohms_safespace"
  );
  const [switchRoleOpen, setSwitchRoleOpen] = useState(
    () => targetModal === "switch_role"
  );
  const [rovingCoverageOpen, setRovingCoverageOpen] = useState(false);

  // Governance Modals (QA Center, Permission Matrix, Role Permissions, Drift, Security Events, Audit Logs)
  const [qaCenterOpen, setQaCenterOpen] = useState(
    () => targetModal === "qa_center"
  );
  const [permissionMatrixOpen, setPermissionMatrixOpen] = useState(
    () => targetModal === "permission_matrix"
  );
  const [rolePermissionsOpen, setRolePermissionsOpen] = useState(
    () => targetModal === "role_permissions"
  );
  const [permissionDriftOpen, setPermissionDriftOpen] = useState(
    () => targetModal === "permission_drift"
  );
  const [securityEventsOpen, setSecurityEventsOpen] = useState(
    () => targetModal === "security_events"
  );
  const [auditLogsOpen, setAuditLogsOpen] = useState(
    () => targetModal === "audit_logs"
  );
  const [systemDiagnosticsOpen, setSystemDiagnosticsOpen] = useState(
    () => targetModal === "system_diagnostics" || targetModal === "diagnostics"
  );
  const [ghostDetectionOpen, setGhostDetectionOpen] = useState(
    () => targetModal === "ghost_detection"
  );
  const [accountSignupOpen, setAccountSignupOpen] = useState(
    () => targetModal === "account_signup" || targetModal === "signup_control"
  );

  const { data: govControls = [] } = useGovernanceControls();
  const signupControl = govControls.find((c) => c.controlKey === "account_registration");
  const isSignupEnabled = signupControl ? signupControl.enabled : true;


  // Derive Normalized Role & Levels using unified rbac gatekeeper
  const roleName = currentUser?.roleName ?? currentUser?.roleKey ?? "Viewer";
  const role = normalizeRole(roleName);
  const roleLevel = getRoleLevel(currentUser);
  const isSuperAdmin = roleLevel >= 100 || isOwner(currentUser);
  const isHeadAdmin = roleLevel >= 90;
  const isEncoder = role === AppRole.ENCODER;
  const isOperationsManager = role === AppRole.OM;

  const visibleTabs = useMemo(() => {
    return MORE_TABS.filter((tab) => {
      switch (tab.key) {
        case "overview":
          return true;
        case "admin_tools":
          return isSuperAdmin;
        case "permissions":
          return isHeadAdmin;
        case "audit":
          return isSuperAdmin;
        case "data_control":
          return true;
        default:
          return false;
      }
    });
  }, [isSuperAdmin, isHeadAdmin]);

  // Tab State derived from URL query synchronization & permissions
  const rawTab = searchParams.get("tab") as MoreTabKey | null;
  const activeTab: MoreTabKey = useMemo(() => {
    if (rawTab && visibleTabs.some((t) => t.key === rawTab)) {
      return rawTab;
    }
    return "overview";
  }, [rawTab, visibleTabs]);

  // Data Control Sub-Tab State derived from URL query synchronization
  const rawSubTab = searchParams.get("subtab");
  const dataControlSubTab: DataControlSubTab =
    rawSubTab === "batch_imports" ? "batch_imports" : "operations";

  const handleTabChange = (tab: MoreTabKey) => {
    const params = new URLSearchParams(searchParams.toString());
    if (tab === "overview") {
      params.delete("tab");
    } else {
      params.set("tab", tab);
    }
    if (tab !== "data_control") {
      params.delete("subtab");
      params.delete("import");
    }
    const query = params.toString();
    router.replace(query ? `/more?${query}` : "/more", { scroll: false });
  };

  const handleSubTabChange = (subtab: DataControlSubTab) => {
    const params = new URLSearchParams(searchParams.toString());
    if (subtab === "operations") {
      params.delete("subtab");
      params.delete("import");
    } else {
      params.set("subtab", subtab);
    }
    const query = params.toString();
    router.replace(query ? `/more?${query}` : "/more", { scroll: false });
  };

  // Batch Import URL-driven state & navigation handlers
  const rawImport = searchParams.get("import");
  const activeImport: BatchImportKey | null = useMemo(() => {
    if (activeTab !== "data_control" || dataControlSubTab !== "batch_imports") return null;
    if (rawImport && VALID_BATCH_IMPORTS.has(rawImport)) {
      return rawImport as BatchImportKey;
    }
    // Legacy query fallback mapping
    const target = searchParams.get("open") || searchParams.get("modal") || searchParams.get("tool");
    if (target === "import_hr_emploc" || target === "hr_emploc" || target === "hr_emploc_import") {
      return "hr_emploc";
    }
    if (target === "import_plantilla" || target === "plantilla" || target === "plantilla_import") {
      return "plantilla";
    }
    if (target === "import_vacancy" || target === "vacancy" || target === "vacancy_import") {
      return "vacancy";
    }
    if (target === "import_mika" || target === "mika" || target === "mika_import") {
      return "mika";
    }
    if (target === "import_payroll" || target === "payroll" || target === "payroll_import") {
      return "payroll";
    }
    return null;
  }, [activeTab, dataControlSubTab, rawImport, searchParams]);

  const handleSelectImport = useCallback(
    (importKey: BatchImportKey) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set("tab", "data_control");
      params.set("subtab", "batch_imports");
      params.set("import", importKey);
      params.delete("open");
      params.delete("modal");
      params.delete("tool");
      router.push(`/more?${params.toString()}`);
    },
    [router, searchParams]
  );

  const handleCloseImport = useCallback(() => {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("import");
    params.delete("open");
    params.delete("modal");
    params.delete("tool");
    const query = params.toString();
    router.push(query ? `/more?${query}` : "/more?tab=data_control&subtab=batch_imports");
  }, [router, searchParams]);

  // Sign out handler
  const handleLogout = useCallback(async () => {
    setIsLoggingOut(true);
    try {
      queryClient.cancelQueries();
      queryClient.clear();
      try {
        localStorage.setItem("ohmployee_theme_mode", "light");
        window.dispatchEvent(new Event("ohmployee-theme-change"));
      } catch {}
      const supabase = createClient();
      await supabase.auth.signOut();
      router.push("/login");
    } catch {
      router.push("/login");
    }
  }, [queryClient, router]);

  // ── Tab 1: Overview Shortcuts ─────────────────────────────────────────────
  const overviewTiles: MoreFeatureTile[] = useMemo(() => {
    const tiles: MoreFeatureTile[] = [];

    if (isHeadAdmin) {
      tiles.push({
        id: "user_management",
        title: "User Management",
        description: "Password reset, role management, and account transfers",
        icon: Users2,
        href: "/users",
        badgeLabel: "ADMIN",
        badgeVariant: "purple",
      });
      tiles.push({
        id: "account_requests",
        title: "Account Requests",
        description: "Review, approve, or reject pending employee account registrations",
        icon: UserCheck,
        href: "/more/account-requests",
        badgeLabel: "APPROVALS",
        badgeVariant: "blue",
      });
    }

    tiles.push({
      id: "team_directory",
      title: "Team Directory",
      description: "Find and contact Ops, Recruitment, and Data Team users",
      icon: Users2,
      href: "/team-directory",
      badgeLabel: "DIRECTORY",
      badgeVariant: "blue",
    });

    // In Mobile, Payroll Review Center is accessible to Super Admin, Head Admin, Encoder, and OM.
    // Head Admin, Encoder, and Super Admin access it canonically under Data Control.
    // For OM, who cannot access the Data Control tab, retain the entry point in Overview.
    if (isOperationsManager) {
      tiles.push({
        id: "payroll_review_center_overview",
        title: "Payroll Review Center",
        description: "Verify and approve payroll reconciliations and variance discrepancies",
        icon: FileText,
        href: "/more/payroll-review",
        badgeLabel: "REVIEWS",
        badgeVariant: "purple",
      });
    }

    if (isOperationsManager || isHeadAdmin || isEncoder || roleLevel >= 40) {
      tiles.push({
        id: "ghost_detection_overview",
        title: "Ghost Employees Detection Center",
        description: "Weekly MIKA biometric anomaly detection, Type A/B classification, and 1-week resolution SLA",
        icon: ShieldAlert,
        href: "/more/ghost-detection",
        badgeLabel: "BIOMETRIC",
        badgeVariant: "rose",
      });
    }

    tiles.push({
      id: "account_settings",
      title: "Account Settings",
      description: "Preferences, appearance, notifications, and session timeout controls",
      icon: Settings,
      href: "/settings",
      badgeLabel: "CONFIG",
      badgeVariant: "purple",
    });

    tiles.push({
      id: "sign_out",
      title: "Sign Out",
      description: "Safely terminate active Supabase session and return to login screen",
      icon: LogOut,
      onClick: handleLogout,
      badgeLabel: "SESSION",
      badgeVariant: "rose",
    });

    return tiles;
  }, [isHeadAdmin, isOperationsManager, isEncoder, roleLevel, handleLogout]);

  // ── Tab 2: Admin Tools (Level 100) ────────────────────────────────────────
  const adminTiles: MoreFeatureTile[] = useMemo(
    () => [
      {
        id: "account_signup_control",
        title: "Account Sign-Up Control",
        description: isSignupEnabled
          ? "Account registration is currently ENABLED. Click to manage or pause public sign-ups."
          : "Account registration is currently DISABLED. Click to turn on user sign-ups.",
        icon: UserPlus,
        onClick: () => setAccountSignupOpen(true),
        badgeLabel: isSignupEnabled ? "SIGN-UP ON" : "SIGN-UP OFF",
        badgeVariant: isSignupEnabled ? "emerald" : "rose",
        minRoleLevel: 100,
      },
      {
        id: "ohms_safespace",
        title: "OHM's Safespace",
        description: "Owner command center — system controls, risk, and diagnostics",
        icon: ShieldAlert,
        href: "/more/safespace",
        badgeLabel: "LEVEL 100",
        badgeVariant: "rose",
        minRoleLevel: 100,
      },
      {
        id: "system_diagnostics",
        title: "System Diagnostics",
        description: "Real-time infrastructure health, PostgREST schema cache sync, and operational freeze flags",
        icon: Activity,
        onClick: () => setSystemDiagnosticsOpen(true),
        badgeLabel: "LEVEL 100",
        badgeVariant: "rose",
        minRoleLevel: 100,
      },
      {
        id: "switch_role",
        title: "Switch Role",
        description: "Act as a different role with scoped access for testing",
        icon: Sliders,
        onClick: () => setSwitchRoleOpen(true),
        badgeLabel: "LEVEL 100",
        badgeVariant: "rose",
        minRoleLevel: 100,
      },
      {
        id: "qa_center",
        title: "QA Center",
        description: "Read QA health, runs, findings, schedules, and reports",
        icon: CheckCircle2,
        href: "/more/qa-center",
        badgeLabel: "LEVEL 100",
        badgeVariant: "rose",
        minRoleLevel: 100,
      },
    ],
    [isSignupEnabled]
  );

  // ── Tab 3: Permissions & Access ───────────────────────────────────────────
  const permissionTiles: MoreFeatureTile[] = useMemo(
    () => [
      {
        id: "temp_permission",
        title: "Temporary Group Access",
        description: "Grant time-bound group overrides to Encoders for CENCOM or operational coverage",
        icon: Clock,
        onClick: () => setTempPermissionOpen(true),
        badgeLabel: "OVERRIDE",
        badgeVariant: "amber",
        minRoleLevel: 90,
      },
      {
        id: "access_control_center",
        title: "Access Control Center",
        description: "Super Admin tool to toggle per-user module navigation overrides with full audit logging",
        icon: Sliders,
        href: "/more/access-control",
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
      {
        id: "permission_matrix",
        title: "Permission Matrix",
        description: "Edit role permissions with audited overrides",
        icon: Key,
        href: "/more/permission-matrix",
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
      {
        id: "role_permissions",
        title: "Role Permissions",
        description: "Read-only backend authorization matrix",
        icon: ShieldCheck,
        onClick: () => setRolePermissionsOpen(true),
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
      {
        id: "permission_drift",
        title: "Permission Drift",
        description: "Authorization gap and mismatch findings",
        icon: TrendingUp,
        onClick: () => setPermissionDriftOpen(true),
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
    ],
    []
  );

  // ── Tab 4: Audit & Integrity ──────────────────────────────────────────────
  const auditTiles: MoreFeatureTile[] = useMemo(
    () => [
      {
        id: "security_events",
        title: "Security Events",
        description: "Security activity, threat indicators, and auth alerts",
        icon: Shield,
        href: "/more/security-events",
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
      {
        id: "allocation_health",
        title: "Workforce Integrity",
        description: "Allocation, roving, import, and CENCOM operational health checks",
        icon: Layers,
        href: "/cencom",
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
      {
        id: "audit_logs",
        title: "Audit Logs",
        description: "System activity, audit trails, and data changes",
        icon: History,
        href: "/more/audit-logs",
        badgeLabel: "SUPER ADMIN",
        badgeVariant: "purple",
        minRoleLevel: 100,
      },
    ],

    []
  );

  // ── Tab 5: Data Control (Split: Operations & Governance + Batch Imports) ─
  const operationsTiles: MoreFeatureTile[] = useMemo(
    () => [
      {
        id: "payroll_review_center",
        title: "Payroll Review Center",
        description: "Verify and approve payroll reconciliations and variance discrepancies",
        icon: FileText,
        href: "/more/payroll-review",
        badgeLabel: "REVIEWS",
        badgeVariant: "purple",
      },
      {
        id: "ghost_detection",
        title: "Ghost Employees Detection Center",
        description: "Weekly MIKA biometric discrepancy monitoring, Type A/B anomaly classification, and 1-week resolution SLA",
        icon: ShieldAlert,
        href: "/more/ghost-detection",
        badgeLabel: "BIOMETRIC",
        badgeVariant: "rose",
      },
      {
        id: "edit_lock_control",
        title: "Edit Lock Control",
        description: "Restrict edits during CENCOM or review periods with SA temporary override controls",
        icon: Lock,
        onClick: () => setEditLockOpen(true),
        badgeLabel: "SECURITY",
        badgeVariant: "amber",
        minRoleLevel: 90,
      },
      {
        id: "data_archival_control",
        title: "Data Archival & Recovery",
        description: "Recover soft-deleted plantilla and vacancy records with audited reason logging",
        icon: Archive,
        href: "/more/data-archival",
        badgeLabel: "HA / SA",
        badgeVariant: "rose",
        minRoleLevel: 70,
      },
      {
        id: "global_store_transfer",
        title: "Global Store Transfer",
        description: "Request employee store transfers for SA approval with target vacant slot assignment",
        icon: Send,
        href: "/more/global-store-transfer",
        badgeLabel: "TRANSFER",
        badgeVariant: "blue",
      },
      {
        id: "roving_coverage_groups",
        title: "Roving Coverage Groups",
        description: "Review and manage roving reliever assignments and multi-store coverage pools",
        icon: Users2,
        onClick: () => setRovingCoverageOpen(true),
        badgeLabel: "ROVING",
        badgeVariant: "blue",
      },
      {
        id: "coverage_group_builder",
        title: "Coverage Group Management",
        description: "Create reliever pools, add or remove cluster stores, merge groups, or dissolve roving coverage",
        icon: Users2,
        href: "/more/coverage-groups/new",
        badgeLabel: "ROVING",
        badgeVariant: "blue",
      },
      {
        id: "account_positions",
        title: "Account Positions",
        description: "Govern allowed position catalogs per account, link existing roles, or register new positions",
        icon: Briefcase,
        href: "/more/account-positions",
        badgeLabel: "DATA TEAM",
        badgeVariant: "purple",
        minRoleLevel: 30,
      },
      {
        id: "dole_wage_orders",
        title: "DOLE Wage Orders & Rates",
        description: "Manage regional minimum wage orders and allowances for Plantilla & Vacancy reference",
        icon: FileText,
        onClick: () => setDoleWageOrdersOpen(true),
        badgeLabel: "DOLE",
        badgeVariant: "purple",
      },
      {
        id: "vacancy_penalty_rates",
        title: "Vacancy Penalty Rates",
        description: "Configure daily vacancy penalty rates & grace periods by Account and Mother Account",
        icon: Sliders,
        onClick: () => setVacancyPenaltyRatesOpen(true),
        badgeLabel: "PENALTY",
        badgeVariant: "rose",
      },
    ],
    []
  );

  const batchImportTiles: MoreFeatureTile[] = useMemo(
    () => [
      {
        id: "import_hr_emploc",
        title: "Import HR Emploc",
        description: "Bulk upload HR Emploc records via XLSX with HA/SA approval",
        icon: FileSpreadsheet,
        onClick: () => handleSelectImport("hr_emploc"),
        badgeLabel: "RECONCILIATION",
        badgeVariant: "purple",
      },
      {
        id: "import_plantilla",
        title: "Import Plantilla",
        description: "Bulk master plantilla baseline ingestion (CSV/XLSX parser staging)",
        icon: FileSpreadsheet,
        onClick: () => handleSelectImport("plantilla"),
        badgeLabel: "BASELINE",
        badgeVariant: "purple",
      },
      {
        id: "import_vacancy",
        title: "Import Vacancy",
        description: "Bulk import vacancy records and requisitions into current operational active groups",
        icon: FileSpreadsheet,
        onClick: () => handleSelectImport("vacancy"),
        badgeLabel: "INTAKE",
        badgeVariant: "purple",
      },
      {
        id: "import_mika",
        title: "Import MIKA",
        description: "MIKA biometric attendance and store activity import staging",
        icon: FileSpreadsheet,
        onClick: () => handleSelectImport("mika"),
        badgeLabel: "BIOMETRIC",
        badgeVariant: "purple",
      },
      {
        id: "import_payroll",
        title: "Import Payroll",
        description: "Import operational payroll sheets and employee wage deductions",
        icon: FileSpreadsheet,
        onClick: () => handleSelectImport("payroll"),
        badgeLabel: "CHECKER",
        badgeVariant: "purple",
      },
    ],
    [handleSelectImport]
  );

  const visibleAdminTiles = useMemo(() => {
    return adminTiles.filter((t) => isSuperAdmin && (!t.minRoleLevel || roleLevel >= t.minRoleLevel));
  }, [adminTiles, isSuperAdmin, roleLevel]);

  const visiblePermissionTiles = useMemo(() => {
    return permissionTiles.filter((t) => !t.minRoleLevel || roleLevel >= t.minRoleLevel);
  }, [permissionTiles, roleLevel]);

  const visibleAuditTiles = useMemo(() => {
    return auditTiles.filter((t) => isSuperAdmin && (!t.minRoleLevel || roleLevel >= t.minRoleLevel));
  }, [auditTiles, isSuperAdmin, roleLevel]);

  const visibleOperationsTiles = useMemo(() => {
    return operationsTiles.filter((tile) => {
      if (tile.minRoleLevel && roleLevel < tile.minRoleLevel) return false;
      if (tile.id === "payroll_review_center") {
        return isHeadAdmin || isEncoder || isOperationsManager || roleLevel >= 40;
      }
      if (tile.id === "ghost_detection") {
        return isHeadAdmin || isEncoder || isOperationsManager || roleLevel >= 40;
      }
      if (tile.id === "dole_wage_orders" || tile.id === "vacancy_penalty_rates") {
        return true;
      }
      if (tile.id === "roving_coverage_groups" || tile.id === "coverage_group_builder") {
        return isHeadAdmin || isEncoder;
      }
      return isHeadAdmin;
    });
  }, [operationsTiles, roleLevel, isHeadAdmin, isEncoder, isOperationsManager]);

  const visibleBatchImportTiles = useMemo(() => {
    return batchImportTiles.filter((tile) => {
      if (tile.minRoleLevel && roleLevel < tile.minRoleLevel) return false;
      if (
        tile.id === "import_hr_emploc" ||
        tile.id === "import_plantilla" ||
        tile.id === "import_vacancy" ||
        tile.id === "import_mika" ||
        tile.id === "import_payroll"
      ) {
        return isHeadAdmin || isEncoder;
      }
      return isHeadAdmin;
    });
  }, [batchImportTiles, roleLevel, isHeadAdmin, isEncoder]);

  if (activeImport) {
    return (
      <div className="w-full">
        {activeImport === "hr_emploc" && (
          <HrEmplocImportModal isOpen={true} onClose={handleCloseImport} />
        )}
        {activeImport === "plantilla" && (
          <PlantillaImportModal isOpen={true} onClose={handleCloseImport} />
        )}
        {activeImport === "vacancy" && (
          <VacancyImportModal isOpen={true} onClose={handleCloseImport} />
        )}
        {activeImport === "mika" && (
          <MikaImportModal isOpen={true} onClose={handleCloseImport} />
        )}
        {activeImport === "payroll" && (
          <PayrollImportModal
            isOpen={true}
            onClose={handleCloseImport}
            onOpenReviewCenter={() => setPayrollReviewCenterOpen(true)}
          />
        )}

        <PayrollReviewCenterModal
          isOpen={payrollReviewCenterOpen}
          onClose={() => setPayrollReviewCenterOpen(false)}
        />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Categorized Tab Navigation Strip */}
      <div className="border-b border-border-subtle pb-3">
        <nav
          className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scrollbar-none"
          aria-label="Operations Hub Navigation Tabs"
          role="tablist"
        >
          {visibleTabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.key;

            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => handleTabChange(tab.key)}
                className={`group inline-flex h-9 shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold whitespace-nowrap transition cursor-pointer ${
                  isActive
                    ? "border-tab-active-border bg-tab-active-bg text-tab-active-text shadow-2xs"
                    : "border-transparent bg-transparent text-text-secondary hover:border-border-default hover:bg-surface-hover hover:text-text-primary"
                }`}
              >
                <Icon
                  className={`w-4 h-4 shrink-0 transition-colors ${
                    isActive
                      ? "text-tab-active-text"
                      : "text-text-muted group-hover:text-text-secondary"
                  }`}
                />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>

      {/* Active Tab Panel */}
      <div className="pt-1">
        {/* Tab 1: Overview */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            {/* Top Cards Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* Profile Identity Card */}
              <div className="md:col-span-2 bg-surface-primary rounded-2xl p-5 border border-border-default shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-surface-elevated text-text-primary flex items-center justify-center font-bold text-xl shadow-md border-2 border-border-default shrink-0">
                    {currentUser?.displayName
                      ? currentUser.displayName.slice(0, 2).toUpperCase()
                      : "OH"}
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="text-lg font-bold text-text-primary leading-tight">
                        {currentUser?.displayName || "Signed In User"}
                      </h2>
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-surface-subtle text-text-primary border border-border-default">
                        {roleName}
                      </span>
                    </div>
                    <p className="text-xs text-text-secondary mt-0.5">
                      {currentUser?.email || "No email available"}
                    </p>
                    <div className="flex items-center gap-2 mt-2 text-xs text-text-muted">
                      <span>
                        Scope:{" "}
                        {currentUser?.groupScope.mode === "all"
                          ? "Global"
                          : "Scoped"}
                      </span>
                      <span>•</span>
                      <span>Role Level {roleLevel}</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <Link
                    href="/settings"
                    className="px-3.5 py-2 text-xs font-semibold text-text-primary bg-surface-primary hover:bg-surface-hover border border-border-default rounded-xl transition-colors flex items-center gap-1.5"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Account Settings</span>
                  </Link>
                  <button
                    type="button"
                    onClick={handleLogout}
                    disabled={isLoggingOut}
                    className="px-3.5 py-2 text-xs font-semibold text-danger-text bg-danger-surface hover:bg-danger-border/30 border border-danger-border rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>{isLoggingOut ? "Signing Out..." : "Sign Out"}</span>
                  </button>
                </div>
              </div>

              {/* Quick Metrics / Temp Access Banner Card */}
              <div className="bg-surface-primary rounded-2xl p-5 border border-border-default shadow-2xs flex flex-col justify-between">
                {activeTempAccess && !activeTempAccess.isExpired ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                        <Key className="w-4 h-4 text-brand-primary" />
                        <span>Temporary Access Active</span>
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-surface-subtle text-text-primary border border-border-default">
                        Override
                      </span>
                    </div>
                    <p className="text-xs text-text-secondary">
                      Groups:{" "}
                      <span className="font-semibold text-text-primary">
                        {activeTempAccess.additionalGroups.join(", ")}
                      </span>
                    </p>
                    <p className="text-xs text-text-muted flex items-center gap-1">
                      <Clock className="w-3 h-3 text-text-muted" />
                      Expires{" "}
                      {new Date(activeTempAccess.expiresAt).toLocaleString()}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-xs font-bold text-text-primary">
                        <ShieldCheck className="w-4 h-4 text-text-primary" />
                        <span>Standard Governance Scope</span>
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-surface-subtle text-text-secondary border border-border-default">
                        Normal
                      </span>
                    </div>
                    <p className="text-xs text-text-secondary">
                      Operating with persistent role permissions. No temporary
                      overrides applied.
                    </p>
                    <p className="text-xs text-text-muted">
                      CENCOM Cutoff Window:{" "}
                      <span className="font-medium text-text-secondary">
                        Mon 5PM – Tue 2PM
                      </span>
                    </p>
                  </div>
                )}

                <div className="pt-3 border-t border-border-subtle flex items-center justify-between text-xs text-text-secondary">
                  <span>Security Level:</span>
                  <span className="font-bold text-text-primary">
                    {isSuperAdmin
                      ? "Root Authority"
                      : isHeadAdmin
                      ? "Administrative"
                      : "Standard"}
                  </span>
                </div>
              </div>
            </div>

            {/* Overview Primary Shortcuts Grid */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-text-secondary flex items-center gap-1.5">
                  <Users2 className="w-4 h-4 text-text-muted" />
                  <span>Primary Shortcuts</span>
                </h3>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {overviewTiles.map((tile) => (
                  <TileCard key={tile.id} tile={tile} />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Tab 2: Admin Tools */}
        {activeTab === "admin_tools" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold text-text-secondary flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-danger-text" />
                  <span>High-Level Command Tools</span>
                </h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-danger-surface text-danger-text border border-danger-border">
                  Super Admin Level 100
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleAdminTiles.map((tile) => (
                <TileCard key={tile.id} tile={tile} />
              ))}
            </div>
          </div>
        )}

        {/* Tab 3: Permissions & Access */}
        {activeTab === "permissions" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold text-text-secondary flex items-center gap-1.5">
                  <Key className="w-4 h-4 text-brand-primary" />
                  <span>Authorization & Role Governance</span>
                </h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-surface-subtle text-text-secondary border border-border-default">
                  Security Matrix
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visiblePermissionTiles.map((tile) => (
                <TileCard key={tile.id} tile={tile} />
              ))}
            </div>
          </div>
        )}

        {/* Tab 4: Audit & Integrity */}
        {activeTab === "audit" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-semibold text-text-secondary flex items-center gap-1.5">
                  <FileText className="w-4 h-4 text-brand-primary" />
                  <span>Integrity checks & system audit trails</span>
                </h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-tab-active-bg text-tab-active-text border border-tab-active-border">
                  Compliance
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {visibleAuditTiles.map((tile) => (
                <TileCard key={tile.id} tile={tile} />
              ))}
            </div>
          </div>
        )}

        {/* Tab 5: Data Control */}
        {activeTab === "data_control" && (
          <div className="space-y-4">
            {/* Main Header / Description */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <h3 className="text-xs font-bold text-text-secondary flex items-center gap-1.5">
                  <Database className="w-4 h-4 text-text-primary" />
                  <span>Data Control & Batch Ingestion</span>
                </h3>
                <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-surface-subtle text-text-secondary border border-border-default">
                  Mobile Parity
                </span>
              </div>
            </div>

            {/* Secondary Pill-Style Sub-Tab Navigation Bar */}
            <div className="inline-flex p-1 bg-surface-subtle rounded-xl border border-border-default gap-1 self-start">
              <button
                type="button"
                role="tab"
                aria-selected={dataControlSubTab === "operations"}
                onClick={() => handleSubTabChange("operations")}
                className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  dataControlSubTab === "operations"
                    ? "bg-surface-primary text-text-primary shadow-2xs border border-border-default font-bold"
                    : "text-text-secondary hover:text-text-primary hover:bg-surface-hover border border-transparent"
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 text-text-muted" />
                <span>Operations & Governance</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${
                    dataControlSubTab === "operations"
                      ? "bg-surface-subtle text-text-primary"
                      : "bg-surface-primary text-text-muted"
                  }`}
                >
                  {visibleOperationsTiles.length}
                </span>
              </button>

              {visibleBatchImportTiles.length > 0 && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={dataControlSubTab === "batch_imports"}
                  onClick={() => handleSubTabChange("batch_imports")}
                  className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    dataControlSubTab === "batch_imports"
                      ? "bg-surface-primary text-text-primary shadow-2xs border border-border-default font-bold"
                      : "text-text-secondary hover:text-text-primary hover:bg-surface-hover border border-transparent"
                  }`}
                >
                  <Upload className="w-3.5 h-3.5 text-text-muted" />
                  <span>Batch Imports</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-xs font-bold ${
                      dataControlSubTab === "batch_imports"
                        ? "bg-surface-subtle text-text-primary"
                        : "bg-surface-primary text-text-muted"
                    }`}
                  >
                    {visibleBatchImportTiles.length}
                  </span>
                </button>
              )}
            </div>

            {/* Card Grid with smooth transitions */}
            <div className="pt-1 transition-all duration-200 ease-in-out">
              {dataControlSubTab === "operations" || visibleBatchImportTiles.length === 0 ? (
                <div
                  key="operations-grid"
                  className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 animate-in fade-in-50 duration-200"
                >
                  {visibleOperationsTiles.map((tile) => (
                    <TileCard key={tile.id} tile={tile} />
                  ))}
                </div>
              ) : (
                <div
                  key="batch-imports-grid"
                  className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 animate-in fade-in-50 duration-200"
                >
                  {visibleBatchImportTiles.map((tile) => (
                    <TileCard key={tile.id} tile={tile} />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Modals Mounting */}
      <AccountSignupControlModal
        isOpen={accountSignupOpen}
        onClose={() => setAccountSignupOpen(false)}
      />

      <DataArchivalCenterModal
        isOpen={dataArchivalOpen}
        onClose={() => setDataArchivalOpen(false)}
        canRestore={isSuperAdmin || isHeadAdmin}
        isSuperAdmin={isSuperAdmin}
      />

      <EditLockControlModal
        isOpen={editLockOpen}
        onClose={() => setEditLockOpen(false)}
        canManageOverrides={isHeadAdmin}
      />

      <TempPermissionModal
        isOpen={tempPermissionOpen}
        onClose={() => setTempPermissionOpen(false)}
        canManage={isHeadAdmin}
        currentUserFullName={currentUser?.displayName || "Administrator"}
      />

      <AccessControlCenterModal
        isOpen={accessControlOpen}
        onClose={() => setAccessControlOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <GlobalStoreTransferModal
        isOpen={storeTransferOpen}
        onClose={() => setStoreTransferOpen(false)}
        currentUserFullName={currentUser?.displayName || "Administrator"}
      />

      <AccountRequestsModal
        isOpen={accountRequestsOpen}
        onClose={() => setAccountRequestsOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <PayrollReviewCenterModal
        isOpen={payrollReviewCenterOpen}
        onClose={() => setPayrollReviewCenterOpen(false)}
      />

      {doleWageOrdersOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="relative max-h-[90vh] w-full max-w-5xl overflow-y-auto rounded-2xl border border-border-default bg-surface-primary p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-end">
              <button
                type="button"
                onClick={() => setDoleWageOrdersOpen(false)}
                className="rounded-lg border border-border-default bg-surface-primary px-3 py-1 text-xs font-semibold text-text-primary hover:bg-surface-hover"
              >
                Close
              </button>
            </div>
            <DoleWageOrdersMatrix canEdit={isSuperAdmin || isHeadAdmin || isEncoder} />
          </div>
        </div>
      )}

      <Modal
        isOpen={vacancyPenaltyRatesOpen}
        onClose={() => setVacancyPenaltyRatesOpen(false)}
        title="Vacancy Penalty Rates"
        subtitle="Configure effective-dated daily penalty rates & grace periods by Account and Mother Account."
        icon={Sliders}
        maxWidthClass="max-w-5xl"
      >
        <VacancyPenaltyRatesMatrix
          canEdit={isSuperAdmin || isHeadAdmin || isEncoder}
        />
      </Modal>

      <OhmsSafespaceModal
        isOpen={ohmsSafespaceOpen}
        onClose={() => setOhmsSafespaceOpen(false)}
      />

      <SwitchRoleModal
        isOpen={switchRoleOpen}
        onClose={() => setSwitchRoleOpen(false)}
      />

      <RovingCoverageGroupsModal
        isOpen={rovingCoverageOpen}
        onClose={() => setRovingCoverageOpen(false)}
      />

      <QaCenterModal
        isOpen={qaCenterOpen}
        onClose={() => setQaCenterOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <PermissionMatrixModal
        isOpen={permissionMatrixOpen}
        onClose={() => setPermissionMatrixOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <RolePermissionsModal
        isOpen={rolePermissionsOpen}
        onClose={() => setRolePermissionsOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <PermissionDriftModal
        isOpen={permissionDriftOpen}
        onClose={() => setPermissionDriftOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <SecurityEventsModal
        isOpen={securityEventsOpen}
        onClose={() => setSecurityEventsOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <AuditLogsModal
        isOpen={auditLogsOpen}
        onClose={() => setAuditLogsOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <SystemDiagnosticsModal
        isOpen={systemDiagnosticsOpen}
        onClose={() => setSystemDiagnosticsOpen(false)}
        isSuperAdmin={isSuperAdmin}
      />

      <GhostDetectionCenterModal
        isOpen={ghostDetectionOpen}
        onClose={() => setGhostDetectionOpen(false)}
        initialAccount={searchParams.get("account")}
      />

      <AccountPositionManagerModal
        isOpen={accountPositionsOpen}
        onClose={() => setAccountPositionsOpen(false)}
        initialAccountId={searchParams.get("account_id") || searchParams.get("accountId")}
      />
    </div>

  );
}

// ============================================================================
// Tile Card Sub-Component
// ============================================================================

function TileCard({ tile }: { tile: MoreFeatureTile }) {
  const Icon = tile.icon;

  const content = (
    <div className="h-full bg-surface-primary rounded-2xl p-5 border border-border-default hover:border-brand-primary hover:shadow-md transition-all flex flex-col justify-between group cursor-pointer">
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="w-10 h-10 rounded-xl bg-surface-subtle group-hover:bg-brand-50 group-hover:text-brand-900 text-text-secondary flex items-center justify-center transition-colors">
            <Icon className="w-5 h-5" />
          </div>

          <div className="flex items-center gap-1.5">
            {tile.badgeLabel && (
              <span
                className={`px-2 py-0.5 rounded-full text-xs font-bold  ${
                  tile.badgeVariant === "rose"
                    ? "bg-danger-surface text-danger-text border border-danger-border"
                    : "bg-surface-subtle text-text-secondary border border-border-default"
                }`}
              >
                {tile.badgeLabel}
              </span>
            )}

            {tile.href && (
              <ArrowRight className="w-4 h-4 text-text-muted group-hover:text-brand-primary transition-colors ml-1" />
            )}
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-text-primary group-hover:text-brand-primary transition-colors leading-tight">
            {tile.title}
          </h3>
          <p className="text-xs text-text-secondary mt-1 line-clamp-2 leading-relaxed">
            {tile.description}
          </p>
        </div>
      </div>
    </div>
  );

  if (tile.href) {
    return (
      <Link href={tile.href} className="block h-full">
        {content}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={tile.onClick}
      className="block text-left w-full h-full focus:outline-hidden"
    >
      {content}
    </button>
  );
}

// ============================================================================
// Default Export with Suspense
// ============================================================================

export default function MorePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-6">
          <div className="h-14 border-b border-border-subtle bg-surface-base animate-pulse" />
          <div className="h-64 rounded-xl border border-border-default bg-surface-base animate-pulse" />
        </div>
      }
    >
      <MorePageContent />
    </Suspense>
  );
}
