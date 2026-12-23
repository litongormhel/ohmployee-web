export type SupabaseRuntimeConfig = {
  url: string;
  anonKey: string;
};

export function isValidSupabaseUrl(
  candidate?: string | null,
  requireHttps = process.env.NODE_ENV === "production"
): boolean {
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

export function resolveSupabaseConfig(): SupabaseRuntimeConfig | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || "";
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || "";
  if (!url || !anonKey || !isValidSupabaseUrl(url)) {
    return null;
  }
  return { url, anonKey };
}

export function requireSupabaseConfig(): SupabaseRuntimeConfig {
  const config = resolveSupabaseConfig();
  if (!config) {
    throw new Error(
      "[supabase] Missing or invalid NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY. Configure them in your environment."
    );
  }
  return config;
}
