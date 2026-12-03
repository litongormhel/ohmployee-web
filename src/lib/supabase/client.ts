"use client";

import { createClient as createSupabaseClient, type SupabaseClient } from "@supabase/supabase-js";

export const STAGING_URL = "https://qqiiznmqxfoamqytjica.supabase.co";
export const STAGING_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFxaWl6bm1xeGZvYW1xeXRqaWNhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODIxODQ2NjksImV4cCI6MjA5Nzc2MDY2OX0.e4v0-wkAwchas5NMF7QIDvUDW32Y7V7Rl8WF4_BC0OA";

let cachedClient: SupabaseClient | null = null;

function isValidSupabaseUrl(candidate?: string | null, requireHttps = false): boolean {
  if (!candidate || typeof candidate !== "string") {
    return false;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:") return true;
    if (parsed.protocol === "http:") {
      if (!requireHttps) return true;
      return parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Checks whether Supabase environment variables are present and validly formatted,
 * or whether the default staging fallback is active.
 */
export function isSupabaseConfigured(): boolean {
  const isProd = process.env.NODE_ENV === "production";
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || (isProd ? "" : STAGING_URL);
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || (isProd ? "" : STAGING_ANON_KEY);
  return Boolean(url && key && isValidSupabaseUrl(url, isProd));
}

/**
 * Returns a cached browser SupabaseClient instance.
 * Enforces PKCE auth flow and reads credentials from environment variables
 * (NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY), falling back
 * to Staging only outside production.
 */
export function createClient(): SupabaseClient {
  if (cachedClient) {
    return cachedClient;
  }

  const isProd = process.env.NODE_ENV === "production";
  let finalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  let finalKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!finalUrl || !finalKey || !isValidSupabaseUrl(finalUrl, isProd)) {
    if (isProd) {
      throw new Error(
        "[supabase] Missing or invalid NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY in production."
      );
    }
    console.warn(
      `[supabase] No explicit environment credentials found; applying default STAGING connection (${STAGING_URL}).`
    );
    finalUrl = STAGING_URL;
    finalKey = STAGING_ANON_KEY;
  }

  try {
    cachedClient = createSupabaseClient(finalUrl, finalKey, {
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
