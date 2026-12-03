/**
 * Sanitizes user search terms interpolated into PostgREST .or() filter strings for fuzzy search (ilike).
 * Strips only characters that alter PostgREST filter AST structure: `,`, `(`, `)`, `"`, and `\`.
 * Retains `.` to preserve decimal numbers and normal domain notation.
 */
export function sanitizeOrTerm(term?: string | null): string {
  if (!term || typeof term !== "string") return "";
  return term.replace(/[,()"\\]/g, "").trim();
}

/**
 * Escapes PostgreSQL LIKE/ILIKE wildcard metacharacters (`\`, `%`, `_`) for standalone
 * `.ilike(column, ...)` filters so literal user strings cannot widen pattern matching.
 */
export function escapeIlikePattern(term?: string | null): string {
  if (!term || typeof term !== "string") return "";
  return term.trim().replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Sanitizes user search terms interpolated into `.or("col.ilike.%...%")` filter strings,
 * stripping both PostgREST AST delimiters and ILIKE wildcard characters (`%`, `_`).
 */
export function sanitizeIlikeOrTerm(term?: string | null): string {
  if (!term || typeof term !== "string") return "";
  return term.replace(/[,()"\\_%]/g, "").trim();
}
