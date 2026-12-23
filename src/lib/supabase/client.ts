"use client";

import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";
import { resolveSupabaseConfig, requireSupabaseConfig } from "./config";

let cachedClient: SupabaseClient | null = null;

/**
 * Checks whether Supabase environment variables are present and validly formatted.
 */
export function isSupabaseConfigured(): boolean {
  return Boolean(resolveSupabaseConfig());
}

/**
 * Returns a cached browser SupabaseClient instance.
 * Enforces PKCE auth flow and reads credentials from environment variables
 * (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY).
 */
export function createClient(): SupabaseClient {
  if (cachedClient) {
    return cachedClient;
  }

  const { url, anonKey } = requireSupabaseConfig();

  try {
    cachedClient = createSupabaseClient(url, anonKey, {
      auth: {
        flowType: "pkce",
        detectSessionInUrl: true,
        persistSession: true,
        autoRefreshToken: true,
      },
    });
    return cachedClient;
  } catch (err) {
    console.error("[supabase] Critical exception creating Supabase client instance:", err);
    throw err;
  }
}
