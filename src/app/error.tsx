"use client";

import { useEffect } from "react";
import Link from "next/link";
import { AlertTriangle, RotateCcw, Home } from "lucide-react";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app/error] Unhandled route error:", error.digest ?? "unknown");
  }, [error]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background px-4">
      <div className="w-full max-w-md rounded-2xl border border-border-default bg-surface-base p-8 shadow-xl text-center space-y-5">
        <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-status-danger-bg text-status-danger-text">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-text-primary">
            Something went wrong
          </h1>
          <p className="text-sm text-text-secondary">
            An unexpected error occurred while loading this view. Please try again or return to the dashboard.
          </p>
          {error.digest ? (
            <p className="pt-1 text-xs font-mono text-text-muted">
              Reference ID: {error.digest}
            </p>
          ) : null}
        </div>
        <div className="flex items-center justify-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="inline-flex h-10 items-center gap-2 rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 transition cursor-pointer"
          >
            <RotateCcw className="h-4 w-4" />
            <span>Try again</span>
          </button>
          <Link
            href="/vacancy"
            className="inline-flex h-10 items-center gap-2 rounded-lg border border-border-default bg-surface-muted px-4 text-sm font-medium text-text-primary hover:bg-surface-hover transition"
          >
            <Home className="h-4 w-4" />
            <span>Dashboard</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
