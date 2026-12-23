import type { SupabaseClient } from "@supabase/supabase-js";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuidLike(value: string | null | undefined): boolean {
  return typeof value === "string" && UUID_REGEX.test(value.trim());
}

type ProfileRow = {
  id?: string | null;
  auth_user_id?: string | null;
  full_name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  email?: string | null;
};

function buildProfileDisplayName(p: ProfileRow): string {
  const fn = (p.first_name || "").trim();
  const ln = (p.last_name || "").trim();
  if (fn && ln) return `${ln}, ${fn}`;
  if (fn) return fn;
  if (ln) return ln;
  const full = (p.full_name || "").trim();
  if (full && full !== "," && full.replace(/[,\s]/g, "") !== "") return full;
  return (p.email || "").trim();
}

/**
 * Batch-resolves UUID-like actor values to users_profile display names.
 * Returns a map keyed by both users_profile.id and auth_user_id.
 */
export async function resolveProfileNamesByIds(
  supabase: SupabaseClient,
  rawValues: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const ids = Array.from(
    new Set(
      rawValues
        .map((v) => (typeof v === "string" ? v.trim() : ""))
        .filter((v) => UUID_REGEX.test(v))
    )
  );
  const nameMap = new Map<string, string>();
  if (ids.length === 0) return nameMap;

  const collect = (rows: ProfileRow[] | null) => {
    for (const p of rows ?? []) {
      const name = buildProfileDisplayName(p);
      if (!name) continue;
      if (p.id) nameMap.set(p.id, name);
      if (p.auth_user_id) nameMap.set(p.auth_user_id, name);
    }
  };

  try {
    const { data, error } = await supabase.rpc("fn_resolve_actor_display_names", {
      p_ids: ids,
    });
    if (!error && Array.isArray(data)) {
      for (const row of data as Array<{ input_id?: string | null; display_name?: string | null }>) {
        const key = (row.input_id || "").trim();
        const name = (row.display_name || "").trim();
        if (key && name) nameMap.set(key, name);
      }
    }
  } catch {
    // Fall through to direct profile lookup
  }

  const missing = ids.filter((id) => !nameMap.has(id));
  if (missing.length > 0) {
    try {
      const { data } = await supabase
        .from("users_profile")
        .select("id, auth_user_id, full_name, first_name, last_name, email")
        .in("id", missing);
      collect((data as ProfileRow[] | null) ?? null);

      const stillMissing = missing.filter((id) => !nameMap.has(id));
      if (stillMissing.length > 0) {
        const { data: byAuth } = await supabase
          .from("users_profile")
          .select("id, auth_user_id, full_name, first_name, last_name, email")
          .in("auth_user_id", stillMissing);
        collect((byAuth as ProfileRow[] | null) ?? null);
      }
    } catch {
      // Non-blocking enrichment
    }
  }

  return nameMap;
}

/**
 * Returns a human-readable actor name. Raw UUIDs are resolved via `nameMap`,
 * falling back to `fallback` instead of leaking the raw UID.
 */
export function resolveActorDisplayName(
  rawValue: string | null | undefined,
  nameMap: Map<string, string>,
  fallback = ""
): string {
  const raw = (rawValue || "").trim();
  if (!raw) return fallback;
  if (UUID_REGEX.test(raw)) {
    return nameMap.get(raw) ?? fallback;
  }
  return raw;
}
