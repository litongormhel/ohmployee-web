-- ============================================================================
-- Migration: 20262701000161_security_audit_wave8a_role_quota_and_privs.sql
-- Purpose  : Security Audit Wave 8A (Staging-first):
--            1. Harden public.get_effective_role() to verify users_profile
--               is_active = true AND archived_at IS NULL BEFORE checking
--               get_active_acting_session() (fixes fail-open NULL & archived
--               acting-session bypass).
--            2. Harden public.check_and_consume_ohmni_daily_quota(integer) to
--               derive per-user daily caps strictly from get_my_role_level() in
--               SQL (ignoring caller-passed p_daily_cap while keeping the
--               default-safe signature for Mobile parity) + enforce atomic
--               global daily cap (2000/day).
--            3. Revoke TRUNCATE, REFERENCES, TRIGGER from anon, authenticated
--               on all postgres-owned public tables (incl. audit_logs) and set
--               ALTER DEFAULT PRIVILEGES FOR ROLE postgres.
--            4. Align the 26 Staging-only security_definer_view objects to
--               security_invoker = true (matching PROD).
-- Base     : Surgical diffs from live Staging get_effective_role() (STABLE per
--            20260817092056) and 20262701000072 check_and_consume_ohmni_daily_quota.
-- ============================================================================

BEGIN;

-- ── 1. Harden public.get_effective_role() ────────────────────────────────────
-- Base: live Staging pg_get_functiondef + STABLE (20260817092056)
CREATE OR REPLACE FUNCTION public.get_effective_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid     uuid := auth.uid();
  v_session public.acting_sessions;
  v_role    text;
BEGIN
  IF v_uid IS NULL THEN
    RETURN 'Unknown';
  END IF;

  -- Verify live active, non-archived profile BEFORE honoring any acting session
  SELECT r.role_name
    INTO v_role
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_uid
     AND up.is_active = true
     AND up.archived_at IS NULL
   LIMIT 1;

  IF v_role IS NULL THEN
    RETURN 'Unknown';
  END IF;

  SELECT *
    INTO v_session
    FROM public.get_active_acting_session();

  IF v_session.id IS NOT NULL THEN
    RETURN v_session.acting_role;
  END IF;

  RETURN v_role;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_effective_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_effective_role() TO authenticated;

-- ── 2. Harden public.check_and_consume_ohmni_daily_quota(integer) ────────────
-- Base: 20262701000072_security_audit_wave7_rpc_auth_scope_hardening.sql
-- Note: Parameter p_daily_cap is retained with DEFAULT 20 for non-breaking
--       Mobile/Web RPC parity, but ignored in favor of SQL-derived role caps
--       plus an atomic global daily budget cap (2000 queries/day UTC).
CREATE INDEX IF NOT EXISTS idx_ohmni_usage_logs_created_at
  ON public.ohmni_usage_logs (created_at DESC);

