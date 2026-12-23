#!/usr/bin/env node
/**
 * OHMployee Ecosystem — Automated SQL Schema & RPC Anti-Regression Gate
 * File: scripts/check-sql-contracts.mjs
 *
 * Runs automatically on every `npm test` and `npm run lint`.
 *
 * What it enforces across the ENTIRE OHMployee ecosystem:
 *   1. Authoritative Table Column Registry:
 *      Parses all `CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`, and dynamic
 *      `EXECUTE format('ALTER TABLE public.%I ADD COLUMN ...')` statements
 *      across `supabase/migrations/*.sql` to build the live column dictionary
 *      for every `public.*` table in OHMployee (Stores, Plantilla, Slots,
 *      Allocations, Vacancies, Applicants, HR Emploc, Approvals, Coverage
 *      Groups, Workforce Pool, Users/RBAC, Audit Logs, etc.).
 *   2. Universal INSERT / UPDATE Column Validation:
 *      Scans the latest definition of every SQL function (`CREATE OR REPLACE FUNCTION`)
 *      and top-level DML in active migrations, verifying that every
 *      `INSERT INTO public.<table> (...)` and `UPDATE public.<table> SET ...`
 *      references ONLY columns that physically exist on that table.
 *   3. Cross-Module RPC Invariant & Anti-Overwrite Lock (19 Core RPCs):
 *      Verifies that the latest definition of critical RPCs across Plantilla,
 *      Vacancy, HR Emploc, Approvals, Coverage, Users/RBAC, and Audit Logs
 *      retains all required table operations and architectural invariants.
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");
const MIGRATIONS_DIR = path.join(ROOT, "supabase", "migrations");

/**
 * Collects `.sql` migration entries across the local repository and any
 * sibling OHMployee repository (`../ohmployee` or `../ohmployee-web`),
 * deduplicated by filename (local repo takes precedence on exact filename match)
 * and sorted lexicographically.
 */
function collectMigrationEntries() {
  const candidateDirs = [
    path.resolve(ROOT, "..", "ohmployee", "supabase", "migrations"),
    path.resolve(ROOT, "..", "ohmployee-web", "supabase", "migrations"),
    MIGRATIONS_DIR,
  ];
  const byName = new Map();
  for (const dir of candidateDirs) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith(".sql")) continue;
      byName.set(file, { file, fullPath: path.join(dir, file) });
    }
  }
  return Array.from(byName.values()).sort((a, b) =>
    a.file.localeCompare(b.file)
  );
}

function stripSqlComments(sql) {
  return sql.replace(
    /'(?:''|[^'])*'|--[^\r\n]*|\/\*[\s\S]*?\*\//g,
    (match) => {
      if (match.startsWith("'")) return match;
      return " ";
    }
  );
}

/**
 * Step 1: Build the live column catalog for all `public.*` tables from migrations.
 */
