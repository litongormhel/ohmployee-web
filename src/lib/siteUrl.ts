const DEV_SITE_URL = "http://localhost:3000";

function normalizeConfiguredSiteUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("NEXT_PUBLIC_SITE_URL must be a valid absolute URL.");
  }

  const isLocalhost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  const isAllowedLocalHttp =
    process.env.NODE_ENV !== "production" && parsed.protocol === "http:" && isLocalhost;

  if (parsed.protocol !== "https:" && !isAllowedLocalHttp) {
    throw new Error("NEXT_PUBLIC_SITE_URL must use https outside local development.");
  }

  return parsed.origin;
}

export function getSiteUrl(): string {
  const configured =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() || process.env.NEXT_PUBLIC_APP_URL?.trim();

  if (configured) {
    return normalizeConfiguredSiteUrl(configured);
  }

  if (process.env.NODE_ENV !== "production") {
    return DEV_SITE_URL;
  }

  throw new Error("NEXT_PUBLIC_SITE_URL is required in production.");
}
