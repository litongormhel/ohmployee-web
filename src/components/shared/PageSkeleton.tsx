export function TablePageSkeleton({
  rows = 6,
  showToolbar = true,
}: {
  rows?: number;
  showToolbar?: boolean;
}) {
  return (
    <div className="space-y-4 animate-pulse" aria-label="Loading data">
      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="h-9 w-64 rounded-lg bg-[var(--surface-hover)]" />
          <div className="flex gap-2">
            <div className="h-9 w-28 rounded-lg bg-[var(--surface-hover)]" />
            <div className="h-9 w-28 rounded-lg bg-[var(--surface-hover)]" />
          </div>
        </div>
      )}

      <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="border-b border-[var(--border)] px-4 py-3 flex gap-4">
          <div className="h-4 w-24 rounded bg-[var(--surface-hover)]" />
          <div className="h-4 w-36 rounded bg-[var(--surface-hover)]" />
          <div className="h-4 w-28 rounded bg-[var(--surface-hover)]" />
          <div className="h-4 w-24 rounded bg-[var(--surface-hover)] ml-auto" />
        </div>
        <div className="divide-y divide-[var(--border)]">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="px-4 py-3.5 flex items-center gap-4">
              <div className="h-4 w-20 rounded bg-[var(--surface-hover)]" />
              <div className="h-4 w-44 rounded bg-[var(--surface-hover)]" />
              <div className="h-4 w-32 rounded bg-[var(--surface-hover)] hidden sm:block" />
              <div className="h-6 w-20 rounded-full bg-[var(--surface-hover)] ml-auto" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function CardGridSkeleton({ cards = 6 }: { cards?: number }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 animate-pulse" aria-label="Loading cards">
      {Array.from({ length: cards }).map((_, i) => (
        <div
          key={i}
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-3"
        >
          <div className="flex items-center justify-between">
            <div className="h-5 w-36 rounded bg-[var(--surface-hover)]" />
            <div className="h-5 w-16 rounded-full bg-[var(--surface-hover)]" />
          </div>
          <div className="h-3.5 w-2/3 rounded bg-[var(--surface-hover)]" />
          <div className="h-3.5 w-1/2 rounded bg-[var(--surface-hover)]" />
        </div>
      ))}
    </div>
  );
}
