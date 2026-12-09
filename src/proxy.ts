import { NextResponse, type NextRequest } from "next/server";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const BLOCKED_METHODS = new Set(["TRACE", "TRACK"]);

export function proxy(request: NextRequest) {
  const method = request.method.toUpperCase();

  if (BLOCKED_METHODS.has(method)) {
    return new NextResponse("Method Not Allowed", { status: 405 });
  }

  const pathname = request.nextUrl.pathname;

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

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
