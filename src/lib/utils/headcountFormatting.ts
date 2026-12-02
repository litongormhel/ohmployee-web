/**
 * Canonical Anchor-First 2-Decimal Largest Remainder (Hamilton method)
 * mirroring PostgreSQL `public.fn_compute_anchor_hc_share(p_rank, p_total)`.
 *
 * Examples:
 * - N = 1 -> [1]
 * - N = 2 -> [0.5, 0.5]
 * - N = 3 -> [0.34, 0.33, 0.33] (sum = 1.00 exact, Anchor absorbs +0.01)
 * - N = 6 -> [0.17, 0.17, 0.17, 0.17, 0.16, 0.16] (sum = 1.00 exact, max diff 0.01)
 * - N = 7 -> [0.15, 0.15, 0.14, 0.14, 0.14, 0.14, 0.14] (sum = 1.00 exact)
 */
export function computeAnchorHcShare(rank1Based: number, totalStores: number): number {
  if (!Number.isFinite(totalStores) || totalStores <= 0 || !Number.isFinite(rank1Based) || rank1Based <= 0) {
    return 0;
  }
  const n = Math.trunc(totalStores);
  const rank = Math.trunc(rank1Based);
  if (n === 1) return 1;

  if (n <= 100) {
    const baseCents = Math.floor(100 / n);
    const remCents = 100 - baseCents * n;
    return (baseCents + (rank <= remCents ? 1 : 0)) / 100;
  }

  // Fallback for N > 100: 4-decimal Largest Remainder
  const baseBps = Math.floor(10000 / n);
  const remBps = 10000 - baseBps * n;
  return (baseBps + (rank <= remBps ? 1 : 0)) / 10000;
}

/**
 * Formats a headcount value cleanly for Store View cells, column totals, and modals.
 * - Snaps IEEE-754 floating-point dust within 1e-4 of an integer (e.g. 6.9999999 -> "7", 1.0000001 -> "1").
 * - Otherwise renders up to 2 decimals with trailing zeros trimmed (e.g. 0.34, 0.33, 0.5, 0).
 */
export function formatHeadcountValue(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val) || Math.abs(val) < 1e-4) {
    return "0";
  }
  const nearestInt = Math.round(val);
  if (Math.abs(val - nearestInt) < 1e-4) {
    return String(nearestInt);
  }
  const rounded2 = Math.round(val * 100) / 100;
  return Number.isInteger(rounded2) ? String(rounded2) : String(rounded2);
}
