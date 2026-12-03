-- ============================================================================
-- Migration: 20262701000056_security_audit_wave3_drop_stale_rpc_overloads.sql
-- Created: 2026-12-03
-- Description: Security Audit Wave 3 — Drop Stale RPC Overloads, Lock ACLs,
--              and Add Durable Server-Side OHMni Rate Limiting
--   1. Drop 8 stale/shadow RPC overloads across public.* so only 1 canonical
--      hardened definition exists per function:
--        - public._rnw_notify_roles(8-arg) -> add DEFAULT NULL::uuid to 10-arg
--        - public.approve_coverage_request(2-arg) -> canonical 3-arg (DEFAULT NULL)
--        - public.assign_floating_employee_to_store(3-arg) -> canonical 5-arg
--        - public.confirm_applicant_onboard(11-arg, PUBLIC ACL) -> canonical 13-arg
--        - public.create_coverage_group(7-arg, PUBLIC ACL) -> canonical 6-arg
--        - public.create_deactivation_request(1-arg) -> canonical 2-arg
--        - public.fn_can_review_coverage_request(0-arg) -> canonical 1-arg
--        - public.grant_temp_permission_override(6-arg, PUBLIC ACL) -> canonical 7-arg
--   2. Explicitly lock ACLs on all 8 canonical functions (REVOKE FROM PUBLIC, anon).
--   3. Create RLS-locked public.ohmni_rate_limits + atomic SECURITY DEFINER
--      public.check_ohmni_rate_limit(integer, integer) using auth.uid().
-- ============================================================================

BEGIN;

-- ────────────────────────────────────────────────────────────────────────────
-- 1. Drop stale 8-arg _rnw_notify_roles and add DEFAULT NULL::uuid to 10-arg
--    Surgical base: live Staging pg_proc _rnw_notify_roles(10-arg)
-- ────────────────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public._rnw_notify_roles(text[], text, text, text, text, text, text, text);

CREATE OR REPLACE FUNCTION public._rnw_notify_roles(
  p_roles text[],
  p_title text,
  p_message text,
  p_notif_type text,
  p_event_type text,
  p_ref_type text,
  p_ref_id text,
  p_deep_link text,
  p_group_id uuid DEFAULT NULL::uuid,
  p_account_id uuid DEFAULT NULL::uuid
)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  r record;
  n int := 0;
BEGIN
  FOR r IN
    SELECT DISTINCT ON (up.auth_user_id) up.auth_user_id, ro.role_name
    FROM public.users_profile up
    JOIN public.roles ro         ON ro.id  = up.role_id
    JOIN auth.users   au         ON au.id  = up.auth_user_id  -- skip stale/deleted auth users
    WHERE up.is_active      = true
      AND up.auth_user_id  IS NOT NULL
      AND ro.role_name      = ANY (p_roles)
      AND (
        -- If no scope filter is provided, keep legacy behavior (unscoped fanout)
        (p_group_id IS NULL AND p_account_id IS NULL)
        -- Super Admin is always global
        OR ro.role_name = 'Super Admin'
        OR COALESCE(up.scope_type, 'scoped') = 'global'
        -- Direct profile scope match
        OR (p_account_id IS NOT NULL AND up.account_id = p_account_id)
        OR (p_group_id IS NOT NULL AND up.group_id = p_group_id AND up.account_id IS NULL)
        -- user_scopes table match
        OR EXISTS (
          SELECT 1
          FROM public.user_scopes us
          WHERE us.user_id = up.id
            AND (
              (p_account_id IS NOT NULL AND us.account_id = p_account_id)
              OR (p_group_id IS NOT NULL AND us.group_id = p_group_id AND us.account_id IS NULL)
            )
        )
      )
    ORDER BY up.auth_user_id
  LOOP
    BEGIN
      PERFORM public.notify_user(
        r.auth_user_id, r.role_name, p_title, p_message,
        p_notif_type, p_event_type, p_ref_type, p_ref_id, p_deep_link, NULL
      );
      n := n + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING
        '_rnw_notify_roles: skipped recipient %, role %, ref_id %, error: %',
        r.auth_user_id, r.role_name, p_ref_id, SQLERRM;
    END;
  END LOOP;
  RETURN n;
END;
$function$;

