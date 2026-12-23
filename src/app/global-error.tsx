"use client";

import { useEffect } from "react";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app/global-error] Critical unhandled error:", error.digest ?? "unknown");
  }, [error]);

  return (
    <html lang="en">
      <body className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-900 px-4 font-sans">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-lg text-center space-y-4">
          <h1 className="text-xl font-bold text-slate-900">
            Application Error
          </h1>
          <p className="text-sm text-slate-600">
            OHMployee encountered an unexpected error. Please reload the page or contact IT support if the issue persists.
          </p>
          {error.digest ? (
            <p className="text-xs font-mono text-slate-400">
              Reference ID: {error.digest}
            </p>
          ) : null}
          <div className="pt-2">
            <button
              type="button"
              onClick={() => reset()}
              className="inline-flex h-10 items-center justify-center rounded-lg bg-slate-900 px-5 text-sm font-medium text-white hover:bg-slate-800 transition cursor-pointer"
            >
              Reload Application
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
