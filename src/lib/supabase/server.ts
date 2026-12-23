import { createClient as createSupabaseClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import { resolveSupabaseConfig } from "./config";

export type ScopedServerClientResult = {
  supabase: SupabaseClient | null;
  user: User | null;
};

/**
 * Creates a scoped Supabase client tied strictly to the requesting user's Bearer JWT session.
 * Enforces PostgreSQL Row-Level Security (RLS) and user RBAC permissions.
 * Reads Supabase runtime configuration from environment variables only.
 * NEVER uses SUPABASE_SERVICE_ROLE_KEY.
 */
export async function createScopedServerClient(
  authHeader: string | null
): Promise<ScopedServerClientResult> {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { supabase: null, user: null };
  }

  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) {
    return { supabase: null, user: null };
  }

  const config = resolveSupabaseConfig();
  if (!config) {
    console.error(
      "[supabase] createScopedServerClient: missing or invalid NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY"
    );
    return { supabase: null, user: null };
  }

  const client = createSupabaseClient(config.url, config.anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const {
    data: { user },
    error,
  } = await client.auth.getUser(token);

  if (error || !user) {
    return { supabase: null, user: null };
  }

  return { supabase: client, user };
}