REVOKE ALL ON FUNCTION public._rnw_notify_roles(text[], text, text, text, text, text, text, text, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 2. Drop remaining 7 stale RPC overloads & lock canonical ACLs
-- ────────────────────────────────────────────────────────────────────────────

-- 2a. approve_coverage_request (drop 2-arg; keep 3-arg with DEFAULT NULLs)
DROP FUNCTION IF EXISTS public.approve_coverage_request(uuid, text);
REVOKE ALL ON FUNCTION public.approve_coverage_request(uuid, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_coverage_request(uuid, text, jsonb) TO authenticated;

-- 2b. assign_floating_employee_to_store (drop stale 3-arg; keep Wave 2 5-arg)
DROP FUNCTION IF EXISTS public.assign_floating_employee_to_store(uuid, uuid, text);
REVOKE ALL ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_floating_employee_to_store(uuid, uuid, text, uuid, text) TO authenticated, service_role;

-- 2c. confirm_applicant_onboard (drop stale 11-arg w/ PUBLIC ACL & 12-arg; keep Wave 2 13-arg)
DROP FUNCTION IF EXISTS public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text);
DROP FUNCTION IF EXISTS public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text, date);
REVOKE ALL ON FUNCTION public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_applicant_onboard(uuid, text, text, text, text, text, text, uuid, uuid, uuid, text, date, uuid) TO authenticated, service_role;

-- 2d. create_coverage_group (drop stale 7-arg w/ PUBLIC ACL; revoke PUBLIC on 6-arg)
DROP FUNCTION IF EXISTS public.create_coverage_group(uuid, uuid, text, integer, text, uuid[], uuid);
REVOKE ALL ON FUNCTION public.create_coverage_group(uuid, uuid, text, text, uuid[], uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_coverage_group(uuid, uuid, text, text, uuid[], uuid) TO authenticated;

-- 2e. create_deactivation_request (drop 1-arg wrapper; keep 2-arg w/ DEFAULT NULL)
DROP FUNCTION IF EXISTS public.create_deactivation_request(uuid);
REVOKE ALL ON FUNCTION public.create_deactivation_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_deactivation_request(uuid, text) TO authenticated, service_role;

-- 2f. fn_can_review_coverage_request (drop stale 0-arg; keep 1-arg w/ DEFAULT NULL)
DROP FUNCTION IF EXISTS public.fn_can_review_coverage_request();
DO $$
BEGIN
  IF to_regprocedure('public.fn_can_review_coverage_request(uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.fn_can_review_coverage_request(uuid) FROM PUBLIC, anon, authenticated;
  END IF;
END $$;

-- 2g. grant_temp_permission_override (drop stale 6-arg w/ PUBLIC ACL; keep Wave 2 7-arg)
DROP FUNCTION IF EXISTS public.grant_temp_permission_override(uuid, text[], timestamp with time zone, text, boolean, text);
REVOKE ALL ON FUNCTION public.grant_temp_permission_override(uuid, text[], timestamp with time zone, text, boolean, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.grant_temp_permission_override(uuid, text[], timestamp with time zone, text, boolean, text, uuid[]) TO authenticated;

-- ────────────────────────────────────────────────────────────────────────────
-- 3. Durable Server-Side OHMni Rate Limiter (Multi-Instance Serverless Safe)
-- ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.ohmni_rate_limits (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.ohmni_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ohmni_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.ohmni_rate_limits TO service_role;

CREATE OR REPLACE FUNCTION public.check_ohmni_rate_limit(
  p_max_requests integer DEFAULT 15,
  p_window_seconds integer DEFAULT 300
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid      uuid := auth.uid();
  v_now      timestamptz := clock_timestamp();
  v_max      integer := GREATEST(1, LEAST(COALESCE(p_max_requests, 15), 100));
  v_window   integer := GREATEST(10, LEAST(COALESCE(p_window_seconds, 300), 3600));
  v_row      public.ohmni_rate_limits%ROWTYPE;
  v_retry    integer;
  v_next_cnt integer;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.ohmni_rate_limits (user_id, window_start, request_count, updated_at)
  VALUES (v_uid, v_now, 0, v_now)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_row
  FROM public.ohmni_rate_limits
  WHERE user_id = v_uid
  FOR UPDATE;

  IF v_row.window_start + make_interval(secs => v_window) <= v_now THEN
    UPDATE public.ohmni_rate_limits
    SET window_start = v_now,
        request_count = 1,
        updated_at = v_now
    WHERE user_id = v_uid;

    RETURN jsonb_build_object(
      'allowed', true,
      'retry_after_seconds', 0,
      'remaining', v_max - 1
    );
  END IF;

  IF v_row.request_count >= v_max THEN
    v_retry := GREATEST(
      1,
      CEIL(EXTRACT(EPOCH FROM (v_row.window_start + make_interval(secs => v_window) - v_now)))::integer
    );
    RETURN jsonb_build_object(
      'allowed', false,
      'retry_after_seconds', v_retry,
      'remaining', 0
    );
  END IF;

  v_next_cnt := v_row.request_count + 1;

  UPDATE public.ohmni_rate_limits
  SET request_count = v_next_cnt,
      updated_at = v_now
  WHERE user_id = v_uid;

  RETURN jsonb_build_object(
    'allowed', true,
    'retry_after_seconds', 0,
    'remaining', GREATEST(0, v_max - v_next_cnt)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.check_ohmni_rate_limit(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_ohmni_rate_limit(integer, integer) TO authenticated;

COMMIT;
