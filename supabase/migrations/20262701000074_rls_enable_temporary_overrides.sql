-- Migration: 20262701000074_rls_enable_temporary_overrides.sql
-- Created: 2026-12-09T02:03:40.015Z
-- Description: Enable RLS on public.temporary_overrides and lock it from client roles
--              Remediates Supabase Security Advisor critical finding: rls_disabled_in_public
--              temporary_overrides stores temp permission overrides (RBAC-adjacent data).
--              No client code reads this table (grep src/ → 0 references).
--              Lock: RLS enabled + revoke all grants from anon/authenticated +
--              no client policies → deny-all for client roles; service_role unaffected.

BEGIN;

ALTER TABLE public.temporary_overrides ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.temporary_overrides FROM anon;
REVOKE ALL ON TABLE public.temporary_overrides FROM authenticated;

-- Intentionally no client policies created: deny-all state for anon and authenticated.
-- Backend service_role access is unaffected (bypasses RLS).

COMMIT;
