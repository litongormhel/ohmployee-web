import { NextResponse, type NextRequest } from "next/server";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BLOCKED_METHODS = new Set(["TRACE", "TRACK"]);

// Block dotfiles (except RFC 9116 /.well-known/*) and backup/dump/archive extensions
const BLOCKED_DOTFILE_PATTERN = /(?:^|\/)\.(?!well-known(?:\/|$))/i;
const BLOCKED_BACKUP_EXT_PATTERN =
  /\.(?:env|bak|old|orig|sql|swp|swo|zip|tar|gz|tgz|7z|rar|dmp)$/i;

const PUBLIC_NON_DASHBOARD_PREFIXES = [
  "/login",
  "/signup",
  "/forgot-password",
  "/reset-password",
  "/images/",
  "/scripts/",
  "/.well-known/",
];

function isPublicStaticOrAuthRoute(pathname: string): boolean {
  if (pathname === "/robots.txt" || pathname === "/sitemap.xml") return true;
  if (/\.(?:svg|png|jpe?g|webp|ico|css|js|woff2?)$/i.test(pathname)) return true;
  return PUBLIC_NON_DASHBOARD_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(prefix)
  );
}

export function proxy(request: NextRequest) {
  const method = request.method.toUpperCase();

  if (BLOCKED_METHODS.has(method)) {
    return new NextResponse("Method Not Allowed", { status: 405 });
  }

  const pathname = request.nextUrl.pathname;

  if (
    BLOCKED_DOTFILE_PATTERN.test(pathname) ||
    BLOCKED_BACKUP_EXT_PATTERN.test(pathname)
  ) {
    return new NextResponse("Not Found", {
      status: 404,
      headers: { "Cache-Control": "no-store, max-age=0" },
    });
  }

  if (pathname.startsWith("/api/")) {
    if (MUTATING_METHODS.has(method)) {
      const secFetchSite = request.headers.get("sec-fetch-site");
      if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
        return NextResponse.json(
          { error: "Forbidden cross-site API request." },
          { status: 403 }
        );
      }

      const origin = request.headers.get("origin");
      const rawHost =
        request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
        request.headers.get("host")?.split(",")[0]?.trim() ||
        "";
      if (origin) {
        if (!rawHost) {
          return NextResponse.json(
            { error: "Missing host header." },
            { status: 403 }
          );
        }
        try {
          const originHost = new URL(origin).host;
          if (originHost !== rawHost) {
            return NextResponse.json(
              { error: "Forbidden cross-origin API request." },
              { status: 403 }
            );
          }
        } catch {
          return NextResponse.json(
            { error: "Invalid request origin." },
            { status: 403 }
          );
        }
      }
    }

    const response = NextResponse.next();
    response.headers.set("Cache-Control", "no-store, max-age=0");
    response.headers.set("Pragma", "no-cache");
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("X-Frame-Options", "DENY");
    return response;
  }

  const response = NextResponse.next();
  if (!isPublicStaticOrAuthRoute(pathname)) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.set("Pragma", "no-cache");
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