function buildTableSchemaCatalog(migrationEntries) {
  const tables = new Map();

  const ensureTable = (tbl) => {
    const key = tbl.toLowerCase().replace(/^["']|["']$/g, "");
    if (!tables.has(key)) {
      tables.set(key, new Set(["id"]));
    }
    return tables.get(key);
  };

  const SQL_CONSTRAINTS = new Set([
    "constraint",
    "primary",
    "foreign",
    "unique",
    "check",
    "exclude",
    "like",
  ]);

  for (const { fullPath } of migrationEntries) {
    const raw = fs.readFileSync(fullPath, "utf-8");
    const clean = stripSqlComments(raw);

    // 1A. Match CREATE TABLE [IF NOT EXISTS] [public.]table_name ( ... )
    const createRegex =
      /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\(/gi;
    let match;
    while ((match = createRegex.exec(clean)) !== null) {
      const tableName = match[1].toLowerCase();
      const colSet = ensureTable(tableName);

      let depth = 1;
      let idx = match.index + match[0].length;
      const startIdx = idx;
      while (idx < clean.length && depth > 0) {
        if (clean[idx] === "(") depth++;
        else if (clean[idx] === ")") depth--;
        idx++;
      }
      const body = clean.slice(startIdx, idx - 1);

      let current = "";
      let pDepth = 0;
      const items = [];
      for (let i = 0; i < body.length; i++) {
        const ch = body[i];
        if (ch === "(") pDepth++;
        else if (ch === ")") pDepth--;
        if (ch === "," && pDepth === 0) {
          items.push(current.trim());
          current = "";
        } else {
          current += ch;
        }
      }
      if (current.trim()) items.push(current.trim());

      for (const item of items) {
        const firstTokenMatch = item.match(/^"?([a-zA-Z0-9_]+)"?\s+/);
        if (!firstTokenMatch) continue;
        const colName = firstTokenMatch[1].toLowerCase();
        if (!SQL_CONSTRAINTS.has(colName)) {
          colSet.add(colName);
        }
      }
    }

    // 1B. Match ALTER TABLE [IF EXISTS] [ONLY] [public.]table_name ... ADD [COLUMN] ...
    const alterRegex =
      /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s+([\s\S]*?);/gi;
    while ((match = alterRegex.exec(clean)) !== null) {
      const tableName = match[1].toLowerCase();
      const alterBody = match[2];
      const colSet = ensureTable(tableName);

      const addColRegex =
        /add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?"?([a-zA-Z0-9_]+)"?\s+(?!constraint\b|primary\b|foreign\b|unique\b|check\b)/gi;
      let addMatch;
      while ((addMatch = addColRegex.exec(alterBody)) !== null) {
        const colName = addMatch[1].toLowerCase();
        if (!SQL_CONSTRAINTS.has(colName)) {
          colSet.add(colName);
        }
      }
    }

    // 1C. Match dynamic `target_tables TEXT[] := ARRAY[...]` + `EXECUTE format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS <col> ...')`
    const arrayTablesMatch = raw.match(
      /target_tables\s+TEXT\[\]\s*:=\s*ARRAY\[([\s\S]*?)\]/i
    );
    if (arrayTablesMatch) {
      const targetTableNames = [];
      const tblTokenRegex = /'([a-zA-Z0-9_]+)'/g;
      let tm;
      while ((tm = tblTokenRegex.exec(arrayTablesMatch[1])) !== null) {
        targetTableNames.push(tm[1].toLowerCase());
      }
      const dynAddColRegex =
        /ALTER\s+TABLE\s+public\.%I\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)\b/gi;
      let dm;
      while ((dm = dynAddColRegex.exec(raw)) !== null) {
        const dynCol = dm[1].toLowerCase();
        for (const tName of targetTableNames) {
          ensureTable(tName).add(dynCol);
        }
      }
    }
  }

  return tables;
}

/**
 * Step 2: Extract the latest definition of every `public.<function_name>` across migrations.
 */
function extractLatestFunctions(migrationEntries) {
  const latestFunctions = new Map();

  const funcRegex =
    /create\s+(?:or\s+replace\s+)?function\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\(([\s\S]*?)\)\s*returns\s+[\s\S]*?as\s+(\$[a-zA-Z0-9_]*\$)([\s\S]*?)\3/gi;

  for (const { file, fullPath } of migrationEntries) {
    const raw = fs.readFileSync(fullPath, "utf-8");
    let match;
    while ((match = funcRegex.exec(raw)) !== null) {
      const funcName = match[1].toLowerCase();
      const rawBody = match[4];
      latestFunctions.set(funcName, {
        funcName,
        file,
        rawBody,
        cleanBody: stripSqlComments(rawBody),
      });
    }
  }

  return latestFunctions;
}

/**
 * Step 3: Validate INSERT and UPDATE column names inside SQL bodies against the schema catalog.
 */
function validateFunctionDmlColumns(funcInfo, tables) {
  const errors = [];
  const { funcName, file, cleanBody } = funcInfo;

  // 3A. Validate INSERT INTO public.<table> (<col1, col2, ...>)
  const insertRegex =
    /insert\s+into\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\(([^)]+)\)\s*(?:overriding\s+[^\s]+\s+value\s*)?(?:values|select)\b/gi;
  let match;
  while ((match = insertRegex.exec(cleanBody)) !== null) {
    const tableName = match[1].toLowerCase();
    const colListRaw = match[2];
    const tableCols = tables.get(tableName);
    if (!tableCols) continue;

    if (colListRaw.includes("(") || colListRaw.includes("select")) continue;

    const cols = colListRaw
      .split(",")
      .map((c) => c.trim().replace(/^["']|["']$/g, "").toLowerCase())
      .filter(Boolean);

    for (const col of cols) {
      if (!/^[a-z0-9_]+$/.test(col)) continue;
      if (!tableCols.has(col)) {
        errors.push(
          `[${file}] Function "${funcName}" INSERT INTO public.${tableName} references non-existent column "${col}".`
        );
      }
    }
  }

  // 3B. Validate UPDATE public.<table> [alias] SET <col1> = ..., <col2> = ...
  const updateRegex =
    /update\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?(?:\s+(?:as\s+)?([a-zA-Z0-9_]+))?\s+set\s+([\s\S]*?)(?:\bwhere\b|\bfrom\b|\breturning\b|;)/gi;
  while ((match = updateRegex.exec(cleanBody)) !== null) {
    const tableName = match[1].toLowerCase();
    const setClause = match[3];
    const tableCols = tables.get(tableName);
    if (!tableCols) continue;

    let current = "";
    let pDepth = 0;
    const assignments = [];
    for (let i = 0; i < setClause.length; i++) {
      const ch = setClause[i];
      if (ch === "(") pDepth++;
      else if (ch === ")") pDepth--;
      if (ch === "," && pDepth === 0) {
        assignments.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    if (current.trim()) assignments.push(current.trim());

    for (const assign of assignments) {
      const lhsMatch = assign.match(/^"?([a-zA-Z0-9_]+)"?\s*=/);
      if (!lhsMatch) continue;
      const col = lhsMatch[1].toLowerCase();
      if (!tableCols.has(col)) {
        errors.push(
          `[${file}] Function "${funcName}" UPDATE public.${tableName} SET references non-existent column "${col}".`
        );
      }
    }
  }

  return errors;
}

/**
 * Step 4: Ecosystem-Wide RPC Invariant Contracts (Anti-Overwrite Protection across 19 Core RPCs).
 */
const RPC_INVARIANT_CONTRACTS = [
  {
    funcName: "approve_plantilla_import_batch",
    module: "Plantilla Baseline Import (ADR-002)",
    requiredPatterns: [
      {
        pattern: /insert\s+into\s+public\.stores\b/i,
        description: "Phase A store creation (INSERT INTO public.stores)",
      },
      {
        pattern: /area_city/i,
        description: "Canonical stores.area_city column usage",
      },
      {
        pattern: /source_import_id/i,
        description: "Canonical stores.source_import_id column usage",
      },
      {
        pattern: /insert\s+into\s+public\.plantilla_slots\b/i,
        description: "ADR-001/002 slot provisioning in public.plantilla_slots",
      },
      {
        pattern: /insert\s+into\s+public\.plantilla_store_links\b/i,
        description: "Roving/store link synchronization in public.plantilla_store_links",
      },
      {
        pattern: /insert\s+into\s+public\.employee_store_allocations\b/i,
        description: "Store HC share allocation in public.employee_store_allocations",
      },
      {
        pattern: /insert\s+into\s+public\.plantilla_import_commit_snapshots\b/i,
        description: "ADR-002 72-hour rollback commit snapshots",
      },
      {
        pattern: /rollback_ready\s*=\s*true/i,
        description: "ADR-002 rollback_ready = true flag on batch approval",
      },
      {
        pattern: /order\s+by\s+row_number\s+desc/i,
        description: "ADR-002 Rule #17 Last-Row-Wins coalescing (ORDER BY row_number DESC)",
      },
      {
        pattern: /update\s+public\.employee_store_allocations[\s\S]{0,220}plantilla_id\s*=\s*v_plantilla_id/i,
        description: "Pre-insert ESA deactivation must include plantilla_id = v_plantilla_id (honors uq_esa_plantilla_store_active)",
      },
    ],
    forbiddenPatterns: [
      {
        pattern: /\bapproval_notes\b/i,
        description: "Non-existent column approval_notes on plantilla_import_batches",
      },
      {
        pattern: /update\s+public\.coverage_groups\s+set[\s\S]{0,220}updated_at\s*=/i,
        description: "Non-existent column updated_at on public.coverage_groups (causes 42703 COMMIT_FAILED on roving re-upload)",
      },
    ],
  },
  {
    funcName: "_evaluate_plantilla_import_rows",
    module: "Plantilla Import Validation & Bi-Directional Identity Lock (ADR-002 Rule #16)",
    requiredPatterns: [
      {
        pattern: /name_emp_conflicts/i,
        description: "ADR-002 Rule #16 Reverse Identity Lock CTE (1 Person = 1 EMPLOYEE_NO)",
      },
      {
        pattern: /db_name_conflict/i,
        description: "Cross-table reverse identity check against DB master records",
      },
      {
        pattern: /fn_normalize_name_suffix/i,
        description: "ADR-002 Rule #16 canonical suffix normalization (JR/SR/II/III/IV/V)",
      },
      {
        pattern: /same_name_distinct_dob/i,
        description: "ADR-002 Rule #16 non-blocking namesake warning when distinct non-null DOBs verify distinct people",
      },
    ],
  },
  {
    funcName: "fn_match_person_name",
    module: "HR Emploc Registry Name Matching — Suffix Preservation (ADR-HREmploc Rule d)",
    requiredPatterns: [
      {
        pattern: /DIFFERENT_SUFFIX/i,
        description: "Distinct normalized suffixes (e.g. Father vs Jr.) must return match=false (DIFFERENT_SUFFIX)",
      },
    ],
  },
  {
    funcName: "_assign_and_deploy_emploc_core",
    module: "HR Emploc Registry Lock & Suffix/DOB Disambiguation (ADR-HREmploc Rules a-d)",
    requiredPatterns: [
      {
        pattern: /employee_number_registry/i,
        description: "Permanent 1:1 employee_number_registry lock & upsert",
      },
      {
        pattern: /POSSIBLE_DUPLICATE_PERSON/i,
        description: "Rule d duplicate person warning with DOB disambiguation",
      },
    ],
  },
  {
    funcName: "confirm_applicant_onboard",
    module: "Onboarding Option A Namesake Protection Guard",
    requiredPatterns: [
      {
        pattern: /linked_plantilla_id/i,
        description: "Option A fast-track requires explicit linkage or name+suffix+contact match (never name-only)",
      },
    ],
  },
  {
    funcName: "confirm_coverage_group_onboarding",
    module: "Coverage Onboarding Option A Namesake Protection Guard",
    requiredPatterns: [
      {
        pattern: /linked_plantilla_id/i,
        description: "Coverage Option A fast-track requires explicit linkage or name+suffix+contact match (never name-only)",
      },
    ],
  },
  {
    funcName: "rollback_plantilla_import_batch",
    module: "Plantilla Import 72-Hour Rollback (ADR-002 Invariant #10)",
    requiredPatterns: [
      {
        pattern: /ROLLBACK_BLOCKED_PROTECTED_OCCUPANT/i,
        description: "Protected external occupant guard before slot closure",
      },
      {
        pattern: /plantilla_import_commit_snapshots/i,
        description: "Snapshot-driven restoration from plantilla_import_commit_snapshots",
      },
      {
        pattern: /from\s+public\.employee_store_allocations\s+a\s+join\s+public\.plantilla\s+p2/i,
        description: "Store deactivation ESA guard must exclude archived/deleted plantilla rows (prevents D1 orphan stores)",
      },
      {
        pattern: /set\s+source_import_id\s*=\s*null/i,
        description: "Detach source_import_id from any batch-created store that legitimately remains active",
      },
    ],
  },
  {
    funcName: "fn_archive_plantilla_data",
    module: "Data Archival — Plantilla ESA & Slot Cascade (D2/D4 Guard)",
    requiredPatterns: [
      {
        pattern: /update\s+public\.plantilla_slots\s+set[\s\S]{0,160}slot_status\s*=\s*'closed'/i,
        description: "Must close non-closed plantilla_slots during plantilla archive",
      },
      {
        pattern: /update\s+public\.employee_store_allocations\s+set[\s\S]{0,160}is_active\s*=\s*false/i,
        description: "Must deactivate active employee_store_allocations for archived plantilla rows",
      },
    ],
  },
  {
    funcName: "update_plantilla_schedule",
    module: "Plantilla Store-Level Schedule & Rest Days (Rule #6)",
    requiredPatterns: [
      {
        pattern: /employee_store_allocations/i,
        description: "Store-level duty day and shift window persistence on employee_store_allocations",
      },
      {
        pattern: /insert\s+into\s+public\.employee_store_allocations\s*\([^)]*\baccount_id\b/i,
        description: "Must stamp canonical account_id when inserting fresh employee_store_allocations rows so Store View account-scoped queries do not drop roving stores",
      },
      {
        pattern: /fn_compute_anchor_hc_share/i,
        description: "Anchor-first 2-decimal Largest Remainder normalization for roving HC shares (0.34/0.33/0.33 = 1.00)",
      },
    ],
  },
  {
    funcName: "fn_plantilla_separation_to_vacancy",
    module: "Plantilla Separation -> Slot & Vacancy Reopening (Rule #1)",
    requiredPatterns: [
      {
        pattern: /reopen_or_create_vacancy_for_plantilla/i,
        description: "Automatic vacancy reopening delegation upon employee separation",
      },
    ],
  },
  {
    funcName: "reopen_or_create_vacancy_for_plantilla",
    module: "Vacancy Reopening & Previous Applicant Archival",
    requiredPatterns: [
      {
        pattern: /update\s+public\.applicants\b/i,
        description: "Archives previous cycle applicants when reopening a vacated store slot",
      },
    ],
  },
  {
    funcName: "list_web_vacancies",
    module: "Vacancy Module (ADR-001 Rule 4 Open Capacity)",
    requiredPatterns: [
      {
        pattern: /row_capabilities/i,
        description: "Role-scoped row_capabilities payload for Vacancy UI",
      },
      {
        pattern: /get_my_role_level\s*\(/i,
        description: "Resolves effective acting role level via get_my_role_level()",
      },
      {
        pattern: /i_have_full_access\s*\(/i,
        description: "Respects acting session via i_have_full_access()",
      },
      {
        pattern: /coverage_group_stores/i,
        description: "Excludes stationary stores covered by active/approved Coverage Groups per ADR-002",
      },
      {
        pattern: /get_active_acting_session\s*\(/i,
        description: "Loads active acting session via get_active_acting_session() for Quick Role Switch",
      },
      {
        pattern: /v_acting\.id\s+IS\s+NOT\s+NULL[\s\S]{0,300}?array_length\s*\(\s*v_acting\.acting_group_ids[\s\S]{0,120}?array_length\s*\(\s*v_acting\.acting_account_ids/i,
        description: "Grants Global Visibility when active acting session has empty acting_group_ids and acting_account_ids",
      },
    ],
  },
  {
    funcName: "fn_assert_vacancy_closeable",
    module: "Vacancy Closure Active-Applicant Guard",
    requiredPatterns: [
      {
        pattern: /applicants/i,
        description: "Active applicant guard blocking vacancy closure when candidates are in pipeline",
      },
      {
        pattern: /hr_emploc/i,
        description: "Active HR Emploc guard blocking vacancy closure when onboarding is pending",
      },
      {
        pattern: /archived_at\s+IS\s+NULL/i,
        description: "Excludes archived plantilla rows when checking active deployed headcount",
      },
      {
        pattern: /is_deleted/i,
        description: "Excludes soft-deleted plantilla rows when checking active deployed headcount",
      },
    ],
  },
  {
    funcName: "handle_closure_approval",
    module: "Vacancy & Store Closure Cascade Trigger",
    requiredPatterns: [
      {
        pattern: /fn_assert_vacancy_closeable/i,
        description: "Pre-closure active candidate assertion",
      },
      {
        pattern: /update\s+public\.plantilla_slots\b/i,
        description: "Closes dangling open/pipeline slots in plantilla_slots upon closure approval",
      },
    ],
  },
  {
    funcName: "list_web_hr_emplocs",
    module: "HR Emploc Queue List",
    requiredPatterns: [
      {
        pattern: /row_capabilities/i,
        description: "Role-scoped row_capabilities and document count metadata",
      },
      {
        pattern: /p_queue\s*=\s*'review'[\s\S]{0,80}?status\s+not\s+in\s*\(\s*'Backout'\s*,\s*'Moved to Plantilla'\s*\)/i,
        description: "Review queue excludes status = 'Moved to Plantilla' (deployed rows cannot appear in Review)",
      },
    ],
  },
  {
    funcName: "get_web_hr_emploc_summary",
    module: "HR Emploc Queue Summary Counters",
    requiredPatterns: [
      {
        pattern: /for_emploc/i,
        description: "Queue counter breakdown including for_emploc stage",
      },
      {
        pattern: /hr_status\s*=\s*'For Review'[\s\S]{0,80}?status\s+not\s+in\s*\(\s*'Backout'\s*,\s*'Moved to Plantilla'\s*\)/i,
        description: "Review count excludes status = 'Moved to Plantilla'",
      },
    ],
  },
  {
    funcName: "get_web_hr_emploc_detail",
    module: "HR Emploc Drawer Detail & Capabilities",
    requiredPatterns: [
      {
        pattern: /row_capabilities/i,
        description: "Detail row_capabilities and attachment hydration",
      },
    ],
  },
  {
    funcName: "_assign_and_deploy_emploc_core",
    module: "HR Emploc -> Plantilla Deployment Core",
    requiredPatterns: [
      {
        pattern: /insert\s+into\s+(?:public\.)?plantilla\b/i,
        description: "Deploys onboarded HR Emploc record into public.plantilla",
      },
      {
        pattern: /status\s*=\s*'Moved to Plantilla'\s*,\s*hr_status\s*=\s*'Transferred'/i,
        description: "Sets hr_status = 'Transferred' atomically with status = 'Moved to Plantilla' (deploy status sync)",
      },
    ],
  },
  {
    funcName: "approve_new_store_request",
    module: "Approvals — New Store Request Provisioning",
    requiredPatterns: [
      {
        pattern: /insert\s+into\s+public\.stores\b/i,
        description: "Creates active store in public.stores upon NSR approval",
      },
    ],
  },
  {
    funcName: "resolve_audit_actor_id",
    module: "Core Safe Audit Logging (Rule #2)",
    requiredPatterns: [
      {
        pattern: /users_profile/i,
        description: "Safe actor resolution against users_profile / auth.users",
      },
    ],
  },
  {
    funcName: "fn_audit_log",
    module: "Core Audit Log Trigger (Rule #2)",
    requiredPatterns: [
      {
        pattern: /resolve_audit_actor_id/i,
        description: "Uses safe actor resolver to prevent FK constraint crashes",
      },
    ],
  },
  {
    funcName: "get_my_allowed_accounts",
    module: "Core RBAC & Account Scope Resolution",
    requiredPatterns: [
      {
        pattern: /user_scopes/i,
        description: "Direct account scopes unioned with group scopes via public.user_scopes",
      },
      {
        pattern: /temp_permission_overrides/i,
        description: "Temporary permission overrides included in allowed accounts",
      },
    ],
  },
  {
    funcName: "expire_temp_overrides",
    module: "RBAC — Temporary Permission Override Expiry Cleanup",
    requiredPatterns: [
      {
        pattern: /fn_cleanup_temp_override_user_scopes/i,
        description: "Expiry must purge temp-added user_scopes rows (prevents expired overrides from leaking account access)",
      },
      {
        pattern: /user_scopes/i,
        description: "Cleanup targets public.user_scopes so get_my_allowed_account_ids no longer resolves expired accounts",
      },
    ],
  },
  {
    funcName: "upsert_user_profile_and_scopes",
    module: "User Management & HRCO Scope Sync",
    requiredPatterns: [
      {
        pattern: /user_scopes/i,
        description: "Synchronizes user_scopes assignments on profile save",
      },
    ],
  },
  {
    funcName: "fn_reevaluate_hrco_auto_tags",
    module: "User Management -> HRCO Source of Truth Backfill",
    requiredPatterns: [
      {
        pattern: /plantilla_hrco_assignments/i,
        description: "Synchronizes plantilla_hrco_assignments and accounts.hrco_user_id",
      },
    ],
  },
  {
    funcName: "get_vacancy_penalties",
    module: "Vacancy Penalty Report via Mother Account (ADR-001/002)",
    requiredPatterns: [
      {
        pattern: /account_name/i,
        description: "Uses canonical public.accounts.account_name column",
      },
      {
        pattern: /store_name/i,
        description: "Uses canonical public.stores.store_name column",
      },
      {
        pattern: /get_my_allowed_account_ids/i,
        description: "Enforces caller RBAC account scoping via get_my_allowed_account_ids()",
      },
      {
        pattern: /plantilla_slots/i,
        description: "Derives vacancy accrual at physical slot granularity (ADR-001/002)",
      },
      {
        pattern: /vacancy_penalty_rates/i,
        description: "Resolves effective-dated rates from public.vacancy_penalty_rates",
      },
      {
        pattern: /hc_share/i,
        description: "Pro-rates roving coverage groups using canonical hc_share",
      },
      {
        pattern: /wa\.covered_vacancy_id\s+IS\s+NOT\s+NULL/i,
        description: "Splits workforce_assignments EXISTS checks into indexable partial-index branches",
      },
    ],
    forbiddenPatterns: [
      {
        pattern: /\ba\.name\b/i,
        description: "Non-existent column accounts.name (must use account_name)",
      },
      {
        pattern: /\bs\.name\b/i,
        description: "Non-existent column stores.name (must use store_name)",
      },
      {
        pattern: /v\.status\s*=\s*'Open'/i,
        description: "Legacy vacancies.status = 'Open' filter (must derive from plantilla_slots)",
      },
    ],
  },
  {
    funcName: "submit_headcount_request",
    module: "Approvals — Headcount Request Submission & Proposed Position",
    requiredPatterns: [
      {
        pattern: /insert\s+into\s+public\.headcount_requests\s*\([\s\S]*\bproposed_position_title\b/i,
        description: "Persists proposed_position_title when inserting headcount_requests rows",
      },
      {
        pattern: /hc_request_stores/i,
        description: "Preserves ADR-003 roving hc_request_stores polymorphic store ingestion",
      },
      {
        pattern: /fn_derive_island_group/i,
        description: "Preserves canonical fn_derive_island_group island group resolution",
      },
    ],
  },
  {
    funcName: "approve_headcount_request",
    module: "Approvals — Headcount Approval Position Guard",
    requiredPatterns: [
      {
        pattern: /position_id\s+is\s+null/i,
        description: "Guards against approving unresolved proposed positions (position_unresolved)",
      },
      {
        pattern: /approved_pending_vcode/i,
        description: "Transitions approved headcount requests to approved_pending_vcode",
      },
    ],
  },
  {
    funcName: "submit_new_store_request",
    module: "Approvals — New Store Request Submission & Proposed Mother Account",
    requiredPatterns: [
      {
        pattern: /insert\s+into\s+public\.new_store_requests\s*\([\s\S]*\bproposed_mother_account_name\b/i,
        description: "Persists proposed_mother_account_name when inserting new_store_requests rows",
      },
    ],
  },
  {
    funcName: "approve_new_store_request",
    module: "Approvals — New Store Approval Mother Account Guard",
    requiredPatterns: [
      {
        pattern: /account_id\s+is\s+null/i,
        description: "Guards against approving unresolved proposed mother accounts",
      },
    ],
  },
  {
    funcName: "resolve_proposed_master_data",
    module: "Approvals — Master Data Standardization RPC",
    requiredPatterns: [
      {
        pattern: /(?:auth_user_id|get_current_profile_id)/i,
        description: "Resolves caller profile via auth_user_id / get_current_profile_id()",
      },
      {
        pattern: /'Super Admin'/i,
        description: "Authorizes canonical Super Admin role",
      },
      {
        pattern: /'Head Admin'/i,
        description: "Authorizes canonical Head Admin role",
      },
      {
        pattern: /'Encoder'/i,
        description: "Authorizes canonical Encoder role",
      },
      {
        pattern: /position_name_snapshot/i,
        description: "Syncs headcount_requests.position_name_snapshot upon standardization",
      },
    ],
    forbiddenPatterns: [
      {
        pattern: /r\.role_name\s+IN\s*\(\s*'SA'\s*,\s*'HA'\s*,\s*'Encoder'\s*\)/i,
        description: "Legacy shorthand-only role check ('SA', 'HA', 'Encoder') missing canonical 'Super Admin'/'Head Admin'",
      },
    ],
  },
  {
    funcName: "trg_enforce_user_hierarchy",
    module: "Security Wave 1 — users_profile Self-Update Guard",
    requiredPatterns: [
      { pattern: /\baccount_id\b/i, description: "Blocks self-update of users_profile.account_id" },
      { pattern: /\bgroup_id\b/i, description: "Blocks self-update of users_profile.group_id" },
      { pattern: /\bscope_type\b/i, description: "Blocks self-update of users_profile.scope_type" },
      { pattern: /\bhrco_global_visibility\b/i, description: "Blocks self-update of users_profile.hrco_global_visibility" },
      { pattern: /\barchived_at\b/i, description: "Blocks self-update of users_profile.archived_at" },
      { pattern: /\barchived_by\b/i, description: "Blocks self-update of users_profile.archived_by" },
    ],
  },
  {
    funcName: "submit_headcount_amendment_request",
    module: "Security Wave 1 & 2 — Quota Amendment UUID Scope, IDOR & Column Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Uses uuid[] get_my_allowed_account_ids() for v_account_id comparison" },
      { pattern: /v_vacancy\.account_id/i, description: "Binds authoritative account_id from target vacancy" },
      { pattern: /v_vacancy\.employment_type/i, description: "Derives workforce_type from physical vacancies.employment_type column" },
    ],
    forbiddenPatterns: [
      {
        pattern: /v_account_id\s*=\s*ANY\s*\(\s*public\.get_my_allowed_accounts\s*\(/i,
        description: "Type mismatch comparing uuid v_account_id against text[] get_my_allowed_accounts()",
      },
      {
        pattern: /v_vacancy\.workforce_type/i,
        description: "Non-existent column vacancies.workforce_type (must derive from employment_type)",
      },
    ],
  },
  {
    funcName: "rpc_submit_vacancy_closure_request",
    module: "Security Wave 1 — Vacancy Closure Auth & Scope Guard",
    requiredPatterns: [
      { pattern: /auth\.uid\(\)\s+is\s+null/i, description: "Enforces authenticated caller check" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account-scope validation on target vacancy" },
      { pattern: /get_my_profile_id\s*\(/i, description: "Derives requested_by_user_id from caller profile instead of trusting caller parameter" },
    ],
  },
  {
    funcName: "log_import_commit_failure",
    module: "Security Wave 1 — Import Commit Failure RBAC Guard",
    requiredPatterns: [
      { pattern: /fn_can_approve_plantilla_import\s*\(/i, description: "Enforces Head Admin / Super Admin import approval authority" },
    ],
  },
  // ── Security Wave 2 — Concurrency, Quorum, Temp Override FK & Atomic Push Leases ──
  {
    funcName: "_assign_and_deploy_emploc_core",
    module: "Security Wave 2 (High #14) — Emploc Deployment Slot Lock & Blocked Guard",
    requiredPatterns: [
      { pattern: /from\s+public\.plantilla_slots[\s\S]*for\s+update/i, description: "Locks target plantilla_slots row FOR UPDATE before plantilla insert" },
      { pattern: /SLOT_TRANSITION_BLOCKED/i, description: "Raises on blocked fn_set_slot_status transition" },
    ],
  },
  {
    funcName: "assign_floating_employee_to_store",
    module: "Security Wave 2 (High #14) — Floating Deployment Slot Enforcement",
    requiredPatterns: [
      { pattern: /for\s+update\s+skip\s+locked/i, description: "Uses FOR UPDATE SKIP LOCKED on open slot claim" },
      { pattern: /NO_OPEN_SLOT/i, description: "Raises 22023 when stationary store has no available open slot" },
    ],
  },
  {
    funcName: "confirm_applicant_onboard",
    module: "Security Wave 2 (High #14) — Vacancy, Requirement & Option A Slot Locks",
    requiredPatterns: [
      { pattern: /from\s+public\.vacancies[\s\S]*for\s+update/i, description: "Locks parent vacancy row FOR UPDATE before onboarding" },
      { pattern: /from\s+public\.vacancy_requirements[\s\S]*for\s+update/i, description: "Locks vacancy_requirements row FOR UPDATE" },
      { pattern: /order\s+by\s+id[\s\S]*for\s+update/i, description: "Locks Option A fast-track slots in deterministic id order" },
    ],
  },
  {
    funcName: "fn_sync_slot_to_hr_processing",
    module: "Security Wave 2 (High #14) — Multi-Slot SKIP LOCKED Sync",
    requiredPatterns: [
      { pattern: /for\s+update\s+skip\s+locked/i, description: "Uses FOR UPDATE SKIP LOCKED when selecting unowned slot" },
    ],
  },
  {
    funcName: "approve_applicant_movement_request",
    module: "Security Wave 2 (High #15) — AMR Row Lock & State Guard",
    requiredPatterns: [
      { pattern: /from\s+public\.applicant_movement_requests[\s\S]*for\s+update/i, description: "Locks movement request FOR UPDATE before stage transition" },
      { pattern: /and\s+status\s*=\s*'pending'/i, description: "Guards stage approval UPDATE with AND status = 'pending'" },
    ],
  },
  {
    funcName: "reject_applicant_movement_request",
    module: "Security Wave 2 (High #15) — AMR Rejection Lock & State Guard",
    requiredPatterns: [
      { pattern: /from\s+public\.applicant_movement_requests[\s\S]*for\s+update/i, description: "Locks movement request FOR UPDATE before rejection" },
      { pattern: /and\s+status\s*=\s*'pending'/i, description: "Guards rejection UPDATE with AND status = 'pending'" },
    ],
  },
  {
    funcName: "approve_deactivation_requests_batch",
    module: "Security Wave 2 (High #15) — Deactivation Batch Deterministic Lock",
    requiredPatterns: [
      { pattern: /order\s+by\s+id[\s\S]*for\s+update/i, description: "Locks deactivation batch rows in deterministic id order" },
      { pattern: /and\s+status\s*=\s*'Pending'/i, description: "Guards batch approval UPDATE with AND status = 'Pending'" },
    ],
  },
  {
    funcName: "reject_deactivation_requests_batch",
    module: "Security Wave 2 (High #15) — Deactivation Batch Rejection Lock",
    requiredPatterns: [
      { pattern: /order\s+by\s+id[\s\S]*for\s+update/i, description: "Locks deactivation batch rows in deterministic id order" },
      { pattern: /and\s+status\s*=\s*'Pending'/i, description: "Guards batch rejection UPDATE with AND status = 'Pending'" },
    ],
  },
  {
    funcName: "review_vacancy_closure_request",
    module: "Security Wave 2 (High #15) — Vacancy Closure Review Lock & State Guard",
    requiredPatterns: [
      { pattern: /from\s+public\.vacancy_closure_requests[\s\S]*for\s+update/i, description: "Locks closure request FOR UPDATE before review" },
      { pattern: /and\s+status\s*=\s*'Pending'/i, description: "Guards closure review UPDATE with AND status = 'Pending'" },
    ],
  },
  {
    funcName: "reject_account_request_v2",
    module: "Security Wave 2 (M8) — Transactional Account Rejection RPC",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Enforces SA/HA authorization via i_have_full_access()" },
      { pattern: /from\s+public\.account_requests[\s\S]*for\s+update/i, description: "Locks account_requests row FOR UPDATE" },
      { pattern: /status::text\s*=\s*'pending'/i, description: "Guards UPDATE with pending-only state check" },
    ],
  },
  {
    funcName: "set_user_active",
    module: "Security Wave 2 (High #16) — Super Admin Quorum Advisory Lock",
    requiredPatterns: [
      { pattern: /pg_advisory_xact_lock\s*\(\s*hashtext\s*\(\s*'ohmployee:super_admin_quorum'/i, description: "Serializes last-active Super Admin check with advisory xact lock" },
    ],
  },
  {
    funcName: "fn_archive_user_account",
    module: "Security Wave 2 (High #16) — Archive Last Super Admin Quorum Lock",
    requiredPatterns: [
      { pattern: /pg_advisory_xact_lock\s*\(\s*hashtext\s*\(\s*'ohmployee:super_admin_quorum'/i, description: "Serializes last-active Super Admin check before archive" },
    ],
  },
  {
    funcName: "upsert_user_profile_and_scopes",
    module: "Security Wave 2 (High #16 & M7) — Super Admin Quorum & Temp Override Scope Isolation",
    requiredPatterns: [
      { pattern: /pg_advisory_xact_lock\s*\(\s*hashtext\s*\(\s*'ohmployee:super_admin_quorum'/i, description: "Serializes last-active Super Admin demotion guard" },
      { pattern: /temp_override_id\s+is\s+null/i, description: "Preserves active temp_override_id scopes during permanent scope replace" },
    ],
    forbiddenPatterns: [
      {
        pattern: /delete\s+from\s+public\.user_scopes\s+where\s+user_id\s*=\s*v_profile_id\s*;/i,
        description: "Unfiltered user_scopes delete wipes active temp_override_id scopes",
      },
    ],
  },
  {
    funcName: "grant_temp_permission_override",
    module: "Security Wave 2 (M7) — Temp Override Scope FK Provenance",
    requiredPatterns: [
      { pattern: /temp_override_id/i, description: "Tags temporary user_scopes rows with temp_override_id FK" },
    ],
  },
  {
    funcName: "fn_cleanup_temp_override_user_scopes",
    module: "Security Wave 2 (M7) — FK-Owned Temp Override Cleanup",
    requiredPatterns: [
      { pattern: /temp_override_id\s*=\s*p_override_id/i, description: "Cleans only user_scopes owned by temp_override_id FK" },
    ],
  },
  {
    funcName: "start_acting_session",
    module: "Security Wave 2 (M7) — Serialized Acting Session Activation",
    requiredPatterns: [
      { pattern: /pg_advisory_xact_lock/i, description: "Serializes concurrent acting session activations per Super Admin" },
    ],
  },
  {
    funcName: "acquire_push_dispatch_lease",
    module: "Security Wave 2 (High #16) — Atomic Push Dispatch Lease RPC",
    requiredPatterns: [
      { pattern: /status\s*=\s*'processing'/i, description: "Atomically transitions dispatch row into processing lease" },
      { pattern: /on\s+conflict\s*\(\s*notification_id\s*,\s*device_token_id\s*\)/i, description: "Handles concurrent initial insert atomically via ON CONFLICT" },
    ],
  },
  {
    funcName: "record_push_dispatch_attempt",
    module: "Security Wave 2 (High #16) — Push Dispatch Delivered Guard",
    requiredPatterns: [
      { pattern: /status\s*<>\s*'delivered'/i, description: "Prevents stale failed workers from overwriting delivered dispatches" },
    ],
  },
  {
    funcName: "check_ohmni_rate_limit",
    module: "Security Wave 3 — Server-Side OHMni Rate Limiter",
    requiredPatterns: [
      { pattern: /auth\.uid\(\)\s*is\s+null/i, description: "Requires authenticated auth.uid() caller" },
      { pattern: /from\s+public\.ohmni_rate_limits[\s\S]*for\s+update/i, description: "Locks ohmni_rate_limits row FOR UPDATE" },
    ],
  },
  // Wave 5 (M1, M2, M9) Anti-Regression Guards
  {
    funcName: "get_plantilla_unassigned_hrco_count",
    module: "Security Wave 5 (M1) — Account Scope Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Allows SA/HA via i_have_full_access()" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "get_plantilla_needs_hrco_employees",
    module: "Security Wave 5 (M1) — Account Scope Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Allows SA/HA via i_have_full_access()" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "get_account_positions_detailed",
    module: "Security Wave 5 (M1) — Account Scope Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Allows SA/HA via i_have_full_access()" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "manage_account_position",
    module: "Security Wave 5 (M2) — Data Team Role & Account Scope Guard",
    requiredPatterns: [
      { pattern: /not\s+in\s*\(\s*100\s*,\s*90\s*,\s*30\s*\)/i, description: "Restricts execution strictly to Data Team (100, 90, 30)" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "approve_pool_vacancy_request",
    module: "Security Wave 5 (M2) — Requesting Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces requesting_account_id scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "reject_pool_vacancy_request",
    module: "Security Wave 5 (M2) — Requesting Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces requesting_account_id scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "execute_hc_reduction",
    module: "Security Wave 5 (M2) — Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account_id scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "process_position_request",
    module: "Security Wave 5 (M2) — Role Level & Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_role_level\s*\(/i, description: "Uses get_my_role_level() (acting-session aware)" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account_id scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "submit_position_request",
    module: "Security Wave 5 (M2) — Role & Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_role_level\s*\(/i, description: "Blocks Viewer and unprivileged roles" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces p_account_id scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "get_user_drilldown",
    module: "Security Wave 5 (M2) — OM Cross-Account Drilldown Scope Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Restricts full drilldown to SA/HA via i_have_full_access()" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Scopes OM drilldown to shared allowed accounts" },
    ],
  },
  {
    funcName: "sweep_orphan_emploc_storage_objects",
    module: "Security Wave 5 (M2) — Service Role / Full Access Lock",
    requiredPatterns: [
      { pattern: /service_role/i, description: "Permits service_role caller" },
      { pattern: /i_have_full_access\s*\(/i, description: "Permits SA/HA caller via i_have_full_access()" },
    ],
  },
  {
    funcName: "approve_mika_import",
    module: "Security Wave 5 (M9) — Atomic MIKA Approval RPC",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Enforces SA/HA authorization via i_have_full_access()" },
      { pattern: /from\s+public\.mika_import_logs[\s\S]*for\s+update/i, description: "Locks mika_import_logs row FOR UPDATE" },
      { pattern: /on\s+conflict\s*\(\s*employee_no\s*\)/i, description: "Upserts open ghost cases atomically via partial unique index" },
    ],
  },
  {
    funcName: "rollback_mika_import",
    module: "Security Wave 5 (M9) — Atomic MIKA Rollback RPC",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Enforces SA/HA authorization via i_have_full_access()" },
      { pattern: /from\s+public\.mika_import_logs[\s\S]*for\s+update/i, description: "Locks mika_import_logs row FOR UPDATE" },
    ],
  },
  {
    funcName: "reject_mika_import",
    module: "Security Wave 5 (M9) — Atomic MIKA Rejection RPC",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Enforces SA/HA authorization via i_have_full_access()" },
      { pattern: /from\s+public\.mika_import_logs[\s\S]*for\s+update/i, description: "Locks mika_import_logs row FOR UPDATE" },
    ],
  },
  {
    funcName: "absorb_employees",
    module: "Security Wave 5 (M9) — Atomic Employee Absorption RPC",
    requiredPatterns: [
      { pattern: /from\s+public\.plantilla[\s\S]*for\s+update/i, description: "Locks source plantilla rows FOR UPDATE" },
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces source/target account scope for non-full-access callers" },
    ],
  },
  // Wave 7 Security Audit Anti-Regression Guards
  {
    funcName: "check_and_consume_ohmni_daily_quota",
    module: "Security Wave 7 — Atomic OHMni Quota Consumption RPC",
    requiredPatterns: [
      { pattern: /pg_advisory_xact_lock\s*\(/i, description: "Serializes quota check+insert per user with advisory lock" },
      { pattern: /ohmni_usage_logs/i, description: "Tracks atomic usage in ohmni_usage_logs" },
    ],
  },
  {
    funcName: "rpc_mika_cross_check",
    module: "Security Wave 7 — MIKA Cross-Check Full Access & Schema Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Restricts cross-check execution via i_have_full_access()" },
      { pattern: /a\.account_name/i, description: "Uses canonical public.accounts.account_name column" },
      { pattern: /acc\.account_name/i, description: "Checks existence against canonical public.accounts.account_name column" },
    ],
    forbiddenPatterns: [
      { pattern: /\b(a|acc)\.name\b/i, description: "Non-existent column accounts.name (must use account_name)" },
    ],
  },
  {
    funcName: "rpc_payroll_cross_check",
    module: "Security Wave 7 — Payroll Cross-Check Full Access & Schema Guard",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Restricts payroll cross-check execution via i_have_full_access()" },
      { pattern: /a\.account_name/i, description: "Uses canonical public.accounts.account_name column" },
    ],
    forbiddenPatterns: [
      { pattern: /\ba\.name\b/i, description: "Non-existent column accounts.name (must use account_name)" },
    ],
  },
  {
    funcName: "fn_cencom_weekly_delta",
    module: "Security Wave 7 — CENCOM Weekly Delta Auth & RBAC Guard",
    requiredPatterns: [
      { pattern: /auth\.uid\(\)\s+is\s+null/i, description: "Requires authenticated session" },
      { pattern: /i_have_full_access\s*\(/i, description: "Allows SA/HA via i_have_full_access()" },
      { pattern: /get_my_role_level\s*\(/i, description: "Enforces CENCOM role authorization via get_my_role_level()" },
    ],
  },
  {
    funcName: "get_reliever_request_conflict",
    module: "Security Wave 7 — Reliever Conflict Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Scopes reliever conflict check to get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "close_vacancy_request",
    module: "Security Wave 7 — Vacancy Close RBAC, Scope & State Guard",
    requiredPatterns: [
      { pattern: /(?:i_have_account_scope|get_my_allowed_account_ids)\s*\(/i, description: "Enforces account scope via i_have_account_scope()" },
      { pattern: /fn_assert_vacancy_closeable\s*\(/i, description: "Enforces fn_assert_vacancy_closeable state gate" },
    ],
  },
  {
    funcName: "assign_applicant_to_vacancy",
    module: "Security Wave 7 — Applicant Assignment Account Scope Guard",
    requiredPatterns: [
      { pattern: /(?:i_have_account_scope|get_my_allowed_account_ids)\s*\(/i, description: "Enforces vacancy account scope via i_have_account_scope()" },
    ],
  },
  {
    funcName: "move_to_plantilla",
    module: "Security Wave 7 — Move to Plantilla Auth, Scope & ADR-001 Slot Lock",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
    forbiddenPatterns: [
      {
        pattern: /update\s+public\.plantilla_slots\s+set\b/i,
        description: "ADR-001 Rule 1 violation: direct DML UPDATE on public.plantilla_slots outside fn_set_slot_status()",
      },
    ],
  },
  {
    funcName: "update_deployed_employee_id",
    module: "Security Wave 7 — Deployed Employee ID RBAC & Account Scope Guard",
    requiredPatterns: [
      { pattern: /get_my_allowed_account_ids\s*\(/i, description: "Enforces account scope via get_my_allowed_account_ids()" },
    ],
  },
  {
    funcName: "get_web_vacancy_summary",
    module: "Security Wave 7 — Acting-Session Aware Vacancy Summary",
    requiredPatterns: [
      { pattern: /i_have_full_access\s*\(/i, description: "Respects acting session via i_have_full_access()" },
      { pattern: /get_my_role_level\s*\(/i, description: "Resolves effective acting role level via get_my_role_level()" },
    ],
  },
  {
    funcName: "start_acting_session",
    module: "Security Wave 7 — Acting Session Backdoor Removal",
    forbiddenPatterns: [
      {
        pattern: /ohmpayatt@proton\.me/i,
        description: "Hardcoded recovery email backdoor removed in Wave 7",
      },
    ],
  },
  {
    funcName: "get_web_current_user_context",
    module: "Security Hardening — Owner Email RBAC Removal",
    forbiddenPatterns: [
      {
        pattern: /ohmpayatt@proton\.me/i,
        description: "Hardcoded owner email RBAC bypass removed from get_web_current_user_context",
      },
    ],
  },
  {
    funcName: "trg_enforce_user_hierarchy",
    module: "Security Wave 7 — Role ID Null & Role Text Desync Guard",
    requiredPatterns: [
      { pattern: /Invalid role_id/i, description: "Rejects nonexistent NEW.role_id" },
      { pattern: /role text must match role_id/i, description: "Prevents NEW.role text desync from NEW.role_id" },
    ],
  },
  {
    funcName: "list_web_plantilla_employees",
    module: "Performance & Index Health — Direct Plantilla Query + Pre-Pagination",
    requiredPatterns: [
      { pattern: /FROM\s+public\.plantilla\s+p/i, description: "Queries public.plantilla directly instead of v_plantilla_safe correlated subqueries" },
      { pattern: /p\.is_deleted\s*=\s*false/i, description: "Preserves non-deleted filter parity with v_plantilla_safe" },
      { pattern: /i_have_full_access\s*\(/i, description: "Preserves acting-session full access check" },
      { pattern: /get_active_acting_session\s*\(/i, description: "Loads active acting session via get_active_acting_session() for Quick Role Switch" },
      {
        pattern: /v_acting\.id\s+IS\s+NOT\s+NULL[\s\S]{0,300}?array_length\s*\(\s*v_acting\.acting_group_ids[\s\S]{0,120}?array_length\s*\(\s*v_acting\.acting_account_ids/i,
        description: "Grants Global Visibility when active acting session has empty acting_group_ids and acting_account_ids",
      },
    ],
    forbiddenPatterns: [
      { pattern: /FROM\s+public\.v_plantilla_safe\b/i, description: "Regresses to v_plantilla_safe 11-subquery view per row before pagination" },
    ],
  },
  {
    funcName: "search_global_index",
    module: "Performance & Index Health — Trigram-Indexable Global Search & Split Anti-Joins",
    requiredPatterns: [
      { pattern: /replace\s*\(\s*COALESCE\s*\(\s*p\.employee_name/i, description: "Matches idx_plantilla_emp_name_norm_trgm expression" },
      { pattern: /he\.applicant_name\s+IS\s+NULL\s+OR\s+NOT\s+EXISTS/i, description: "Splits NOT EXISTS anti-joins into indexable predicates" },
    ],
    forbiddenPatterns: [
      { pattern: /upper\s*\(\s*replace\s*\(\s*COALESCE\s*\(\s*p\.employee_name/i, description: "Breaks gin_trgm_ops index matching with redundant upper() wrapper" },
    ],
  },
  {
    funcName: "_assign_and_deploy_emploc_core",
    module: "HR Emploc — plantilla_deployment_type_check, Coverage Slot Activation & Store Links Parity",
    requiredPatterns: [
      { pattern: /coverage_slot_id,\s*coverage_group_id,\s*deployment_type[\s\S]*?'Roving',\s*'Active'/i, description: "Inserts 'Roving' for Coverage deployments to satisfy plantilla_deployment_type_check" },
      { pattern: /fn_sync_coverage_slot_to_active\s*\(/i, description: "Activates coverage_slots via existing fn_sync_coverage_slot_to_active RPC" },
      { pattern: /INSERT\s+INTO\s+public\.plantilla_store_links[\s\S]*?FROM\s+public\.coverage_group_stores/i, description: "Seeds plantilla_store_links from coverage_group_stores before fn_sync_employee_store_allocations" },
      { pattern: /v_anchor_store_name/i, description: "Resolves canonical anchor store_name instead of copying concatenated hr_emploc.store_name" },
    ],
    forbiddenPatterns: [
      { pattern: /'Coverage',\s*'Active'/i, description: "Inserts 'Coverage' into plantilla.deployment_type which violates plantilla_deployment_type_check" },
      { pattern: /'Pool',\s*'Active'/i, description: "Inserts 'Pool' into plantilla.deployment_type which violates plantilla_deployment_type_check" },
      { pattern: /fn_occupy_coverage_slot/i, description: "Calls non-existent public.fn_occupy_coverage_slot function" },
    ],
  },
  {
    funcName: "fn_sync_employee_store_allocations",
    module: "Plantilla — Coverage Group ESA Fallback Parity",
    requiredPatterns: [
      { pattern: /FROM\s+masters\s+m[\s\S]*?JOIN\s+public\.coverage_group_stores\s+cgs/i, description: "Falls back to coverage_group_stores when plantilla_store_links rows are absent for Coverage Group roving employees" },
    ],
    forbiddenPatterns: [],
  },
];

// Core tables whose DML columns are strictly enforced across all latest RPCs
const ENFORCED_DML_TABLES = new Set([
  "stores",
  "plantilla",
  "plantilla_slots",
  "plantilla_store_links",
  "employee_store_allocations",
  "plantilla_import_batches",
  "plantilla_import_rows",
  "plantilla_import_commit_snapshots",
  "vacancies",
  "applicants",
  "hr_emploc",
  "hr_emploc_import_batches",
  "hr_emploc_import_rows",
  "headcount_requests",
  "coverage_groups",
  "coverage_group_stores",
  "coverage_requests",
  "workforce_assignments",
  "workforce_assignment_requests",
  "workforce_pool_slots",
  "new_store_requests",
  "deactivation_requests",
  "account_group_transfer_requests",
  "users_profile",
  "accounts",
  "groups",
  "audit_logs",
  "slot_history",
  "vacancy_penalty_rates",
]);

function main() {
  if (!fs.existsSync(MIGRATIONS_DIR)) {
    console.error(`[sql-guard] Migrations directory not found: ${MIGRATIONS_DIR}`);
    process.exit(1);
  }

  const migrationEntries = collectMigrationEntries();

  const allTables = buildTableSchemaCatalog(migrationEntries);
  const enforcedTables = new Map();
  for (const tbl of ENFORCED_DML_TABLES) {
    if (allTables.has(tbl)) {
      enforcedTables.set(tbl, allTables.get(tbl));
    }
  }

  const latestFunctions = extractLatestFunctions(migrationEntries);
  const violations = [];

  // 1. Check DML columns in the latest definition of all functions touched in active migrations (20262606000050+)
  for (const [, funcInfo] of latestFunctions) {
    const isModernMigration =
      (funcInfo.file.startsWith("20262606") &&
        funcInfo.file >= "20262606000050") ||
      funcInfo.file.startsWith("202611");
    if (!isModernMigration) {
      continue;
    }
    const dmlErrors = validateFunctionDmlColumns(funcInfo, enforcedTables);
    violations.push(...dmlErrors);
  }

  // 2. Check Ecosystem-Wide RPC Invariant Contracts on latest function bodies
  for (const contract of RPC_INVARIANT_CONTRACTS) {
    const funcInfo = latestFunctions.get(contract.funcName.toLowerCase());
    if (!funcInfo) {
      violations.push(
        `[Missing RPC] Critical function "${contract.funcName}" (${contract.module}) was not found in migrations.`
      );
      continue;
    }

    for (const req of contract.requiredPatterns || []) {
      if (!req.pattern.test(funcInfo.cleanBody)) {
        violations.push(
          `[${funcInfo.file}] Regression in "${contract.funcName}" (${contract.module}): Missing required invariant -> ${req.description}`
        );
      }
    }

    for (const forbid of contract.forbiddenPatterns || []) {
      if (forbid.pattern.test(funcInfo.cleanBody)) {
        violations.push(
          `[${funcInfo.file}] Regression in "${contract.funcName}" (${contract.module}): Contains forbidden pattern -> ${forbid.description}`
        );
      }
    }
  }

  // 3. Enforce unique numeric version prefixes inside local supabase/migrations/
  if (fs.existsSync(MIGRATIONS_DIR)) {
    const localByPrefix = new Map();
    for (const file of fs.readdirSync(MIGRATIONS_DIR)) {
      if (!file.endsWith(".sql")) continue;
      const prefix = file.split("_")[0];
      if (!localByPrefix.has(prefix)) localByPrefix.set(prefix, []);
      localByPrefix.get(prefix).push(file);
    }
    for (const [prefix, list] of localByPrefix.entries()) {
      if (list.length > 1) {
        violations.push(
          `[Duplicate Migration Version Prefix] Numeric version "${prefix}" is used by multiple files in supabase/migrations/: ${list.join(", ")}. Each migration must have a unique version prefix.`
        );
      }
    }
  }

  // 4. Enforce assign_floating_employee_to_store latest-migration invariants (anti-regression)
  {
    const assignFn = latestFunctions.get("assign_floating_employee_to_store");
    if (assignFn) {
      const latestAssignMig = assignFn.file;
      const sql = assignFn.cleanBody;
      if (/\bslot_number\b/i.test(sql)) {
        violations.push(`[assign_floating_employee_to_store] ${latestAssignMig} references non-existent "slot_number"; use "slot_ordinal".`);
      }
      if (/WHERE\s+user_id\s*=\s*auth\.uid\(\)/i.test(sql)) {
        violations.push(`[assign_floating_employee_to_store] ${latestAssignMig} references non-existent "users_profile.user_id"; use "auth_user_id".`);
      }
      const updateIdx = sql.indexOf("UPDATE public.plantilla");
      const insertIdx = sql.indexOf("INSERT INTO public.employee_store_allocations");
      if (insertIdx !== -1 && (updateIdx === -1 || updateIdx > insertIdx)) {
        violations.push(`[assign_floating_employee_to_store] ${latestAssignMig} must UPDATE public.plantilla BEFORE INSERT INTO public.employee_store_allocations so plantilla triggers do not deactivate new roving allocations.`);
      }
      if (insertIdx !== -1 && !/INSERT INTO public\.employee_store_allocations[^;]*\bemployee_no\b/i.test(sql)) {
        violations.push(`[assign_floating_employee_to_store] ${latestAssignMig} must include NOT NULL column "employee_no" in employee_store_allocations INSERT.`);
      }
    }
  }

  // 5. Enforce account_position_requests PostgREST column guard (accounts.account_name, not accounts.name)
  {
    const positionQueryFile = path.join(ROOT, "src", "lib", "queries", "positionRequests.ts");
    if (fs.existsSync(positionQueryFile)) {
      const src = fs.readFileSync(positionQueryFile, "utf8");
      if (/accounts\s*\(\s*name\s*\)/i.test(src) || /accounts\?\.\s*name\b/i.test(src)) {
        violations.push(
          "[positionRequests] references non-existent column accounts.name; use accounts.account_name."
        );
      }
    }
  }

  // 6. Auto-fix bare auth.uid() / auth.role() in new RLS policies (> 20262701000050) for initPlan caching
  {
    const localFiles = fs.existsSync(MIGRATIONS_DIR)
      ? fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f > "20262701000050_")
      : [];
    for (const file of localFiles) {
      const fullPath = path.join(MIGRATIONS_DIR, file);
      const original = fs.readFileSync(fullPath, "utf8");
      let updated = original.replace(
        /CREATE\s+POLICY\b[\s\S]*?;/gi,
        (policyBlock) => {
          let fixed = policyBlock.replace(/\(\s*SELECT\s+auth\.uid\(\)\s*\)/gi, "auth.uid()");
          fixed = fixed.replace(/\bauth\.uid\(\)/gi, "(SELECT auth.uid())");
          fixed = fixed.replace(/\(\s*SELECT\s+auth\.role\(\)\s*\)/gi, "auth.role()");
          fixed = fixed.replace(/\bauth\.role\(\)/gi, "(SELECT auth.role())");
          return fixed;
        }
      );
      if (updated !== original) {
        fs.writeFileSync(fullPath, updated, "utf8");
        console.log(`[sql-guard] Auto-wrapped bare auth.uid()/auth.role() in ${file} for RLS initPlan.`);
      }
    }
  }

  // 7. Security Anti-Regression Gate: Protected Views MUST stay security_invoker = true & no anon SELECT
  {
    const PROTECTED_VIEWS = [
      "vw_vacancy_list",
      "v_plantilla_safe",
      "vw_vacancy_detail",
      "v_dashboard_hrco_breakdown",
      "headcount_summary",
      "v_workforce_pool_employees",
      "v_workforce_store_temporary_coverage",
      "v_vacancy_deployment_indicators",
      "vw_applicant_funnel",
      "v_coverage_applicant_store_footprint",
    ];
    const viewState = new Map(
      PROTECTED_VIEWS.map((v) => [v, { invoker: false, anonSelect: false, lastFile: null }])
    );

    for (const { file, fullPath } of migrationEntries) {
      const clean = stripSqlComments(fs.readFileSync(fullPath, "utf-8"));
      const events = [];

      const createViewRe =
        /create\s+(?:or\s+replace\s+)?view\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?(\s+with\s*\([^)]*\))?\s+as\b/gi;
      let m;
      while ((m = createViewRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "create",
          name: m[1].toLowerCase(),
          invoker: /security_invoker\s*=\s*true/i.test(m[2] || ""),
        });
      }

      const dropViewRe =
        /drop\s+view\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\b/gi;
      while ((m = dropViewRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "drop_view",
          name: m[1].toLowerCase(),
        });
      }

      const alterViewRe =
        /alter\s+view\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s+set\s*\(\s*security_invoker\s*=\s*(true|false)\s*\)/gi;
      while ((m = alterViewRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "alter",
          name: m[1].toLowerCase(),
          invoker: m[2].toLowerCase() === "true",
        });
      }

      const grantViewRe =
        /grant\s+[^;]*\bselect\b[^;]*\bon\s+(?:table\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s+to\s+([^;]+);/gi;
      while ((m = grantViewRe.exec(clean)) !== null) {
        if (/\banon\b/i.test(m[2])) {
          events.push({ idx: m.index, type: "grant_anon", name: m[1].toLowerCase() });
        }
      }

      const revokeViewRe =
        /revoke\s+[^;]*\b(?:select|all)\b[^;]*\bon\s+(?:table\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s+from\s+([^;]+);/gi;
      while ((m = revokeViewRe.exec(clean)) !== null) {
        if (/\banon\b/i.test(m[2]) || /\bpublic\b/i.test(m[2])) {
          events.push({ idx: m.index, type: "revoke_anon", name: m[1].toLowerCase() });
        }
      }

      events.sort((a, b) => a.idx - b.idx);
      for (const ev of events) {
        const st = viewState.get(ev.name);
        if (!st) continue;
        if (ev.type === "create" || ev.type === "alter") {
          st.invoker = ev.invoker;
          st.lastFile = file;
        } else if (ev.type === "drop_view") {
          st.invoker = false;
          st.anonSelect = false;
          st.lastFile = file;
        } else if (ev.type === "grant_anon") {
          st.anonSelect = true;
          st.lastFile = file;
        } else if (ev.type === "revoke_anon") {
          st.anonSelect = false;
          st.lastFile = file;
        }
      }

      // Forward guard for new migrations (> 20262701000053_): every CREATE OR REPLACE VIEW must enforce security_invoker = true
      if (file > "20262701000053_") {
        const localViewFinal = new Map();
        for (const ev of events) {
          if (ev.type === "create" || ev.type === "alter") {
            localViewFinal.set(ev.name, ev.invoker);
          }
        }
        for (const [vName, isInvoker] of localViewFinal.entries()) {
          if (!isInvoker) {
            violations.push(
              `[${file}] View "public.${vName}" created/replaced without security_invoker = true (use WITH (security_invoker = true) or ALTER VIEW ... SET (security_invoker = true)).`
            );
          }
        }
      }
    }

    for (const [vName, st] of viewState.entries()) {
      if (!st.invoker) {
        violations.push(
          `[${st.lastFile || "migrations"}] Security regression: protected view "public.${vName}" does not have security_invoker = true in its latest migration state.`
        );
      }
      if (st.anonSelect) {
        violations.push(
          `[${st.lastFile || "migrations"}] Security regression: protected view "public.${vName}" has SELECT granted to anon.`
        );
      }
    }
  }

  // 8. Security Anti-Regression Gate: SECURITY DEFINER REVOKE FROM PUBLIC, anon Lock
  // 9. Wave 3 Anti-Regression Gate: Stale RPC Overload Elimination & Single-Signature Lock
  {
    const SERVICE_ROLE_ONLY_RPCS = new Set([
      "fn_amr_execute_transfer",
      "fn_amr_execute_swap",
      "fn_amr_release_reservation",
      "create_workforce_notification",
      "get_workforce_push_payload",
      "record_push_dispatch_attempt",
      "enqueue_hr_emploc_docs_cleanup",
      "process_storage_cleanup_queue",
      "_rnw_notify_roles",
      "fn_can_review_coverage_request",
      "fn_sync_slot_to_open",
      "fn_generate_cencom_weekly_snapshot",
      "fn_backfill_vacancy_source_from_request",
      "fn_cleanup_temp_override_user_scopes",
      "expire_temp_overrides",
      "fn_reopen_vacancy_on_slot_open",
      "fn_trg_store_closure_cascade_vacancies",
    ]);
    const AUTH_ONLY_RPCS = new Set([
      "submit_headcount_amendment_request",
      "rpc_submit_vacancy_closure_request",
      "log_import_commit_failure",
      "get_plantilla_timeline",
      "approve_coverage_request",
      "assign_floating_employee_to_store",
      "confirm_applicant_onboard",
      "create_coverage_group",
      "create_deactivation_request",
      "grant_temp_permission_override",
      "check_ohmni_rate_limit",
      "check_and_consume_ohmni_daily_quota",
      "fn_cencom_weekly_delta",
      "get_reliever_request_conflict",
      "rpc_mika_cross_check",
      "rpc_payroll_cross_check",
      "close_vacancy_request",
      "assign_applicant_to_vacancy",
      "approve_new_store_request",
      "move_to_plantilla",
      "update_deployed_employee_id",
      "get_web_vacancy_summary",
      "get_plantilla_unassigned_hrco_count",
      "get_plantilla_needs_hrco_employees",
      "get_account_positions_detailed",
      "manage_account_position",
      "approve_pool_vacancy_request",
      "reject_pool_vacancy_request",
      "execute_hc_reduction",
      "process_position_request",
      "submit_position_request",
      "get_user_drilldown",
      "sweep_orphan_emploc_storage_objects",
      "approve_mika_import",
      "rollback_mika_import",
      "reject_mika_import",
      "absorb_employees",
      "plantilla_update_separation",
    ]);
    const DROPPED_RPCS = new Set(["resign_plantilla_employee"]);
    const PUBLIC_SECURITY_DEFINER_ALLOWLIST = new Set([
      "get_request_account_signup_options",
      "fn_check_governance_control",
    ]);
    const SINGLE_SIGNATURE_LOCK = new Map([
      ["_rnw_notify_roles", 10],
      ["approve_coverage_request", 3],
      ["assign_floating_employee_to_store", 5],
      ["confirm_applicant_onboard", 13],
      ["create_coverage_group", 6],
      ["create_deactivation_request", 2],
      ["fn_can_review_coverage_request", 1],
      ["grant_temp_permission_override", 7],
      ["fn_sync_slot_to_open", 5],
      ["plantilla_update_separation", 5],
    ]);

    const countArgArity = (argStr) => {
      const trimmed = (argStr || "").trim();
      if (!trimmed) return 0;
      let depth = 0;
      let commas = 0;
      for (let i = 0; i < trimmed.length; i++) {
        const ch = trimmed[i];
        if (ch === "(" || ch === "[") depth++;
        else if (ch === ")" || ch === "]") depth = Math.max(0, depth - 1);
        else if (ch === "," && depth === 0) commas++;
      }
      return commas + 1;
    };

    const rpcPrivState = new Map();
    const ensureRpc = (name) => {
      if (!rpcPrivState.has(name)) {
        rpcPrivState.set(name, {
          exists: false,
          arities: new Set(),
          revokedPublic: false,
          revokedAnon: false,
          revokedAuth: false,
          lastFile: null,
        });
      }
      return rpcPrivState.get(name);
    };

    let rateLimitTableRls = false;
    let rateLimitTableRevoked = false;
    let ghostOpenUniqueIndex = false;

    for (const { file, fullPath } of migrationEntries) {
      const clean = stripSqlComments(fs.readFileSync(fullPath, "utf-8"));
      const events = [];

      if (/alter\s+table\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?ohmni_rate_limits"?\s+enable\s+row\s+level\s+security\s*;/i.test(clean)) {
        rateLimitTableRls = true;
      }
      if (/revoke\s+all\s+on\s+(?:table\s+)?(?:"?public"?\.)?"?ohmni_rate_limits"?\s+from\s+[^;]*\bpublic\b[^;]*\banon\b[^;]*\bauthenticated\b/i.test(clean)) {
        rateLimitTableRevoked = true;
      }
      if (/create\s+unique\s+index\s+(?:if\s+not\s+exists\s+)?"?uq_possible_ghost_employees_open_employee_no"?\b/i.test(clean)) {
        ghostOpenUniqueIndex = true;
      }
      if (/drop\s+index\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?uq_possible_ghost_employees_open_employee_no"?\b/i.test(clean)) {
        ghostOpenUniqueIndex = false;
      }

      const createFnRe =
        /create\s+(?:or\s+replace\s+)?function\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\(([\s\S]*?)\)\s*returns\s+([a-zA-Z0-9_\s[\]()."]+?)(?=\s+language\b|\s+as\b)/gi;
      let m;
      while ((m = createFnRe.exec(clean)) !== null) {
        const headerTail = clean.slice(m.index, Math.min(clean.length, m.index + 800));
        const isSecDef = /\bsecurity\s+definer\b/i.test(headerTail.split(/\bas\s+\$/i)[0] || headerTail);
        const isTrigger = /^\s*trigger\b/i.test(m[3]);
        events.push({
          idx: m.index,
          type: "create",
          name: m[1].toLowerCase(),
          arity: countArgArity(m[2]),
          isSecDef,
          isTrigger,
        });
      }

      const dropFnRe =
        /drop\s+function\s+(?:if\s+exists\s+)?(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\(([^;]*?)\)\s*(?:cascade|restrict)?\s*;/gi;
      while ((m = dropFnRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "drop",
          name: m[1].toLowerCase(),
          arity: countArgArity(m[2]),
        });
      }

      const revokeFnRe =
        /revoke\s+(?:all|execute)\s+on\s+function\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\([^)]*\)\s+from\s+([^;]+);/gi;
      while ((m = revokeFnRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "revoke",
          name: m[1].toLowerCase(),
          roles: m[2].toLowerCase(),
        });
      }

      const grantFnRe =
        /grant\s+(?:all|execute)\s+on\s+function\s+(?:"?public"?\.)?"?([a-zA-Z0-9_]+)"?\s*\([^)]*\)\s+to\s+([^;]+);/gi;
      while ((m = grantFnRe.exec(clean)) !== null) {
        events.push({
          idx: m.index,
          type: "grant",
          name: m[1].toLowerCase(),
          roles: m[2].toLowerCase(),
        });
      }

      events.sort((a, b) => a.idx - b.idx);
      const localSecDefCreated = new Set();
      const localRevokedPublic = new Set();

      for (const ev of events) {
        const st = ensureRpc(ev.name);
        if (ev.type === "create") {
          st.arities.add(ev.arity);
          st.exists = st.arities.size > 0;
          st.lastFile = file;
          if (file > "20262701000053_" && ev.isSecDef && !ev.isTrigger) {
            localSecDefCreated.add(ev.name);
          }
        } else if (ev.type === "drop") {
          st.arities.delete(ev.arity);
          st.exists = st.arities.size > 0;
          st.lastFile = file;
        } else if (ev.type === "revoke") {
          if (/\bpublic\b/.test(ev.roles)) {
            st.revokedPublic = true;
            localRevokedPublic.add(ev.name);
          }
          if (/\banon\b/.test(ev.roles)) st.revokedAnon = true;
          if (/\bauthenticated\b/.test(ev.roles)) st.revokedAuth = true;
          st.lastFile = file;
        } else if (ev.type === "grant") {
          if (/\bpublic\b/.test(ev.roles)) st.revokedPublic = false;
          if (/\banon\b/.test(ev.roles)) st.revokedAnon = false;
          if (/\bauthenticated\b/.test(ev.roles)) st.revokedAuth = false;
          st.lastFile = file;
        }
      }

      // Forward guard for new migrations (> 20262701000053_): new SECURITY DEFINER non-trigger RPCs must REVOKE FROM PUBLIC
      if (file > "20262701000053_") {
        for (const fnName of localSecDefCreated) {
          if (PUBLIC_SECURITY_DEFINER_ALLOWLIST.has(fnName)) continue;
          if (!localRevokedPublic.has(fnName)) {
            violations.push(
              `[${file}] SECURITY DEFINER RPC "public.${fnName}" is missing an explicit "REVOKE ALL ON FUNCTION public.${fnName}(...) FROM PUBLIC, anon;" statement.`
            );
          }
        }
      }
    }

    for (const fnName of SERVICE_ROLE_ONLY_RPCS) {
      const st = rpcPrivState.get(fnName);
      if (!st || !st.exists) continue;
      if (!st.revokedPublic || !st.revokedAnon || !st.revokedAuth) {
        violations.push(
          `[${st.lastFile}] Security regression: internal/service-role RPC "public.${fnName}" must remain revoked from PUBLIC, anon, and authenticated.`
        );
      }
    }

    for (const fnName of AUTH_ONLY_RPCS) {
      const st = rpcPrivState.get(fnName);
      if (!st || !st.exists) continue;
      if (!st.revokedPublic || !st.revokedAnon) {
        violations.push(
          `[${st.lastFile}] Security regression: authenticated RPC "public.${fnName}" must remain revoked from PUBLIC and anon.`
        );
      }
    }

    for (const fnName of DROPPED_RPCS) {
      const st = rpcPrivState.get(fnName);
      if (st && st.exists) {
        violations.push(
          `[${st.lastFile}] Security regression: legacy unauthenticated RPC "public.${fnName}" must remain dropped.`
        );
      }
    }

    for (const [fnName, expectedArity] of SINGLE_SIGNATURE_LOCK.entries()) {
      const st = rpcPrivState.get(fnName);
      if (!st || st.arities.size !== 1 || !st.arities.has(expectedArity)) {
        const found = st ? Array.from(st.arities).sort((a, b) => a - b).join(", ") : "none";
        violations.push(
          `[${st?.lastFile || "migrations"}] Security Wave 3 overload regression: "public.${fnName}" must have exactly 1 active signature (${expectedArity} args), found arities: [${found}].`
        );
      }
    }

    if (!rateLimitTableRls || !rateLimitTableRevoked) {
      violations.push(
        "[Security Wave 3] Table public.ohmni_rate_limits must remain RLS-enabled and revoked from PUBLIC, anon, and authenticated."
      );
    }

    if (!ghostOpenUniqueIndex) {
      violations.push(
        "[Security Wave 5 (M9)] Partial unique index uq_possible_ghost_employees_open_employee_no on public.possible_ghost_employees must remain active."
      );
    }

    // 15k+ Scale Indexes & Cross-Check RPC ACLs (20262701000059)
    const scaleIndexes = [
      "idx_plantilla_account_id_status",
      "idx_plantilla_vcode",
      "idx_slot_history_slot_id_created_at_desc",
      "idx_hr_emploc_applicant_id",
      "idx_plantilla_last_name_trgm",
      "idx_plantilla_first_name_trgm",
      "idx_plantilla_employee_no_trgm",
      "idx_plantilla_vcode_trgm",
    ];
    const allMigrationSql = migrationEntries
      .map((m) => fs.readFileSync(m.fullPath, "utf8"))
      .join("\n");
    for (const idxName of scaleIndexes) {
      const hasIdx = new RegExp(`CREATE\\s+INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+${idxName}\\b`, "i").test(allMigrationSql);
      if (!hasIdx) {
        violations.push(`[15k Scale] Missing required index ${idxName} in migrations.`);
      }
    }

    for (const rpcName of ["rpc_mika_cross_check", "rpc_payroll_cross_check"]) {
      const hasRevoke = new RegExp(`REVOKE\\s+ALL\\s+ON\\s+FUNCTION\\s+public\\.${rpcName}\\(jsonb\\)\\s+FROM\\s+PUBLIC,\\s*anon`, "i").test(allMigrationSql);
      const hasGrant = new RegExp(`GRANT\\s+EXECUTE\\s+ON\\s+FUNCTION\\s+public\\.${rpcName}\\(jsonb\\)\\s+TO\\s+authenticated`, "i").test(allMigrationSql);
      if (!hasRevoke || !hasGrant) {
        violations.push(`[15k Scale] ${rpcName}(jsonb) must revoke from PUBLIC, anon and grant to authenticated.`);
      }
    }

    // [QA Phantom Slots] 20262701000061 must close (never reopen) archived-Active
    // plantilla slots and retire separated-staff plantilla_store_links.
    const qaCleanup = migrationEntries.find(
      (m) => m.file === "20262701000061_clean_qa_phantom_slots.sql"
    );
    if (!qaCleanup) {
      violations.push(
        "[QA Phantom Slots] Missing migration 20262701000061_clean_qa_phantom_slots.sql."
      );
    } else {
      const qaSql = fs.readFileSync(qaCleanup.fullPath, "utf8");
      const qaRules = [
        [/UPDATE\s+public\.plantilla_slots[\s\S]*?slot_status\s*=\s*'closed'/i, "must close phantom slots"],
        [/closure_reason_code\s*=\s*'QA_RESET'/i, "must stamp closure_reason_code = 'QA_RESET'"],
        [/p\.is_archived\s*=\s*true/i, "must scope to is_archived plantilla"],
        [/p\.status\s*=\s*'Active'/i, "must scope to archived-but-Active plantilla"],
        [/s\.slot_status\s*=\s*'occupied'/i, "must scope to occupied slots"],
        [/UPDATE\s+public\.plantilla_store_links[\s\S]*?status\s*=\s*'Resigned'/i, "must retire stale links as Resigned"],
        [/p\.separation_status\s+IN\s*\(\s*'Resigned'\s*,\s*'Endo'\s*,\s*'AWOL'\s*\)/i, "must scope links to genuine separations"],
      ];
      for (const [re, desc] of qaRules) {
        if (!re.test(qaSql)) {
          violations.push(`[QA Phantom Slots] Migration 20262701000061 ${desc}.`);
        }
      }
      if (/slot_status\s*=\s*'open'/i.test(qaSql)) {
        violations.push(
          "[QA Phantom Slots] Migration 20262701000061 must not reopen slots (use QA_RESET close, not 'open')."
        );
      }
    }
  }

  // [NSR Reviewer Name Guard] BUG: "New Store Request Approved" notification
  // rendered "approved by ,." because NULLIF(TRIM(last || ', ' || first), ', ')
  // trims to ',' which never equals ', '. Lock the CONCAT_WS-based resolution.
  {
    const nsrApprove = latestFunctions.get("approve_new_store_request");
    if (!nsrApprove) {
      violations.push("[NSR Reviewer Name Guard] Missing approve_new_store_request.");
    } else {
      if (/\|\|\s*'\s*,\s*'\s*\|\|/.test(nsrApprove.cleanBody) && /NULLIF\s*\(\s*TRIM\s*\(\s*COALESCE\s*\(\s*up\.last_name/i.test(nsrApprove.cleanBody)) {
        violations.push(
          "[NSR Reviewer Name Guard] approve_new_store_request must not build reviewer name via last || ', ' || first (leaks ',' when names are empty)."
        );
      }
      if (!/CONCAT_WS\s*\(\s*'\s*,\s*'\s*,\s*NULLIF\s*\(\s*TRIM\s*\(\s*up\.last_name\s*\)/i.test(nsrApprove.cleanBody)) {
        violations.push(
          "[NSR Reviewer Name Guard] approve_new_store_request must resolve reviewer name with CONCAT_WS(', ', NULLIF(TRIM(up.last_name), ''), ...)."
        );
      }
    }
  }

  // [Pipeline Drift Invariants] Static guards for the legacy_vcode-scoped
  // vacancy/slot/applicant parity rules. These prevent reintroduction of the
  // composite (store_id/account_id/group_id/position) over-match that closed
  // sibling slots, plus the Filled->archive and terminal-archival contracts.
  {
    const slotSync = latestFunctions.get("fn_sync_closed_slot_to_vacancy");
    if (!slotSync) {
      violations.push("[Pipeline Drift Invariants] Missing fn_sync_closed_slot_to_vacancy.");
    } else {
      if (!/legacy_vcode/i.test(slotSync.cleanBody)) {
        violations.push(
          "[Pipeline Drift Invariants] fn_sync_closed_slot_to_vacancy must match slots to vacancies by legacy_vcode."
        );
      }
      if (
        /\b(store_id|account_id|group_id)\b/i.test(slotSync.cleanBody) ||
        /\bposition\b/i.test(slotSync.cleanBody)
      ) {
        violations.push(
          "[Pipeline Drift Invariants] fn_sync_closed_slot_to_vacancy must not use the composite store/account/group/position key (sibling-slot overmatch)."
        );
      }
    }

    const filledArchive = latestFunctions.get("handle_vacancy_filled_archive");
    if (!filledArchive) {
      violations.push("[Pipeline Drift Invariants] Missing handle_vacancy_filled_archive.");
    } else if (
      !/is_archived\s*:=\s*TRUE/i.test(filledArchive.cleanBody) ||
      !/archived_at/i.test(filledArchive.cleanBody)
    ) {
      violations.push(
        "[Pipeline Drift Invariants] handle_vacancy_filled_archive must archive the vacancy (is_archived := TRUE, archived_at) on Filled."
      );
    }

    const terminalArchival = latestFunctions.get("fn_trg_applicants_terminal_archival");
    if (!terminalArchival) {
      violations.push("[Pipeline Drift Invariants] Missing fn_trg_applicants_terminal_archival.");
    } else {
      for (const stage of ["rejected", "backout", "failed"]) {
        if (!new RegExp(`'${stage}'`, "i").test(terminalArchival.cleanBody)) {
          violations.push(
            `[Pipeline Drift Invariants] fn_trg_applicants_terminal_archival must auto-archive terminal stage '${stage}'.`
          );
        }
      }
    }

    const autoSepSync = latestFunctions.get("fn_trg_plantilla_auto_separation_sync");
    if (!autoSepSync) {
      violations.push("[Plantilla Deactivation Invariants] Missing fn_trg_plantilla_auto_separation_sync.");
    } else {
      for (const status of ["Pending Deactivation", "For Deactivation", "Rejected Deactivation"]) {
        if (!new RegExp(`'${status}'`, "i").test(autoSepSync.cleanBody)) {
          violations.push(
            `[Plantilla Deactivation Invariants] fn_trg_plantilla_auto_separation_sync must exempt '${status}' from auto-Inactive overwrite.`
          );
        }
      }
    }

    const allSqlText = migrationEntries.map((m) => fs.readFileSync(m.fullPath, "utf8")).join("\n");
    if (!/'VACANCY_CLOSED'/i.test(allSqlText)) {
      violations.push(
        "[Pipeline Drift Invariants] slot_reason_codes must retain the seeded 'VACANCY_CLOSED' code (FK for closed slots)."
      );
    }
  }

  // [HR Emploc Attachment Cascade] Enforce the attachment-purge invariant:
  // no live attachment may reference an hr_emploc that is soft-deleted,
  // archived, backed out, or rejected. The cascade trigger must enqueue into
  // storage_cleanup_queue and soft-delete the attachment metadata.
  {
    const cascadeMigFile = "20262701000062_hr_emploc_attachment_archive_cascade.sql";
    const cascadeMig = migrationEntries.find((m) => m.file === cascadeMigFile);
    if (!cascadeMig) {
      violations.push(
        `[HR Emploc Attachment Cascade] Missing migration ${cascadeMigFile} (archive cascade trigger).`
      );
    } else {
      const cascadeSql = fs.readFileSync(cascadeMig.fullPath, "utf8");
      const cascadeRules = [
        [
          /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.tg_hr_emploc_archive_cascade_fn\s*\(\s*\)\s*RETURNS\s+trigger/i,
          "must define trigger function tg_hr_emploc_archive_cascade_fn()",
        ],
        [
          /CREATE\s+TRIGGER\s+trg_hr_emploc_archive_cascade/i,
          "must create trigger trg_hr_emploc_archive_cascade",
        ],
        [
          /AFTER\s+UPDATE\s+OF[^;]*?deleted_at[^;]*?is_archived[^;]*?ON\s+public\.hr_emploc/i,
          "trigger must be AFTER UPDATE OF deleted_at, is_archived ... ON public.hr_emploc",
        ],
        [
          /NEW\.deleted_at\s+IS\s+NOT\s+NULL/i,
          "trigger must fire when deleted_at is set to non-null",
        ],
        [
          /is_archived,\s*false\)\s*=\s*true/i,
          "trigger must fire when is_archived becomes true",
        ],
        [
          /NEW\.status\s*=\s*'Backout'/i,
          "trigger must fire for backed-out parents",
        ],
        [
          /NEW\.hr_status\s*=\s*'Rejected'/i,
          "trigger must fire for rejected parents",
        ],
        [
          /INSERT\s+INTO\s+public\.storage_cleanup_queue/i,
          "must enqueue attachments into storage_cleanup_queue",
        ],
        [
          /UPDATE\s+public\.hr_emploc_correction_attachments[\s\S]*?is_deleted\s*=\s*true/i,
          "must soft-delete attachments (is_deleted = true)",
        ],
        [
          /deleted_reason\s*=\s*'orphaned_parent_archived'/i,
          "must stamp deleted_reason = 'orphaned_parent_archived'",
        ],
      ];
      for (const [re, desc] of cascadeRules) {
        if (!re.test(cascadeSql)) {
          violations.push(`[HR Emploc Attachment Cascade] Migration ${cascadeMigFile} ${desc}.`);
        }
      }
    }

    const cascadeFn = latestFunctions.get("tg_hr_emploc_archive_cascade_fn");
    if (!cascadeFn) {
      violations.push(
        "[HR Emploc Attachment Cascade] Latest definition of tg_hr_emploc_archive_cascade_fn not found."
      );
    } else {
      const body = cascadeFn.cleanBody;
      if (!/INSERT\s+INTO\s+public\.storage_cleanup_queue/i.test(body)) {
        violations.push(
          "[HR Emploc Attachment Cascade] tg_hr_emploc_archive_cascade_fn must enqueue into storage_cleanup_queue."
        );
      }
      if (
        !/UPDATE\s+public\.hr_emploc_correction_attachments/i.test(body) ||
        !/is_deleted\s*=\s*true/i.test(body)
      ) {
        violations.push(
          "[HR Emploc Attachment Cascade] tg_hr_emploc_archive_cascade_fn must soft-delete cascade attachments."
        );
      }
      if (!/deleted_at\s+IS\s+NOT\s+NULL/i.test(body)) {
        violations.push(
          "[HR Emploc Attachment Cascade] tg_hr_emploc_archive_cascade_fn must handle deleted_at."
        );
      }
      if (!/is_archived/i.test(body)) {
        violations.push(
          "[HR Emploc Attachment Cascade] tg_hr_emploc_archive_cascade_fn must handle is_archived."
        );
      }
    }
  }

  // N. Live integrity sweep contract (checks 1a-3b in scripts/integrity/sweep.sql).
  //    CI has no DB credentials, so we statically guarantee the sweep stays runnable:
  //    the file must keep all 9 check ids, and every table/column it reads must exist.
  {
    const sweepFile = path.join(ROOT, "scripts", "integrity", "sweep.sql");
    if (!fs.existsSync(sweepFile)) {
      violations.push("[Integrity Sweep] scripts/integrity/sweep.sql is missing.");
    } else {
      const sweepSql = fs.readFileSync(sweepFile, "utf8");
      for (const id of ["1a", "1b", "1c", "1d", "2a", "2b", "2c", "3a", "3b"]) {
        if (!new RegExp(`'${id}'`).test(sweepSql)) {
          violations.push(`[Integrity Sweep] sweep.sql is missing check '${id}'.`);
        }
      }
      if (/\b(insert|update|delete|drop|alter|truncate|create)\b/i.test(stripSqlComments(sweepSql))) {
        violations.push("[Integrity Sweep] sweep.sql must remain strictly read-only (SELECT only).");
      }
    }
    const SWEEP_COLUMNS = {
      cencom_weekly_snapshots: ["snapshot_type", "snapshot_date", "group_id"],
      groups: ["id"],
      announcement_acknowledgements: ["user_id", "announcement_id"],
      users_profile: ["id", "is_active"],
      announcements: ["id"],
      hr_emploc_correction_attachments: ["hr_emploc_id", "is_deleted", "deleted_at"],
      hr_emploc: ["id", "deleted_at", "is_archived", "hr_status", "status"],
    };
    for (const [tbl, cols] of Object.entries(SWEEP_COLUMNS)) {
      const colSet = allTables.get(tbl);
      if (!colSet) {
        violations.push(`[Integrity Sweep] Table public.${tbl} not found in migrations.`);
        continue;
      }
      for (const col of cols) {
        if (!colSet.has(col)) {
          violations.push(`[Integrity Sweep] Column public.${tbl}.${col} not found in migrations.`);
        }
      }
    }
  }

  // N+1. "More" module integrity audit contract (checks 4a-6b in scripts/integrity/more_audit.sql).
  {
    const moreFile = path.join(ROOT, "scripts", "integrity", "more_audit.sql");
    if (!fs.existsSync(moreFile)) {
      violations.push("[More Integrity Audit] scripts/integrity/more_audit.sql is missing.");
    } else {
      const moreSql = fs.readFileSync(moreFile, "utf8");
      for (const id of ["4a", "4b", "4c", "4d", "4e", "4f", "4g", "4h", "5a", "5b", "5c", "5d", "5e", "5f", "6a", "6b"]) {
        if (!new RegExp(`'${id}'`).test(moreSql)) {
          violations.push(`[More Integrity Audit] more_audit.sql is missing check '${id}'.`);
        }
      }
      if (/\b(insert|update|delete|drop|alter|truncate|create)\b/i.test(stripSqlComments(moreSql))) {
        violations.push("[More Integrity Audit] more_audit.sql must remain strictly read-only (SELECT only).");
      }
    }
    const MORE_COLUMNS = {
      users_profile: ["id", "auth_user_id", "role_id", "role", "is_active"],
      roles: ["id", "role_name"],
      user_scopes: ["user_id", "group_id", "account_id", "is_active", "temp_override_id"],
      temp_permission_overrides: ["is_active", "revoked_at", "expires_at"],
      acting_sessions: ["user_id", "is_active", "ended_at", "expires_at"],
      account_requests: ["status", "auth_user_id"],
      groups: ["group_code", "is_archived"],
      accounts: ["group_id", "is_active", "is_archived", "om_user_id", "atl_user_id", "hrco_user_id"],
      stores: ["account_id", "group_id", "is_active", "is_archived", "om_user_id", "hrco_user_id"],
      mika_import_logs: ["id"],
      possible_ghost_employees: ["import_log_id", "resolved_at", "is_archived", "assigned_encoder_id"],
    };
    for (const [tbl, cols] of Object.entries(MORE_COLUMNS)) {
      const colSet = allTables.get(tbl);
      if (!colSet) {
        violations.push(`[More Integrity Audit] Table public.${tbl} not found in migrations.`);
        continue;
      }
      for (const col of cols) {
        if (!colSet.has(col)) {
          violations.push(`[More Integrity Audit] Column public.${tbl}.${col} not found in migrations.`);
        }
      }
    }
  }

  // 21. Vacancy Summary Badge Anti-Regression Guard: get_web_vacancy_summary terminal_applicants CTE
  //     must NOT filter a.is_archived = false (trg_applicants_terminal_archival sets is_archived = true
  //     on all terminal dropouts, so filtering is_archived = false zeroes out failed_backout).
  {
    const summaryFiles = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort()
      .reverse();
    let found = false;
    for (const file of summaryFiles) {
      const content = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      if (/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.get_web_vacancy_summary\b/i.test(content)) {
        found = true;
        const clean = stripSqlComments(content);
        const cteMatch = clean.match(
          /terminal_applicants\s+AS\s*\(([\s\S]*?)\)\s*(?:,\s*[a-zA-Z_][a-zA-Z0-9_]*\s+AS\s*\(|\s+SELECT\b)/i
        );
        if (!cteMatch) {
          violations.push(
            `[Vacancy Summary Guard] ${file}: get_web_vacancy_summary is missing terminal_applicants CTE.`
          );
        } else if (/(?:coalesce\s*\(\s*)?(?:a\.)?is_archived\b/i.test(cteMatch[1])) {
          violations.push(
            `[Vacancy Summary Guard] ${file}: get_web_vacancy_summary terminal_applicants CTE must not filter a.is_archived = false (terminal dropouts are auto-archived by trg_applicants_terminal_archival).`
          );
        }
        break;
      }
    }
    if (!found) {
      violations.push("[Vacancy Summary Guard] public.get_web_vacancy_summary not found in migrations.");
    }
  }

  // O. RLS Coverage Gate: every static CREATE TABLE public.* in migrations must
  //    have a matching ALTER TABLE ... ENABLE ROW LEVEL SECURITY somewhere in the
  //    migration set (permanent rule to prevent rls_disabled_in_public regressions).
  {
    const createdTables = new Set();
    for (const { fullPath } of migrationEntries) {
      const clean = stripSqlComments(fs.readFileSync(fullPath, "utf8"));
      const createRe = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?\s*\(/gi;
      let m;
      while ((m = createRe.exec(clean)) !== null) {
        createdTables.add(m[1].toLowerCase());
      }
    }
    const rlsEnabledTables = new Set();
    for (const { fullPath } of migrationEntries) {
      const clean = stripSqlComments(fs.readFileSync(fullPath, "utf8"));
      const rlsRe = /alter\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?([a-zA-Z0-9_]+)"?\s+enable\s+row\s+level\s+security/gi;
      let m;
      while ((m = rlsRe.exec(clean)) !== null) {
        rlsEnabledTables.add(m[1].toLowerCase());
      }
    }
    for (const tbl of [...createdTables].sort()) {
      if (!rlsEnabledTables.has(tbl)) {
        violations.push(
          `[RLS Coverage Gate] Table public.${tbl} is created in migrations but never has ENABLE ROW LEVEL SECURITY applied (rls_disabled_in_public risk).`
        );
      }
    }
  }

  // Anti-regression: fn_dashboard_metrics & fn_dashboard_operational_analytics must use derived_status on vw_vacancy_list, never vl.pipeline_status
  for (const fnName of ["fn_dashboard_metrics", "fn_dashboard_operational_analytics"]) {
    const latestEntry = [...migrationEntries].reverse().find((e) =>
      new RegExp(`CREATE\\s+OR\\s+REPLACE\\s+FUNCTION\\s+(?:public\\.)?${fnName}\\b`, "i").test(e.content)
    );
    if (latestEntry && /vl\.pipeline_status/i.test(latestEntry.content)) {
      violations.push(
        `[Dashboard Anti-Regression] ${latestEntry.file} (${fnName}) references nonexistent column vl.pipeline_status on vw_vacancy_list; use vl.derived_status instead.`
      );
    }
  }

  // Anti-regression: v_account_allocation_kpi.slot_vacant_hc & open_hc must derive from slot CTEs
  // (svn.vacant_slots + svr.vacant_hc + csk.slot_vacant_hc) matching required_hc, never raw v.open_hc row count.
  {
    const latestKpiView = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+VIEW\s+(?:public\.)?v_account_allocation_kpi\b/i.test(e.content)
    );
    if (latestKpiView) {
      const clean = stripSqlComments(latestKpiView.content);
      if (/COALESCE\s*\(\s*v\.open_hc\s*,\s*0\s*\)(?:::\s*numeric\s*\(\s*12\s*,\s*4\s*\))?\s+AS\s+slot_vacant_hc/i.test(clean)) {
        violations.push(
          `[Account KPI Parity Guard] ${latestKpiView.file} sets slot_vacant_hc from raw v.open_hc instead of slot-derived (svn.vacant_slots + svr.vacant_hc + csk.slot_vacant_hc).`
        );
      }
      if (!/svn\.vacant_slots[\s\S]*?svr\.vacant_hc[\s\S]*?csk\.slot_vacant_hc[\s\S]*?AS\s+slot_vacant_hc/i.test(clean)) {
        violations.push(
          `[Account KPI Parity Guard] ${latestKpiView.file} must derive slot_vacant_hc from svn.vacant_slots + svr.vacant_hc + csk.slot_vacant_hc to preserve Actual + Pipeline + Vacant = Required.`
        );
      }
      if (!/separation_status[\s\S]*?Floating/i.test(clean)) {
        violations.push(
          `[Account KPI Floating Guard] ${latestKpiView.file} must exclude Floating employees (separation_status <> 'Floating') from active_unallocated_plantilla/filled in v_account_allocation_kpi.`
        );
      }
    }
  }

  // Anti-regression: list_web_vacancies(p_status => 'open') AND get_web_vacancy_summary
  // must both exclude member stores of Coverage Groups whose coverage_slots are already in
  // pipeline/hr_processing/active (no 0.5 roving orphans in Open or Open badge drift).
  {
    const latestListVac = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?list_web_vacancies\b/i.test(e.content)
    );
    if (latestListVac) {
      const clean = stripSqlComments(latestListVac.content);
      if (!/coverage_slots\s+cs_p[\s\S]*?slot_status\s+IN\s*\(\s*'pipeline'\s*,\s*'hr_processing'\s*,\s*'active'\s*\)/i.test(clean)) {
        violations.push(
          `[Vacancy Open CG Guard] ${latestListVac.file} (list_web_vacancies) must exclude member stores of Coverage Groups with pipeline/hr_processing/active coverage_slots from Open tab.`
        );
      }
    }
    const latestVacSummary = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?get_web_vacancy_summary\b/i.test(e.content)
    );
    if (latestVacSummary) {
      const clean = stripSqlComments(latestVacSummary.content);
      if (!/coverage_slots\s+cs_p[\s\S]*?slot_status\s+IN\s*\(\s*'pipeline'\s*,\s*'hr_processing'\s*,\s*'active'\s*\)/i.test(clean)) {
        violations.push(
          `[Vacancy Open CG Guard] ${latestVacSummary.file} (get_web_vacancy_summary) must exclude member stores of Coverage Groups with pipeline/hr_processing/active coverage_slots from Open badge count.`
        );
      }
      if (/\bp_employment_type\b/i.test(clean) && !/\bvl\.employment_type\b/i.test(clean)) {
        violations.push(
          `[Vacancy Summary Guard] ${latestVacSummary.file} (get_web_vacancy_summary) filters by p_employment_type but does not project vl.employment_type in scoped_all.`
        );
      }
      if (!/PARTITION\s+BY\s+oe\.open_cg_id/i.test(clean)) {
        violations.push(
          `[Vacancy Open CG Dedup Guard] ${latestVacSummary.file} (get_web_vacancy_summary) must deduplicate open Coverage Group member stores by open_cg_id so roving HC is counted once per CG.`
        );
      }
    }
    const latestVacView = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+VIEW\s+(?:public\.)?vw_vacancy_list\b/i.test(e.content)
    );
    if (latestVacView) {
      const clean = stripSqlComments(latestVacView.content);
      if (
        !/fn_is_active_pipeline_status/i.test(clean) &&
        !/'confirmed_onboard'::text[\s\S]*?'hired'::text/i.test(clean)
      ) {
        violations.push(
          `[Vacancy Pipeline Guard] ${latestVacView.file} (vw_vacancy_list) must use fn_is_active_pipeline_status() or exclude 'hired' alongside 'confirmed_onboard' from active_applicant_count.`
        );
      }
    }
  }

  // Anti-regression (Wave 8A): get_effective_role must verify is_active = true AND archived_at IS NULL
  // BEFORE honoring get_active_acting_session(), and never fail-open via coalesce(up.is_active, true).
  {
    const latestEffRole = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?get_effective_role\s*\(\s*\)/i.test(e.content)
    );
    if (latestEffRole) {
      const clean = stripSqlComments(latestEffRole.content);
      const fnMatch = clean.match(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?get_effective_role\s*\(\s*\)[\s\S]*?\$[a-zA-Z0-9_]*\$([\s\S]*?)\$[a-zA-Z0-9_]*\$/i
      );
      const body = fnMatch ? fnMatch[1] : clean;
      if (/coalesce\s*\(\s*up\.is_active\s*,\s*true\s*\)/i.test(body)) {
        violations.push(
          `[Wave 8A Role Guard] ${latestEffRole.file} (get_effective_role) must not use fail-open coalesce(up.is_active, true).`
        );
      }
      const activeIdx = body.search(/up\.is_active\s*=\s*true/i);
      const archivedIdx = body.search(/up\.archived_at\s+IS\s+NULL/i);
      const actingIdx = body.search(/get_active_acting_session\s*\(/i);
      if (activeIdx === -1 || archivedIdx === -1) {
        violations.push(
          `[Wave 8A Role Guard] ${latestEffRole.file} (get_effective_role) must enforce both up.is_active = true and up.archived_at IS NULL.`
        );
      } else if (actingIdx !== -1 && (activeIdx > actingIdx || archivedIdx > actingIdx)) {
        violations.push(
          `[Wave 8A Role Guard] ${latestEffRole.file} (get_effective_role) must check up.is_active = true and up.archived_at IS NULL BEFORE get_active_acting_session().`
        );
      }
    }
  }

  // Anti-regression (Wave 8A): check_and_consume_ohmni_daily_quota must derive cap strictly from
  // get_my_role_level() in SQL (ignoring caller-supplied p_daily_cap) and enforce a global daily cap.
  {
    const latestQuotaFn = [...migrationEntries].reverse().find((e) =>
      /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?check_and_consume_ohmni_daily_quota\b/i.test(e.content)
    );
    if (latestQuotaFn) {
      const clean = stripSqlComments(latestQuotaFn.content);
      const fnMatch = clean.match(
        /CREATE\s+OR\s+REPLACE\s+FUNCTION\s+(?:public\.)?check_and_consume_ohmni_daily_quota[\s\S]*?\$[a-zA-Z0-9_]*\$([\s\S]*?)\$[a-zA-Z0-9_]*\$/i
      );
      const body = fnMatch ? fnMatch[1] : clean;
      if (/coalesce\s*\(\s*p_daily_cap/i.test(body)) {
        violations.push(
          `[Wave 8A OHMni Quota Guard] ${latestQuotaFn.file} (check_and_consume_ohmni_daily_quota) must ignore caller-passed p_daily_cap and derive cap from get_my_role_level().`
        );
      }
      if (!/get_my_role_level\s*\(\s*\)/i.test(body)) {
        violations.push(
          `[Wave 8A OHMni Quota Guard] ${latestQuotaFn.file} (check_and_consume_ohmni_daily_quota) must derive per-user daily cap from public.get_my_role_level().`
        );
      }
      if (!/v_global_cap/i.test(body) || !/v_global_used/i.test(body)) {
        violations.push(
          `[Wave 8A OHMni Quota Guard] ${latestQuotaFn.file} (check_and_consume_ohmni_daily_quota) must enforce an atomic global daily cap (v_global_cap / v_global_used).`
        );
      }
    }
  }

  if (violations.length > 0) {
    console.error("\n======================================================================");
    console.error("  [SQL CONTRACT & ANTI-REGRESSION GATE FAILED]");
    console.error("======================================================================");
    for (const v of violations) {
      console.error(`  ✖ ${v}`);
    }
    console.error("======================================================================\n");
    process.exit(1);
  }

  console.log(
    `[sql-guard] SQL_CONTRACTS_OK — verified ${enforcedTables.size} core tables & ${RPC_INVARIANT_CONTRACTS.length} cross-module RPC contracts across ${migrationEntries.length} migrations.`
  );
}

main();