CREATE OR REPLACE FUNCTION public.check_and_consume_ohmni_daily_quota(
  p_daily_cap integer DEFAULT 20
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid            uuid := auth.uid();
  v_role_name      text;
  v_role_level     integer := 0;
  v_cap            integer := 20;
  v_global_cap     CONSTANT integer := 2000;
  v_now_utc        timestamptz := now();
  v_day_start_utc  timestamptz;
  v_next_day_utc   timestamptz;
  v_used           integer := 0;
  v_global_used    integer := 0;
  v_retry_seconds  integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  v_role_level := COALESCE(public.get_my_role_level(), 0);
  IF v_role_level <= 0 THEN
    RAISE EXCEPTION 'Access denied: inactive or unrecognized role' USING ERRCODE = '42501';
  END IF;

  v_role_name := COALESCE(NULLIF(btrim(public.get_my_role()), ''), 'User');

  -- Strictly derive per-user cap in SQL from live role_level (never trust caller p_daily_cap)
  IF v_role_level >= 90 OR v_role_level = 30 THEN
    v_cap := 100;
  ELSIF v_role_level = 45 THEN
    v_cap := 50;
  ELSE
    v_cap := 20;
  END IF;

  v_day_start_utc := date_trunc('day', v_now_utc AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_next_day_utc  := v_day_start_utc + interval '1 day';

  -- Serialize daily quota checks/writes atomically to prevent TOCTOU bypass on both global and per-user caps
  PERFORM pg_advisory_xact_lock(
    hashtext('ohmni_daily_global:' || to_char(v_day_start_utc, 'YYYY-MM-DD'))
  );

  SELECT count(*)::integer
    INTO v_global_used
    FROM public.ohmni_usage_logs
   WHERE created_at >= v_day_start_utc;

  SELECT count(*)::integer
    INTO v_used
    FROM public.ohmni_usage_logs
   WHERE user_id = v_uid
     AND created_at >= v_day_start_utc;

  IF v_global_used >= v_global_cap THEN
    v_retry_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_next_day_utc - v_now_utc)))::integer);
    RETURN jsonb_build_object(
      'allowed', false,
      'limit_scope', 'global',
      'retry_after_seconds', v_retry_seconds,
      'remaining', 0,
      'used', v_used,
      'cap', v_cap,
      'global_used', v_global_used,
      'global_cap', v_global_cap
    );
  END IF;

  IF v_used >= v_cap THEN
    v_retry_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_next_day_utc - v_now_utc)))::integer);
    RETURN jsonb_build_object(
      'allowed', false,
      'limit_scope', 'user',
      'retry_after_seconds', v_retry_seconds,
      'remaining', 0,
      'used', v_used,
      'cap', v_cap,
      'global_used', v_global_used,
      'global_cap', v_global_cap
    );
  END IF;

  INSERT INTO public.ohmni_usage_logs (user_id, role, created_at)
  VALUES (v_uid, v_role_name, v_now_utc);

  RETURN jsonb_build_object(
    'allowed', true,
    'limit_scope', null,
    'retry_after_seconds', 0,
    'remaining', GREATEST(0, v_cap - v_used - 1),
    'used', v_used + 1,
    'cap', v_cap,
    'global_used', v_global_used + 1,
    'global_cap', v_global_cap
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.check_and_consume_ohmni_daily_quota(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.check_and_consume_ohmni_daily_quota(integer) TO authenticated;

-- ── 3. Revoke TRUNCATE / REFERENCES / TRIGGER on postgres-owned public tables ─
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.audit_logs FROM anon, authenticated;

DO $$
DECLARE
  v_tbl record;
BEGIN
  FOR v_tbl IN
    SELECT tablename
      FROM pg_tables
     WHERE schemaname = 'public'
       AND tableowner = 'postgres'
     ORDER BY tablename
  LOOP
    EXECUTE format(
      'REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.%I FROM anon, authenticated',
      v_tbl.tablename
    );
  END LOOP;
END
$$;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLES FROM anon, authenticated;

-- ── 4. Align 26 Staging-Only security_definer_view Objects to security_invoker ─
-- These 26 views already run with security_invoker = true on PROD.
ALTER VIEW IF EXISTS public.team_performance_view SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_account_kpi SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_account_position_options SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_approval_queue SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_account_kpi SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_group_kpi SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_kpi SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_td_by_account SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_td_by_group SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_td_priority_queue SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_td_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_cencom_td_vacancies SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_group_kpi SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_hr_emploc_backout_report SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_mika_import_rows_safe SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_qa_detection_run_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_qa_health_metrics SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_qa_notifications SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_store_fractional_hc SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_store_import_approval_queue SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_store_master_import_preview SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_vacancy_active_coverage SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_workforce_assignment_request_queue SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_workforce_pool_conversion_requests SET (security_invoker = true);
ALTER VIEW IF EXISTS public.vw_accounts_with_group SET (security_invoker = true);
ALTER VIEW IF EXISTS public.vw_amr_list SET (security_invoker = true);

COMMIT;
