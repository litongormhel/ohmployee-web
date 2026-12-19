-- ============================================================================
-- Migration: 20262701000151_fix_approve_mika_import_civil_status.sql
-- Purpose:   Normalize civil_status in approve_mika_import() before updating
--            public.plantilla so non-canonical MIKA values (e.g. 'SINGLE', 'S',
--            'N/A', 'None') do not violate plantilla_civil_status_check.
-- Base:      20262701000059_scale_15k_indexes_and_crosscheck_rpcs.sql (lines 180-401)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.approve_mika_import(
  p_import_log_id uuid,
  p_remarks text DEFAULT NULL,
  p_clean_rows_count integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
SET statement_timeout = '30s'
AS $$
DECLARE
  v_log             public.mika_import_logs%ROWTYPE;
  v_caller_name     text;
  v_caller_id       uuid;
  v_matched_updated integer := 0;
  v_ghost_count     integer := 0;
  v_acct_rec        RECORD;
  v_role            text;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT public.i_have_full_access() THEN
    RAISE EXCEPTION 'Access denied: only Super Admin or Head Admin can approve MIKA imports' USING ERRCODE = '42501';
  END IF;

  v_caller_id := auth.uid();
  v_caller_name := COALESCE(NULLIF(trim(public.get_my_full_name()), ''), 'Admin');

  SELECT * INTO v_log
  FROM public.mika_import_logs
  WHERE id = p_import_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'MIKA import log not found: %', p_import_log_id USING ERRCODE = 'P0002';
  END IF;

  IF v_log.status <> 'Pending' THEN
    RAISE EXCEPTION 'MIKA import log is already %', v_log.status USING ERRCODE = '22023';
  END IF;

  UPDATE public.mika_import_logs
  SET status = 'Approved',
      approved_by = v_caller_name,
      reviewed_at = now(),
      remarks = NULLIF(trim(COALESCE(p_remarks, '')), ''),
      updated_rows = COALESCE(p_clean_rows_count, v_log.matched_count, v_log.clean_rows, 0)
  WHERE id = p_import_log_id;

  -- Set-based propagation into public.plantilla
  WITH matched_rows AS (
    SELECT DISTINCT ON (employee_no)
      employee_no,
      NULLIF(trim(sss_no), '') AS sss_no,
      NULLIF(trim(philhealth_no), '') AS philhealth_no,
      NULLIF(trim(pagibig_no), '') AS pagibig_no,
      NULLIF(trim(tin_no), '') AS tin_no,
      NULLIF(trim(atm_no), '') AS atm_no,
      CASE LOWER(TRIM(COALESCE(civil_status, '')))
        WHEN 'single' THEN 'Single'
        WHEN 's' THEN 'Single'
        WHEN 'married' THEN 'Married'
        WHEN 'm' THEN 'Married'
        WHEN 'widowed' THEN 'Widowed'
        WHEN 'widow' THEN 'Widowed'
        WHEN 'widower' THEN 'Widowed'
        WHEN 'w' THEN 'Widowed'
        WHEN 'separated' THEN 'Separated'
        WHEN 'divorced' THEN 'Divorced'
        ELSE NULL
      END AS civil_status,
      CASE
        WHEN trim(COALESCE(birthdate, '')) ~ '^\d{4}-\d{2}-\d{2}$' THEN trim(birthdate)::date
        ELSE NULL
      END AS parsed_dob,
      NULLIF(trim(address), '') AS address,
      NULLIF(trim(contact_number), '') AS contact_number
    FROM public.mika_import_rows
    WHERE import_log_id = p_import_log_id
      AND flag_type = 'matched'
      AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
  ),
  updated_plantilla AS (
    UPDATE public.plantilla p
    SET last_mika_synced_at = now(),
        last_mika_synced_by = v_caller_id,
        sss_no = COALESCE(m.sss_no, p.sss_no),
        philhealth_no = COALESCE(m.philhealth_no, p.philhealth_no),
        pagibig_no = COALESCE(m.pagibig_no, p.pagibig_no),
        atm_no = COALESCE(m.atm_no, p.atm_no),
        civil_status = COALESCE(m.civil_status, p.civil_status),
        date_of_birth = COALESCE(m.parsed_dob, p.date_of_birth),
        address = COALESCE(m.address, p.address),
        contact_no = COALESCE(m.contact_number, p.contact_no),
        updated_at = now()
    FROM matched_rows m
    WHERE p.employee_no = m.employee_no
    RETURNING p.id
  )
  SELECT COUNT(*)::int INTO v_matched_updated FROM updated_plantilla;

  -- Set-based propagation into public.employees
  WITH matched_emp_rows AS (
    SELECT DISTINCT ON (employee_no)
      employee_no,
      NULLIF(trim(tin_no), '') AS tin_no,
      NULLIF(trim(sss_no), '') AS sss_no,
      NULLIF(trim(philhealth_no), '') AS philhealth_no,
      NULLIF(trim(pagibig_no), '') AS pagibig_no,
      NULLIF(trim(atm_no), '') AS atm_no
    FROM public.mika_import_rows
    WHERE import_log_id = p_import_log_id
      AND flag_type = 'matched'
      AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
      AND NULLIF(trim(COALESCE(tin_no, '')), '') IS NOT NULL
  )
  UPDATE public.employees e
  SET tin_no = m.tin_no,
      sss_no = COALESCE(m.sss_no, e.sss_no),
      philhealth_no = COALESCE(m.philhealth_no, e.philhealth_no),
      pagibig_no = COALESCE(m.pagibig_no, e.pagibig_no),
      atm_no = COALESCE(m.atm_no, e.atm_no),
      updated_at = now()
  FROM matched_emp_rows m
  WHERE e.employee_no = m.employee_no;

  -- Set-based upsert of ghost employee cases
  WITH ghost_rows AS (
    SELECT DISTINCT ON (employee_no)
      employee_no,
      COALESCE(
        NULLIF(array_to_string(ARRAY[
          NULLIF(trim(COALESCE(last_name, '')), ''),
          NULLIF(trim(COALESCE(first_name, '')), ''),
          NULLIF(trim(COALESCE(middle_name, '')), '')
        ], ', '), ''),
        employee_no
      ) AS full_name,
      CASE
        WHEN lower(COALESCE(flag_reason, '')) LIKE '%inactive%' THEN 'Type B'
        ELSE 'Type A'
      END AS ghost_type,
      account,
      store_name,
      position
    FROM public.mika_import_rows
    WHERE import_log_id = p_import_log_id
      AND flag_type = 'ghost'
      AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
  ),
  upserted_ghosts AS (
    INSERT INTO public.possible_ghost_employees (
      import_log_id, employee_no, full_name, ghost_type, status,
      account, store_name, position
    )
    SELECT
      p_import_log_id, g.employee_no, g.full_name, g.ghost_type, 'Under Investigation',
      g.account, g.store_name, g.position
    FROM ghost_rows g
    ON CONFLICT (employee_no)
    WHERE (status NOT IN ('Cleared', 'Resolved', 'Auto Resolved', 'Confirmed Ghost', 'For Termination'))
    DO UPDATE SET
      last_revalidated_at = now(),
      import_log_id = EXCLUDED.import_log_id,
      updated_at = now()
    RETURNING id
  )
  SELECT COUNT(*)::int INTO v_ghost_count FROM upserted_ghosts;

  -- Dispatch targeted ghost notifications when ghost rows exist
  IF v_ghost_count > 0 THEN
    FOREACH v_role IN ARRAY ARRAY['Super Admin', 'Head Admin', 'Operations Manager'] LOOP
      INSERT INTO public.notifications (
        recipient_role, title, message, reference_type, reference_id, deep_link_route
      ) VALUES (
        v_role,
        '⚠️ Possible Ghost Employees Flagged',
        format('%s possible ghost employees flagged across all accounts. View here', v_ghost_count),
        'ghost_detection',
        p_import_log_id::text,
        '/more?tab=data_control&subtab=operations&tool=ghost_detection'
      );
    END LOOP;

    FOR v_acct_rec IN
      SELECT COALESCE(NULLIF(trim(account), ''), 'Unassigned') AS acct_name,
             COUNT(*)::int AS cnt
      FROM public.mika_import_rows
      WHERE import_log_id = p_import_log_id
        AND flag_type = 'ghost'
        AND NULLIF(trim(COALESCE(employee_no, '')), '') IS NOT NULL
      GROUP BY 1
    LOOP
      FOREACH v_role IN ARRAY ARRAY['HR Coordinator', 'Team Leader', 'Area Team Leader', 'Encoder'] LOOP
        INSERT INTO public.notifications (
          recipient_role, title, message, reference_type, reference_id, deep_link_route
        ) VALUES (
          v_role,
          format('⚠️ Ghost Alert: %s', v_acct_rec.acct_name),
          format('%s possible ghost employees flagged in %s. Verify here', v_acct_rec.cnt, v_acct_rec.acct_name),
          'ghost_detection',
          p_import_log_id::text,
          format('/more?tab=data_control&subtab=operations&tool=ghost_detection&account=%s', replace(v_acct_rec.acct_name, ' ', '%20'))
        );
      END LOOP;
    END LOOP;
  END IF;

  PERFORM public.log_audit_event(
    'mika_import_logs',
    'APPROVAL',
    p_import_log_id,
    jsonb_build_object('status', v_log.status),
    jsonb_build_object(
      'status', 'Approved',
      'matched_updated', v_matched_updated,
      'ghost_count', v_ghost_count
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'import_log_id', p_import_log_id,
    'matched_updated', v_matched_updated,
    'ghost_count', v_ghost_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.approve_mika_import(uuid, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_mika_import(uuid, text, integer) TO authenticated;
