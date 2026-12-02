-- Optimize RLS policies on Advisor-flagged tables by wrapping bare auth.uid() and auth.role()
-- calls in (SELECT ...) so Postgres evaluates them once per statement (initPlan) instead of per row.

DO $$
DECLARE
  pol RECORD;
  v_qual TEXT;
  v_with_check TEXT;
  v_roles TEXT;
  v_perm TEXT;
  v_cmd TEXT;
  v_sql TEXT;
BEGIN
  FOR pol IN
    SELECT
      schemaname,
      tablename,
      policyname,
      permissive,
      roles,
      cmd,
      qual,
      with_check
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'account_requests',
        'user_settings',
        'activity_log',
        'active_user_sessions',
        'security_audit_logs',
        'notifications',
        'plantilla_hrco_assignments',
        'plantilla_import_batches',
        'plantilla_import_commit_snapshots',
        'employee_import_batches',
        'push_device_tokens',
        'employee_import_rows',
        'login_sessions',
        'announcements'
      )
      AND (
        (qual IS NOT NULL AND (qual ~* '\bauth\.uid\(\)' OR qual ~* '\bauth\.role\(\)'))
        OR (with_check IS NOT NULL AND (with_check ~* '\bauth\.uid\(\)' OR with_check ~* '\bauth\.role\(\)'))
      )
  LOOP
    v_qual := pol.qual;
    v_with_check := pol.with_check;

    IF v_qual IS NOT NULL THEN
      -- Normalize any already-wrapped (SELECT auth.uid()) first, then wrap all bare occurrences
      v_qual := regexp_replace(v_qual, '\(\s*SELECT\s+auth\.uid\(\)\s*\)', 'auth.uid()', 'gi');
      v_qual := regexp_replace(v_qual, '\bauth\.uid\(\)', '(SELECT auth.uid())', 'gi');
      v_qual := regexp_replace(v_qual, '\(\s*SELECT\s+auth\.role\(\)\s*\)', 'auth.role()', 'gi');
      v_qual := regexp_replace(v_qual, '\bauth\.role\(\)', '(SELECT auth.role())', 'gi');
    END IF;

    IF v_with_check IS NOT NULL THEN
      v_with_check := regexp_replace(v_with_check, '\(\s*SELECT\s+auth\.uid\(\)\s*\)', 'auth.uid()', 'gi');
      v_with_check := regexp_replace(v_with_check, '\bauth\.uid\(\)', '(SELECT auth.uid())', 'gi');
      v_with_check := regexp_replace(v_with_check, '\(\s*SELECT\s+auth\.role\(\)\s*\)', 'auth.role()', 'gi');
      v_with_check := regexp_replace(v_with_check, '\bauth\.role\(\)', '(SELECT auth.role())', 'gi');
    END IF;

    -- Skip if nothing actually changed
    IF v_qual IS NOT DISTINCT FROM pol.qual AND v_with_check IS NOT DISTINCT FROM pol.with_check THEN
      CONTINUE;
    END IF;

    SELECT string_agg(
      CASE WHEN r = 'public' THEN 'PUBLIC' ELSE quote_ident(r) END,
      ', '
    )
    INTO v_roles
    FROM unnest(pol.roles) AS r;

    v_perm := CASE WHEN pol.permissive = 'RESTRICTIVE' THEN 'AS RESTRICTIVE' ELSE 'AS PERMISSIVE' END;
    v_cmd := pol.cmd;

    EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);

    v_sql := format(
      'CREATE POLICY %I ON %I.%I %s FOR %s TO %s',
      pol.policyname,
      pol.schemaname,
      pol.tablename,
      v_perm,
      v_cmd,
      v_roles
    );

    IF v_qual IS NOT NULL THEN
      v_sql := v_sql || ' USING (' || v_qual || ')';
    END IF;

    IF v_with_check IS NOT NULL THEN
      v_sql := v_sql || ' WITH CHECK (' || v_with_check || ')';
    END IF;

    EXECUTE v_sql;
  END LOOP;
END
$$;
