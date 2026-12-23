#!/usr/bin/env node
/**
 * OHMployee Web — Live Post-Push Staging RPC Smoke Gate
 * Calls public.fn_vacancy_smoke_test() against Staging (STAGING_PROJECT_REF)
 * via the Supabase Management API to catch:
 *   1. Runtime PL/pgSQL column/CTE errors (not caught by CREATE FUNCTION)
 *   2. Vacancy Pipeline badge drift vs active non-hired applicants
 *   3. Roving Coverage Group open HC double-counting
 */

import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

function requireStagingRef() {
  const ref = process.env.STAGING_PROJECT_REF?.trim();
  if (!ref) {
    console.error("[db:smoke:staging] Missing STAGING_PROJECT_REF environment variable.");
    process.exit(1);
  }
  return ref;
}

function getAccessToken() {
  if (process.env.SUPABASE_ACCESS_TOKEN) {
    return process.env.SUPABASE_ACCESS_TOKEN.trim();
  }
  if (process.platform === "win32") {
    const psScript = path.join(ROOT, "scripts", "get-token.ps1");
    if (fs.existsSync(psScript)) {
      try {
        const out = execSync(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psScript}"`, {
          cwd: ROOT,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (out && out.startsWith("sbp_")) return out;
      } catch {
        // Fallback below
      }
    }
  }
  if (process.platform === "darwin") {
    try {
      const raw = execSync('security find-generic-password -s "Supabase CLI" -w 2>/dev/null', {
        encoding: "utf8",
      }).trim();
      if (raw.startsWith("go-keyring-base64:")) {
        return Buffer.from(raw.replace("go-keyring-base64:", ""), "base64").toString("utf8");
      }
      return raw;
    } catch {
      return null;
    }
  }
  return null;
}

async function main() {
  const token = getAccessToken();
  if (!token) {
    console.warn(
      "[db:smoke:staging] ⚠ Skipping live RPC smoke check (no SUPABASE_ACCESS_TOKEN found in env or CLI keychain)."
    );
    return;
  }

  const stagingRef = requireStagingRef();
  const res = await fetch(`https://api.supabase.com/v1/projects/${stagingRef}/database/query`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query: "SELECT public.fn_vacancy_smoke_test() AS result;" }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error(`[db:smoke:staging] ✖ LIVE RPC SMOKE FAILED (HTTP ${res.status}):\n${errText}`);
    process.exit(1);
  }

  const rows = await res.json();
  const result = rows?.[0]?.result;
  if (!result || result.ok !== true) {
    console.error("[db:smoke:staging] ✖ LIVE RPC SMOKE FAILED:", JSON.stringify(rows));
    process.exit(1);
  }

  console.log(
    `[db:smoke:staging] ✔ LIVE RPC SMOKE OK — Open Parity: Vacancy=${result.all_open} / Dashboard=${result.dashboard_open} / CENCOM=${result.cencom_open} (Roving: ${result.roving_open}, Stationary: ${result.stationary_open}) | Pipeline: ${result.all_pipeline} | OrphanPoolSlots: ${result.orphan_pool_slots ?? 0}`
  );
}

main().catch((err) => {
  console.error("[db:smoke:staging] ✖ Unexpected error:", err.message);
  process.exit(1);
});
