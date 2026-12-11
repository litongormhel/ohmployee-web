-- ============================================================================
-- Migration: 20262701000086_add_employee_suffix_and_dob_identity_disambiguation.sql
-- ADR-002 Invariant #16 Amendment (Commit 91a169d2):
--   1. Add optional normalized `suffix` column (JR, SR, II, III, IV, V, etc.)
--      across core workforce/import tables and append-only to `v_plantilla_safe`.
--   2. Add canonical `public.fn_normalize_name_suffix(text)` helper.
--   3. Update `public._evaluate_plantilla_import_rows`,
--      `public.validate_plantilla_baseline_import`,
--      `public.submit_plantilla_baseline_import`, and
--      `public.approve_plantilla_import_batch` (surgical diffs from latest
--      20262606000146 / 20262606000085 / 20262701000044) to enforce
--      Composite Identity Disambiguation (Full Name + Suffix + Date of Birth):
--        - Distinct normalized SUFFIX -> ALLOWED as distinct person.
--        - Same (LAST, FIRST, MIDDLE, SUFFIX) + distinct non-null DOB ->
--          ALLOWED with non-blocking `same_name_distinct_dob` warning flag.
--        - Same (LAST, FIRST, MIDDLE, SUFFIX) + identical DOB -> HARD BLOCKED.
--        - Same (LAST, FIRST, MIDDLE, SUFFIX) + missing DOB on either side
--          (Choice 2A) -> HARD BLOCKED with actionable Emp No + DOB/Suffix hint.
-- ============================================================================

-- 1. Additive schema columns (zero breaking changes)
ALTER TABLE public.plantilla ADD COLUMN IF NOT EXISTS suffix text;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS suffix text;
ALTER TABLE public.hr_emploc ADD COLUMN IF NOT EXISTS suffix text;
ALTER TABLE public.applicants ADD COLUMN IF NOT EXISTS suffix text;
ALTER TABLE public.plantilla_import_rows ADD COLUMN IF NOT EXISTS suffix text;
ALTER TABLE public.hr_emploc_import_rows ADD COLUMN IF NOT EXISTS suffix text;

-- 2. Canonical suffix normalizer
CREATE OR REPLACE FUNCTION public.fn_normalize_name_suffix(p_suffix text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE PARALLEL SAFE
SET search_path TO 'public', 'pg_temp'
AS $func$
DECLARE
  v_clean text;
BEGIN
  IF p_suffix IS NULL THEN
    RETURN NULL;
  END IF;

  v_clean := upper(btrim(p_suffix));
  v_clean := regexp_replace(v_clean, '[.,]+', '', 'g');
  v_clean := regexp_replace(v_clean, '\s+', ' ', 'g');
  v_clean := btrim(v_clean);

  IF v_clean IN ('', 'NA', 'N/A', 'NONE', '-', 'NULL') THEN
    RETURN NULL;
  END IF;

  IF v_clean = 'JUNIOR' THEN
    RETURN 'JR';
  ELSIF v_clean = 'SENIOR' THEN
    RETURN 'SR';
  END IF;

  RETURN v_clean;
END;
$func$;

REVOKE ALL ON FUNCTION public.fn_normalize_name_suffix(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_normalize_name_suffix(text) TO authenticated, service_role;

-- 3. Append-only Mobile-safe view update: public.v_plantilla_safe
CREATE OR REPLACE VIEW public.v_plantilla_safe
WITH (security_invoker = true) AS
SELECT p.id,
    p.employee_name,
    p.employee_no,
    p.account,
    p.account_id,
    p.chain_id,
    p.store_id,
    p.province_id,
    p."position",
    p.position_id,
    p.status,
    p.separation_status,
    p.date_of_separation,
    p.over_headcount,
    p.deactivated_at,
    p.deactivated_visible_until,
    p.deactivation_reason,
    p.deletion_requested_at,
    p.deletion_reason,
    p.sss_no,
    p.philhealth_no,
    p.pagibig_no,
        CASE
            WHEN p.atm_no IS NULL THEN NULL::text
            WHEN length(p.atm_no) <= 4 THEN '****'::text
            ELSE repeat('*'::text, length(p.atm_no) - 4) || "right"(p.atm_no, 4)
        END AS atm_no_masked,
    p.civil_status,
    p.date_of_birth,
        CASE
            WHEN p.date_of_birth IS NOT NULL AND p.date_of_birth <= CURRENT_DATE AND p.date_of_birth >= '1900-01-01'::date THEN EXTRACT(year FROM age(p.date_of_birth::timestamp with time zone))::integer
            ELSE NULL::integer
        END AS age,
        CASE
            WHEN p.date_hired IS NOT NULL AND p.date_hired <= CURRENT_DATE AND p.date_hired >= '1900-01-01'::date THEN (EXTRACT(epoch FROM age(now(), p.date_hired::timestamp with time zone)) / ((60 * 60 * 24)::numeric * 30.4375))::integer
            ELSE NULL::integer
        END AS tenure_months,
    p.last_mika_synced_at,
    p.last_mika_synced_by,
    p.store_name,
    p.area,
    p.rate,
    p.schedule,
    p.deployment_type,
    p.has_penalty,
    p.date_hired,
    COALESCE(pha.hrco_name_snapshot, ( SELECT up_sc.full_name
           FROM user_scopes us_acc
             JOIN users_profile up_sc ON up_sc.id = us_acc.user_id
             JOIN roles r_sc ON r_sc.id = up_sc.role_id
          WHERE us_acc.account_id = p.account_id AND r_sc.role_name = 'HRCO'::text AND up_sc.is_active = true AND up_sc.archived_at IS NULL
          ORDER BY us_acc.created_at
         LIMIT 1), ( SELECT up_scg.full_name
           FROM user_scopes us_grp
             JOIN users_profile up_scg ON up_scg.id = us_grp.user_id
             JOIN roles r_scg ON r_scg.id = up_scg.role_id
             JOIN accounts acc ON acc.id = p.account_id
          WHERE us_grp.group_id = acc.group_id AND us_grp.account_id IS NULL AND r_scg.role_name = 'HRCO'::text AND up_scg.is_active = true AND up_scg.archived_at IS NULL
          ORDER BY us_grp.created_at
         LIMIT 1), p.hrco_name, p.coordinator) AS coordinator,
    COALESCE(pha.hrco_name_snapshot, ( SELECT up_sc.full_name
           FROM user_scopes us_acc
             JOIN users_profile up_sc ON up_sc.id = us_acc.user_id
             JOIN roles r_sc ON r_sc.id = up_sc.role_id
          WHERE us_acc.account_id = p.account_id AND r_sc.role_name = 'HRCO'::text AND up_sc.is_active = true AND up_sc.archived_at IS NULL
          ORDER BY us_acc.created_at
         LIMIT 1), ( SELECT up_scg.full_name
           FROM user_scopes us_grp
             JOIN users_profile up_scg ON up_scg.id = us_grp.user_id
             JOIN roles r_scg ON r_scg.id = up_scg.role_id
             JOIN accounts acc ON acc.id = p.account_id
          WHERE us_grp.group_id = acc.group_id AND us_grp.account_id IS NULL AND r_scg.role_name = 'HRCO'::text AND up_scg.is_active = true AND up_scg.archived_at IS NULL
          ORDER BY us_grp.created_at
         LIMIT 1), p.hrco_name, p.coordinator) AS hrco_name,
    p.vcode,
    p.hr_emploc_id,
    p.roving_assignment_id,
    p.created_at,
    p.updated_at,
    p.source_headcount_request_id,
    COALESCE(( SELECT count(*) AS count
           FROM plantilla_store_links psl
          WHERE psl.plantilla_id = p.id AND psl.deleted_at IS NULL AND psl.status = 'Active'::text), 0::bigint)::integer AS roving_store_count,
    ( SELECT jsonb_agg(jsonb_build_object('vcode', psl.vcode, 'store_name', psl.store_name, 'account', psl.account, 'status', psl.status, 'linked_at', psl.linked_at) ORDER BY psl.vcode) AS jsonb_agg
           FROM plantilla_store_links psl
          WHERE psl.plantilla_id = p.id AND psl.deleted_at IS NULL) AS roving_stores,
    p.inactive_visible_until,
    s.area_city,
    COALESCE(s.area_province, s.province) AS area_province,
        CASE
            WHEN (( SELECT count(*) AS count
               FROM plantilla_store_links psl
              WHERE psl.plantilla_id = p.id AND psl.deleted_at IS NULL AND psl.status = 'Active'::text)) > 1 THEN 'Roving'::text
            ELSE COALESCE(p.deployment_type, 'Stationary'::text)
        END AS derived_employment_type,
    p.emploc_no,
    p.rest_day,
    COALESCE(pha.hrco_user_id, ( SELECT us_acc.user_id
           FROM user_scopes us_acc
             JOIN users_profile up_sc ON up_sc.id = us_acc.user_id
             JOIN roles r_sc ON r_sc.id = up_sc.role_id
          WHERE us_acc.account_id = p.account_id AND r_sc.role_name = 'HRCO'::text AND up_sc.is_active = true AND up_sc.archived_at IS NULL
          ORDER BY us_acc.created_at
         LIMIT 1), ( SELECT us_grp.user_id
           FROM user_scopes us_grp
             JOIN users_profile up_scg ON up_scg.id = us_grp.user_id
             JOIN roles r_scg ON r_scg.id = up_scg.role_id
             JOIN accounts acc ON acc.id = p.account_id
          WHERE us_grp.group_id = acc.group_id AND us_grp.account_id IS NULL AND r_scg.role_name = 'HRCO'::text AND up_scg.is_active = true AND up_scg.archived_at IS NULL
          ORDER BY us_grp.created_at
         LIMIT 1)) AS assigned_hrco_user_id,
    COALESCE(pha.hrco_name_snapshot, ( SELECT up_sc.full_name
           FROM user_scopes us_acc
             JOIN users_profile up_sc ON up_sc.id = us_acc.user_id
             JOIN roles r_sc ON r_sc.id = up_sc.role_id
          WHERE us_acc.account_id = p.account_id AND r_sc.role_name = 'HRCO'::text AND up_sc.is_active = true AND up_sc.archived_at IS NULL
          ORDER BY us_acc.created_at
         LIMIT 1), ( SELECT up_scg.full_name
           FROM user_scopes us_grp
             JOIN users_profile up_scg ON up_scg.id = us_grp.user_id
             JOIN roles r_scg ON r_scg.id = up_scg.role_id
             JOIN accounts acc ON acc.id = p.account_id
          WHERE us_grp.group_id = acc.group_id AND us_grp.account_id IS NULL AND r_scg.role_name = 'HRCO'::text AND up_scg.is_active = true AND up_scg.archived_at IS NULL
          ORDER BY us_grp.created_at
         LIMIT 1)) AS assigned_hrco_name,
    COALESCE(pha.hrco_email_snapshot, ( SELECT up_sc.email
           FROM user_scopes us_acc
             JOIN users_profile up_sc ON up_sc.id = us_acc.user_id
             JOIN roles r_sc ON r_sc.id = up_sc.role_id
          WHERE us_acc.account_id = p.account_id AND r_sc.role_name = 'HRCO'::text AND up_sc.is_active = true AND up_sc.archived_at IS NULL
          ORDER BY us_acc.created_at
         LIMIT 1), ( SELECT up_scg.email
           FROM user_scopes us_grp
             JOIN users_profile up_scg ON up_scg.id = us_grp.user_id
             JOIN roles r_scg ON r_scg.id = up_scg.role_id
             JOIN accounts acc ON acc.id = p.account_id
          WHERE us_grp.group_id = acc.group_id AND us_grp.account_id IS NULL AND r_scg.role_name = 'HRCO'::text AND up_scg.is_active = true AND up_scg.archived_at IS NULL
          ORDER BY us_grp.created_at
         LIMIT 1)) AS assigned_hrco_email,
    pha.effective_start AS assigned_hrco_date,
    p.suffix
   FROM plantilla p
     LEFT JOIN stores s ON s.id = p.store_id
     LEFT JOIN plantilla_hrco_assignments pha ON pha.plantilla_id = p.id AND pha.is_active
  WHERE p.is_deleted = false AND (p.is_archived = false OR p.is_archived IS NULL);

-- 4. Surgical patch: public._evaluate_plantilla_import_rows (base: 20262606000146)
--    Drops prior return-table signature to append `suffix text` cleanly.
DROP FUNCTION IF EXISTS public._evaluate_plantilla_import_rows(uuid, uuid, jsonb);

CREATE OR REPLACE FUNCTION public._evaluate_plantilla_import_rows(
  p_group_id   uuid,
  p_account_id uuid,
  p_rows       jsonb
)
RETURNS TABLE (
  row_num               int,
  raw_row               jsonb,
  vcode                 text,
  final_store_name      text,
  mother_acct           text,
  prov                  text,
  city                  text,
  "position"            text,
  emp_no                text,
  last_name             text,
  first_name            text,
  middle_name           text,
  date_hired            text,
  civil_status          text,
  rate_raw              text,
  birthdate_raw         text,
  contact_raw           text,
  address_raw           text,
  sched_days_raw        text,
  sched_time_raw        text,
  dayoff_raw            text,
  coord_raw             text,
  hrco_email_raw        text,
  row_final_hrco_id     uuid,
  row_needs_hrco        boolean,
  resolved_store_id     uuid,
  is_new_store          boolean,
  is_existing_emp       boolean,
  is_roving             boolean,
  roving_store_count    int,
  employment_type       text,
  required_hc_raw       text,
  with_penalty_raw      text,
  validation_errors     jsonb,
  validation_flags      jsonb,
  is_dup_pair           boolean,
  validation_status     text,
  suffix                text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $func$
DECLARE
  v_acct_hrco_id     uuid;
  v_resolved_hrco_id uuid;
  v_needs_hrco       boolean;
BEGIN
  SELECT hrco_user_id
    INTO v_acct_hrco_id
    FROM public.accounts WHERE id = p_account_id;

  v_resolved_hrco_id := v_acct_hrco_id;
  IF v_resolved_hrco_id IS NULL THEN
    SELECT u.id INTO v_resolved_hrco_id
      FROM public.users_profile u
     WHERE u.is_active = true
       AND u.account_id = p_account_id
       AND lower(u.role) IN ('hrco', 'hr coordinator')
     LIMIT 1;
  END IF;
  v_needs_hrco := (v_resolved_hrco_id IS NULL);

  RETURN QUERY
  WITH parsed AS MATERIALIZED (
    SELECT
      (row_number() OVER ())::int AS row_num,
      elem.value AS raw_row,
      upper(NULLIF(trim(COALESCE(elem.value->>'VCODE','')), '')) AS vcode,
      NULLIF(trim(COALESCE(elem.value->>'STORE_NAME','')), '') AS store_nm,
      NULLIF(trim(COALESCE(elem.value->>'MOTHER_ACCOUNT','')), '') AS mother_acct,
      NULLIF(trim(COALESCE(elem.value->>'AREA_PROVINCE','')), '') AS prov,
      NULLIF(trim(COALESCE(elem.value->>'AREA_CITY','')), '') AS city,
      upper(NULLIF(trim(COALESCE(elem.value->>'POSITION','')), '')) AS pos,
      upper(NULLIF(trim(COALESCE(elem.value->>'EMPLOYEE_NO','')), '')) AS emp_no,
      upper(NULLIF(trim(COALESCE(elem.value->>'LAST_NAME','')), '')) AS last_name,
      upper(NULLIF(trim(COALESCE(elem.value->>'FIRST_NAME','')), '')) AS first_name,
      upper(NULLIF(trim(COALESCE(elem.value->>'MIDDLE_NAME','')), '')) AS middle_name,
      public.fn_normalize_name_suffix(COALESCE(elem.value->>'SUFFIX', elem.value->>'NAME_SUFFIX', elem.value->>'EXT_NAME', '')) AS suffix,
      NULLIF(trim(COALESCE(elem.value->>'DATE_HIRED','')), '') AS date_hired,
      upper(NULLIF(trim(COALESCE(elem.value->>'CIVIL_STATUS','')), '')) AS civil_status,
      NULLIF(trim(COALESCE(elem.value->>'RATE','')), '') AS rate_raw,
      NULLIF(trim(COALESCE(elem.value->>'DATE_OF_BIRTH', elem.value->>'BIRTHDATE', '')), '') AS birthdate_raw,
      NULLIF(trim(COALESCE(elem.value->>'CONTACT_NO', elem.value->>'CONTACT', '')), '') AS contact_raw,
      upper(NULLIF(trim(COALESCE(elem.value->>'ADDRESS','')), '')) AS address_raw,
      NULLIF(trim(COALESCE(elem.value->>'SCHEDULE_DAYS', elem.value->>'SCHEDULE', '')), '') AS sched_days_raw,
      NULLIF(trim(COALESCE(elem.value->>'SCHEDULE_TIME','')), '') AS sched_time_raw,
      NULLIF(trim(COALESCE(elem.value->>'DAYOFF','')), '') AS dayoff_raw,
      NULLIF(trim(COALESCE(elem.value->>'COORDINATOR','')), '') AS coord_raw,
      NULLIF(trim(COALESCE(elem.value->>'HRCO_EMAIL','')), '') AS hrco_email_raw
    FROM jsonb_array_elements(p_rows) AS elem
  ),
  vcode_conflicts AS MATERIALIZED (
    SELECT p.vcode
    FROM parsed p
    WHERE p.vcode IS NOT NULL AND p.store_nm IS NOT NULL
    GROUP BY p.vcode
    HAVING count(DISTINCT upper(trim(p.store_nm))) > 1
  ),
  store_conflicts AS MATERIALIZED (
    SELECT upper(trim(p.store_nm)) AS store_upper
    FROM parsed p
    WHERE p.vcode IS NOT NULL AND p.store_nm IS NOT NULL
    GROUP BY upper(trim(p.store_nm))
    HAVING count(DISTINCT p.vcode) > 1
  ),
  emp_store_counts AS MATERIALIZED (
    SELECT p.emp_no, count(DISTINCT p.vcode) as store_cnt
    FROM parsed p
    WHERE p.emp_no IS NOT NULL AND p.vcode IS NOT NULL
    GROUP BY p.emp_no
  ),
  emp_vcode_dups AS MATERIALIZED (
    SELECT sub.row_num
    FROM (
      SELECT p.row_num, row_number() OVER (PARTITION BY p.emp_no, p.vcode ORDER BY p.row_num) as rn
      FROM parsed p
      WHERE p.emp_no IS NOT NULL AND p.vcode IS NOT NULL
    ) sub
    WHERE sub.rn > 1
  ),
  emp_agg AS MATERIALIZED (
    SELECT
      p.emp_no,
      count(DISTINCT p.last_name) AS distinct_last_name_cnt,
      count(DISTINCT p.first_name) AS distinct_first_name_cnt,
      count(DISTINCT p.middle_name) AS distinct_middle_name_cnt,
      count(DISTINCT p.suffix) AS distinct_suffix_cnt,
      count(DISTINCT p.date_hired) AS distinct_date_hired_cnt,
      count(p.pos) AS pos_cnt,
      count(DISTINCT p.civil_status) AS distinct_civil_status_cnt,
      count(DISTINCT p.rate_raw) AS distinct_rate_cnt,
      count(DISTINCT p.birthdate_raw) AS distinct_birthdate_cnt,
      count(DISTINCT p.contact_raw) AS distinct_contact_cnt,
      count(DISTINCT p.address_raw) AS distinct_address_cnt,
      count(DISTINCT p.dayoff_raw) AS distinct_dayoff_cnt,

      -- Coalesced values (last non-null row wins)
      (array_agg(p.last_name ORDER BY p.row_num DESC) FILTER (WHERE p.last_name IS NOT NULL))[1] AS coalesced_last_name,
      (array_agg(p.first_name ORDER BY p.row_num DESC) FILTER (WHERE p.first_name IS NOT NULL))[1] AS coalesced_first_name,
      (array_agg(p.middle_name ORDER BY p.row_num DESC) FILTER (WHERE p.middle_name IS NOT NULL))[1] AS coalesced_middle_name,
      (array_agg(p.suffix ORDER BY p.row_num DESC) FILTER (WHERE p.suffix IS NOT NULL))[1] AS coalesced_suffix,
      (array_agg(p.date_hired ORDER BY p.row_num DESC) FILTER (WHERE p.date_hired IS NOT NULL))[1] AS coalesced_date_hired,
      (array_agg(p.pos ORDER BY p.row_num DESC) FILTER (WHERE p.pos IS NOT NULL))[1] AS coalesced_pos,
      (array_agg(p.civil_status ORDER BY p.row_num DESC) FILTER (WHERE p.civil_status IS NOT NULL))[1] AS coalesced_civil_status,
      (array_agg(p.rate_raw ORDER BY p.row_num DESC) FILTER (WHERE p.rate_raw IS NOT NULL))[1] AS coalesced_rate,
      (array_agg(p.birthdate_raw ORDER BY p.row_num DESC) FILTER (WHERE p.birthdate_raw IS NOT NULL))[1] AS coalesced_birthdate,
      public.safe_parse_date((array_agg(p.birthdate_raw ORDER BY p.row_num DESC) FILTER (WHERE p.birthdate_raw IS NOT NULL))[1]) AS coalesced_dob_date,
      (array_agg(p.contact_raw ORDER BY p.row_num DESC) FILTER (WHERE p.contact_raw IS NOT NULL))[1] AS coalesced_contact,
      (array_agg(p.address_raw ORDER BY p.row_num DESC) FILTER (WHERE p.address_raw IS NOT NULL))[1] AS coalesced_address,
      (array_agg(p.dayoff_raw ORDER BY p.row_num DESC) FILTER (WHERE p.dayoff_raw IS NOT NULL))[1] AS coalesced_dayoff
    FROM parsed p
    WHERE p.emp_no IS NOT NULL
    GROUP BY p.emp_no
  ),
  emp_identities AS MATERIALIZED (
    SELECT
      ea.emp_no,
      ea.coalesced_last_name AS last_name,
      ea.coalesced_first_name AS first_name,
      ea.coalesced_middle_name AS middle_name,
      COALESCE(ea.coalesced_suffix, '') AS suffix_key,
      ea.coalesced_suffix AS suffix,
      ea.coalesced_dob_date AS dob_date
    FROM emp_agg ea
    WHERE ea.coalesced_last_name IS NOT NULL
      AND ea.coalesced_first_name IS NOT NULL
      AND ea.coalesced_middle_name IS NOT NULL
  ),
  -- ADR-002 Invariant #16 Reverse Lock (Intra-Batch):
  -- Hard-blocks distinct EMPLOYEE_NOs with identical (LAST, FIRST, MIDDLE, SUFFIX)
  -- when DOB is identical OR missing on either side (Choice 2A).
  name_emp_conflicts AS MATERIALIZED (
    SELECT
      e1.emp_no,
      count(DISTINCT e2.emp_no) + 1 AS distinct_emp_cnt,
      string_agg(DISTINCT e2.emp_no, ', ' ORDER BY e2.emp_no) AS other_emp_nos,
      bool_or(e1.dob_date IS NOT NULL AND e2.dob_date IS NOT NULL AND e1.dob_date = e2.dob_date) AS has_same_dob,
      bool_or(e1.dob_date IS NULL OR e2.dob_date IS NULL) AS has_missing_dob
    FROM emp_identities e1
    JOIN emp_identities e2
      ON e2.last_name = e1.last_name
     AND e2.first_name = e1.first_name
     AND e2.middle_name = e1.middle_name
     AND e2.suffix_key = e1.suffix_key
     AND e2.emp_no <> e1.emp_no
     AND (e1.dob_date IS NULL OR e2.dob_date IS NULL OR e1.dob_date = e2.dob_date)
    GROUP BY e1.emp_no
  ),
  -- Non-blocking intra-batch namesake advisory (same full name + suffix, distinct non-null DOBs)
  name_emp_distinct_dob AS MATERIALIZED (
    SELECT
      e1.emp_no,
      string_agg(DISTINCT e2.emp_no, ', ' ORDER BY e2.emp_no) AS namesake_emp_nos
    FROM emp_identities e1
    JOIN emp_identities e2
      ON e2.last_name = e1.last_name
     AND e2.first_name = e1.first_name
     AND e2.middle_name = e1.middle_name
     AND e2.suffix_key = e1.suffix_key
     AND e2.emp_no <> e1.emp_no
     AND e1.dob_date IS NOT NULL
     AND e2.dob_date IS NOT NULL
     AND e1.dob_date <> e2.dob_date
    WHERE NOT EXISTS (
      SELECT 1 FROM name_emp_conflicts nec_blk WHERE nec_blk.emp_no = e1.emp_no
    )
    GROUP BY e1.emp_no
  ),
  evaluated AS (
    SELECT
      p.row_num,
      p.raw_row,
      p.vcode,
      COALESCE(p.store_nm, p.raw_row->>'STORE_NAME') AS final_store_name,
      p.mother_acct,
      p.prov,
      p.city,
      COALESCE(p.pos, ea.coalesced_pos) AS position_val,
      p.emp_no,
      p.last_name,
      p.first_name,
      p.middle_name,
      COALESCE(p.suffix, ea.coalesced_suffix) AS suffix_val,
      p.date_hired,
      COALESCE(p.civil_status, ea.coalesced_civil_status) AS civil_status,
      COALESCE(p.rate_raw, ea.coalesced_rate) AS rate_raw,
      COALESCE(p.birthdate_raw, ea.coalesced_birthdate) AS birthdate_raw,
      COALESCE(p.contact_raw, ea.coalesced_contact) AS contact_raw,
      COALESCE(p.address_raw, ea.coalesced_address) AS address_raw,
      p.sched_days_raw,
      p.sched_time_raw,
      COALESCE(p.dayoff_raw, ea.coalesced_dayoff) AS dayoff_raw,
      p.coord_raw,
      p.hrco_email_raw,

      -- HRCO resolution
      COALESCE(row_hrco.id, v_resolved_hrco_id) AS row_final_hrco_id,
      (COALESCE(row_hrco.id, v_resolved_hrco_id) IS NULL AND (p.hrco_email_raw IS NULL OR trim(p.hrco_email_raw) = '')) AS row_needs_hrco,

      -- DB store resolution
      db_store.id AS resolved_store_id,
      (db_store.id IS NULL) AS is_new_store,
      (p.emp_no IS NOT NULL AND (db_plantilla.id IS NOT NULL OR db_emp.id IS NOT NULL)) AS is_existing_emp,

      -- Roving & HC
      (p.emp_no IS NOT NULL AND COALESCE(esc.store_cnt, 1) > 1) AS is_roving,
      COALESCE(esc.store_cnt, 0)::int AS roving_store_count,
      CASE
        WHEN p.emp_no IS NOT NULL AND COALESCE(esc.store_cnt, 1) > 1 THEN 'roving'
        ELSE 'stationary'
      END AS employment_type,
      CASE
        WHEN p.emp_no IS NOT NULL AND COALESCE(esc.store_cnt, 1) > 1 THEN trim(to_char(round(1.0 / esc.store_cnt, 2), 'FM999990.00'))
        ELSE '1.00'
      END AS required_hc_raw,

      -- With penalty
      CASE
        WHEN COALESCE(mac.with_penalty, (lower(COALESCE(p.raw_row->>'WITH_PENALTY','')) IN ('yes','y','true','1'))) THEN 'yes'
        ELSE 'no'
      END AS with_penalty_raw,

      -- Validation errors array (Hard blocking errors)
      (
        SELECT COALESCE(jsonb_agg(err), '[]'::jsonb)
        FROM (
          -- Required Store / Slot Fields
          SELECT CASE WHEN p.vcode IS NULL THEN jsonb_build_object('field','VCODE','msg','VCODE is required') END AS err UNION ALL
          SELECT CASE WHEN p.store_nm IS NULL THEN jsonb_build_object('field','STORE_NAME','msg','STORE_NAME is required') END UNION ALL
          SELECT CASE WHEN p.mother_acct IS NULL THEN jsonb_build_object('field','MOTHER_ACCOUNT','msg','MOTHER_ACCOUNT is required') END UNION ALL
          SELECT CASE WHEN p.prov IS NULL THEN jsonb_build_object('field','AREA_PROVINCE','msg','AREA_PROVINCE is required') END UNION ALL
          SELECT CASE WHEN p.city IS NULL THEN jsonb_build_object('field','AREA_CITY','msg','AREA_CITY is required') END UNION ALL

          -- In-file Store Master Cross Conflicts
          SELECT CASE WHEN vc.vcode IS NOT NULL THEN jsonb_build_object('field','VCODE','conflict_type','in_file_vcode_conflict','msg','In-file conflict: same VCODE used with multiple distinct STORE_NAMEs') END UNION ALL
          SELECT CASE WHEN sc.store_upper IS NOT NULL THEN jsonb_build_object('field','STORE_NAME','conflict_type','in_file_store_conflict','msg','In-file conflict: same STORE_NAME assigned to multiple distinct VCODEs') END UNION ALL

          -- DB Store Master Invariants (ADR-002 Invariant #1: 1 Store Name = 1 Permanent VCODE)
          SELECT CASE WHEN db_store.id IS NOT NULL AND upper(trim(db_store.store_name)) <> upper(trim(p.store_nm)) THEN jsonb_build_object('field','VCODE','conflict_type','db_store_conflict','msg',format('DB store conflict: VCODE %s belongs to "%s", cannot reassign to "%s"', p.vcode, db_store.store_name, p.store_nm)) END UNION ALL

          -- Account / Group Store Lock
          SELECT CASE WHEN db_store.id IS NOT NULL AND db_store.account_id IS NOT NULL AND db_store.account_id <> p_account_id THEN jsonb_build_object('field','VCODE','conflict_type','cross_account_store','msg','cross-account: store already belongs to a different account') END UNION ALL
          SELECT CASE WHEN db_store.id IS NOT NULL AND db_store.group_id IS NOT NULL AND db_store.group_id <> p_group_id THEN jsonb_build_object('field','VCODE','conflict_type','cross_group_store','msg','cross-group: store already belongs to a different group') END UNION ALL

          -- Intra-file Duplicate VCode for same Employee
          SELECT CASE WHEN evd.row_num IS NOT NULL THEN jsonb_build_object('field','VCODE','conflict_type','duplicate_store_for_employee','msg',format('Duplicate row for employee %s at store %s: an employee can only be assigned once per store slot in a batch', p.emp_no, p.vcode)) END UNION ALL

          -- R2 Employee-Level Position Invariant
          SELECT CASE WHEN p.emp_no IS NOT NULL AND COALESCE(ea.pos_cnt, 0) = 0 THEN jsonb_build_object('field','POSITION','conflict_type','position_required','msg',format('POSITION is blank across all rows for EMPLOYEE_NO %s: position is mandatory', p.emp_no)) END UNION ALL

          -- R2 Intra-file Core Identity Invariants across rows of same EMPLOYEE_NO (Forward Invariant)
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_last_name_cnt > 1 THEN jsonb_build_object('field','LAST_NAME','conflict_type','core_identity_mismatch_in_batch','msg',format('Core identity mismatch across rows for EMPLOYEE_NO %s: distinct LAST_NAME values in batch', p.emp_no)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_first_name_cnt > 1 THEN jsonb_build_object('field','FIRST_NAME','conflict_type','core_identity_mismatch_in_batch','msg',format('Core identity mismatch across rows for EMPLOYEE_NO %s: distinct FIRST_NAME values in batch', p.emp_no)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_middle_name_cnt > 1 THEN jsonb_build_object('field','MIDDLE_NAME','conflict_type','core_identity_mismatch_in_batch','msg',format('Core identity mismatch across rows for EMPLOYEE_NO %s: distinct MIDDLE_NAME values in batch', p.emp_no)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_suffix_cnt > 1 THEN jsonb_build_object('field','SUFFIX','conflict_type','core_identity_mismatch_in_batch','msg',format('Core identity mismatch across rows for EMPLOYEE_NO %s: distinct SUFFIX values in batch', p.emp_no)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_date_hired_cnt > 1 THEN jsonb_build_object('field','DATE_HIRED','conflict_type','core_identity_mismatch_in_batch','msg',format('Core identity mismatch across rows for EMPLOYEE_NO %s: distinct DATE_HIRED values in batch', p.emp_no)) END UNION ALL

          -- R2 Bi-Directional Core Identity Invariant (Reverse Invariant with Suffix + DOB Disambiguation)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL AND nec.distinct_emp_cnt > 1 THEN
              jsonb_build_object(
                'field', 'EMPLOYEE_NO',
                'conflict_type', 'duplicate_identity_distinct_emp_no',
                'conflicting_emp_no', nec.other_emp_nos,
                'dob_status', CASE WHEN nec.has_same_dob THEN 'same_dob' ELSE 'missing_dob' END,
                'msg', CASE
                  WHEN nec.has_same_dob THEN
                    format('Duplicate identity conflict across rows for "%s": assigned multiple distinct EMPLOYEE_NO values (%s, %s) with identical Date of Birth. Roving employees must share the exact same EMPLOYEE_NO.',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      p.emp_no, nec.other_emp_nos)
                  ELSE
                    format('Same full name "%s" assigned multiple distinct EMPLOYEE_NO values (%s, %s) without Date of Birth. Provide DATE_OF_BIRTH (or SUFFIX) on both rows to confirm distinct persons, or use the same EMPLOYEE_NO for roving.',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      p.emp_no, nec.other_emp_nos)
                END
              )
          END UNION ALL
          SELECT CASE
            WHEN p.emp_no IS NOT NULL AND COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no) IS NOT NULL THEN
              jsonb_build_object(
                'field', 'EMPLOYEE_NO',
                'conflict_type', 'duplicate_identity_db_mismatch',
                'conflicting_emp_no', COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no),
                'dob_status', COALESCE(db_name_conflict.dob_status, db_emp_name_conflict.dob_status),
                'msg', CASE
                  WHEN COALESCE(db_name_conflict.dob_status, db_emp_name_conflict.dob_status) = 'same_dob' THEN
                    format('Employee "%s" already exists in database with Emp No "%s" and identical Date of Birth (%s); uploaded row specifies "%s".',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no),
                      ea.coalesced_dob_date::text,
                      p.emp_no)
                  WHEN COALESCE(db_name_conflict.dob_status, db_emp_name_conflict.dob_status) = 'file_dob_missing' THEN
                    format('Same full name "%s" exists in database (Emp No %s). Provide DATE_OF_BIRTH (or SUFFIX) in the spreadsheet to confirm this is a distinct person, or correct the Emp No.',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no))
                  WHEN COALESCE(db_name_conflict.dob_status, db_emp_name_conflict.dob_status) = 'db_dob_missing' THEN
                    format('Same full name "%s" exists in database (Emp No %s), which has no Date of Birth on file. Update the existing employee''s Date of Birth (or add SUFFIX) before uploading.',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no))
                  ELSE
                    format('Same full name "%s" exists in database (Emp No %s) and both records lack Date of Birth. Populate DATE_OF_BIRTH (or SUFFIX) on the existing profile and spreadsheet before uploading.',
                      trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                      COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no))
                END
              )
          END UNION ALL

          -- Inactive Plantilla Status Lock (Rule #1 Invariant & ADR-002 Rollback Safety)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL
             AND db_plantilla.id IS NOT NULL
             AND db_plantilla.status IN ('Inactive','Rejected Deactivation')
             AND NOT COALESCE(db_plantilla.is_rollback, false)
            THEN jsonb_build_object(
              'field','EMPLOYEE_NO',
              'conflict_type','inactive_or_archived_existing_record',
              'msg',format('Employee %s exists in plantilla with inactive/archived status ("%s"). Re-import blocked.', p.emp_no, db_plantilla.status)
            )
          END UNION ALL

          -- Cross-Account Active Employee Guard
          SELECT CASE WHEN p.emp_no IS NOT NULL AND db_plantilla.id IS NOT NULL AND db_plantilla.account_id IS NOT NULL AND db_plantilla.account_id <> p_account_id AND db_plantilla.status IN ('Active','For Deactivation','On Leave','Pending Deactivation') THEN jsonb_build_object('field','EMPLOYEE_NO','conflict_type','cross_account_employee','msg','cross-account: employee exists in active plantilla under a different account') END UNION ALL

          -- R2 DB Master Record Core Identity Match (Forward Invariant)
          SELECT CASE WHEN p.emp_no IS NOT NULL AND p.last_name IS NOT NULL AND COALESCE(db_plantilla.last_name, db_emp.last_name) IS NOT NULL AND upper(trim(COALESCE(db_plantilla.last_name, db_emp.last_name))) <> p.last_name THEN jsonb_build_object('field','LAST_NAME','conflict_type','core_identity_mismatch_with_db','msg',format('Core identity mismatch against DB master record for employee %s: uploaded LAST_NAME "%s" does not match DB master "%s"', p.emp_no, p.last_name, COALESCE(db_plantilla.last_name, db_emp.last_name))) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND p.first_name IS NOT NULL AND COALESCE(db_plantilla.first_name, db_emp.first_name) IS NOT NULL AND upper(trim(COALESCE(db_plantilla.first_name, db_emp.first_name))) <> p.first_name THEN jsonb_build_object('field','FIRST_NAME','conflict_type','core_identity_mismatch_with_db','msg',format('Core identity mismatch against DB master record for employee %s: uploaded FIRST_NAME "%s" does not match DB master "%s"', p.emp_no, p.first_name, COALESCE(db_plantilla.first_name, db_emp.first_name))) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND p.middle_name IS NOT NULL AND COALESCE(db_plantilla.middle_name, db_emp.middle_name) IS NOT NULL AND upper(trim(COALESCE(db_plantilla.middle_name, db_emp.middle_name))) <> p.middle_name THEN jsonb_build_object('field','MIDDLE_NAME','conflict_type','core_identity_mismatch_with_db','msg',format('Core identity mismatch against DB master record for employee %s: uploaded MIDDLE_NAME "%s" does not match DB master "%s"', p.emp_no, p.middle_name, COALESCE(db_plantilla.middle_name, db_emp.middle_name))) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND COALESCE(p.suffix, ea.coalesced_suffix) IS NOT NULL AND COALESCE(db_plantilla.suffix, db_emp.suffix) IS NOT NULL AND COALESCE(db_plantilla.suffix, db_emp.suffix) <> COALESCE(p.suffix, ea.coalesced_suffix) THEN jsonb_build_object('field','SUFFIX','conflict_type','core_identity_mismatch_with_db','msg',format('Core identity mismatch against DB master record for employee %s: uploaded SUFFIX "%s" does not match DB master "%s"', p.emp_no, COALESCE(p.suffix, ea.coalesced_suffix), COALESCE(db_plantilla.suffix, db_emp.suffix))) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND p.date_hired IS NOT NULL AND COALESCE(db_plantilla.date_hired, db_emp.date_hired) IS NOT NULL AND COALESCE(db_plantilla.date_hired, db_emp.date_hired) <> p.date_hired THEN jsonb_build_object('field','DATE_HIRED','conflict_type','core_identity_mismatch_with_db','msg',format('Core identity mismatch against DB master record for employee %s: uploaded DATE_HIRED "%s" does not match DB master "%s"', p.emp_no, p.date_hired, COALESCE(db_plantilla.date_hired, db_emp.date_hired))) END UNION ALL

          -- R3 Minimum Age Invariant (18+ as of DATE_HIRED)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL
             AND public.safe_parse_date(COALESCE(p.birthdate_raw, ea.coalesced_birthdate)) IS NOT NULL
             AND (public.safe_parse_date(COALESCE(p.birthdate_raw, ea.coalesced_birthdate)) + INTERVAL '18 years')::date > COALESCE(public.safe_parse_date(COALESCE(p.date_hired, ea.coalesced_date_hired)), CURRENT_DATE)
            THEN jsonb_build_object(
              'field', 'DATE_OF_BIRTH',
              'conflict_type', 'underage_employee_under_18',
              'msg', format(
                'Underage employee: computed age as of DATE_HIRED (%s) is under 18 years old (DOB: %s, age: %s). Minimum legal working age is 18.',
                COALESCE(public.safe_parse_date(COALESCE(p.date_hired, ea.coalesced_date_hired))::text, CURRENT_DATE::text),
                public.safe_parse_date(COALESCE(p.birthdate_raw, ea.coalesced_birthdate))::text,
                EXTRACT(YEAR FROM age(COALESCE(public.safe_parse_date(COALESCE(p.date_hired, ea.coalesced_date_hired)), CURRENT_DATE), public.safe_parse_date(COALESCE(p.birthdate_raw, ea.coalesced_birthdate))))
              )
            )
          END
        ) sub_err WHERE err IS NOT NULL
      ) AS validation_errors,

      -- Validation flags array (Non-blocking warnings)
      (
        SELECT COALESCE(jsonb_agg(flg), '[]'::jsonb)
        FROM (
          -- Rollback-safe employee re-upload flag (ADR-002 Rollback Safety)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL
             AND db_plantilla.id IS NOT NULL
             AND COALESCE(db_plantilla.is_rollback, false)
             AND db_plantilla.status IN ('Inactive','Rejected Deactivation')
            THEN jsonb_build_object(
              'field','EMPLOYEE_NO',
              'flag','rollback_safe_employee',
              'conflict_type','rollback_safe_employee',
              'msg',format('Rollback record detected for employee %s — eligible for re-upload.', p.emp_no)
            )
          END AS flg UNION ALL

          -- Namesake verified via distinct Date of Birth (Intra-Batch)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL AND nedd.namesake_emp_nos IS NOT NULL
            THEN jsonb_build_object(
              'field', 'EMPLOYEE_NO',
              'flag', 'same_name_distinct_dob',
              'conflict_type', 'same_name_distinct_dob',
              'conflicting_emp_no', nedd.namesake_emp_nos,
              'msg', format('Namesake detected in batch: "%s" shares full name with Emp No %s (different Date of Birth — verified distinct person). Verify in Review Queue.',
                trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                nedd.namesake_emp_nos)
            )
          END UNION ALL

          -- Namesake verified via distinct Date of Birth (Against DB master)
          SELECT CASE
            WHEN p.emp_no IS NOT NULL
             AND COALESCE(db_name_conflict.employee_no, db_emp_name_conflict.employee_no) IS NULL
             AND COALESCE(db_name_distinct_dob.employee_no, db_emp_name_distinct_dob.employee_no) IS NOT NULL
            THEN jsonb_build_object(
              'field', 'EMPLOYEE_NO',
              'flag', 'same_name_distinct_dob',
              'conflict_type', 'same_name_distinct_dob',
              'conflicting_emp_no', COALESCE(db_name_distinct_dob.employee_no, db_emp_name_distinct_dob.employee_no),
              'msg', format('Namesake detected against database: "%s" shares full name with existing Emp No %s (different Date of Birth — verified distinct person). Verify in Review Queue.',
                trim(p.last_name || ', ' || p.first_name || ' ' || p.middle_name || COALESCE(' ' || ea.coalesced_suffix, '')),
                COALESCE(db_name_distinct_dob.employee_no, db_emp_name_distinct_dob.employee_no))
            )
          END UNION ALL

          -- R2 Demographics, Compensation & Dayoff Conflicts (Last-Row-Wins)
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_civil_status_cnt > 1 THEN jsonb_build_object('field','CIVIL_STATUS','conflict_type','conflict_civil_status','msg',format('Row has conflicting CIVIL_STATUS for %s; applying last row value "%s"', p.emp_no, ea.coalesced_civil_status)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_rate_cnt > 1 THEN jsonb_build_object('field','RATE','conflict_type','conflict_rate','msg',format('Row has conflicting RATE for %s; applying last row value "%s"', p.emp_no, ea.coalesced_rate)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_birthdate_cnt > 1 THEN jsonb_build_object('field','DATE_OF_BIRTH','conflict_type','conflict_birthdate','msg',format('Row has conflicting DATE_OF_BIRTH for %s; applying last row value "%s"', p.emp_no, ea.coalesced_birthdate)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_contact_cnt > 1 THEN jsonb_build_object('field','CONTACT_NO','conflict_type','conflict_contact','msg',format('Row has conflicting CONTACT_NO for %s; applying last row value "%s"', p.emp_no, ea.coalesced_contact)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_address_cnt > 1 THEN jsonb_build_object('field','ADDRESS','conflict_type','conflict_address','msg',format('Row has conflicting ADDRESS for %s; applying last row value "%s"', p.emp_no, ea.coalesced_address)) END UNION ALL
          SELECT CASE WHEN p.emp_no IS NOT NULL AND ea.distinct_dayoff_cnt > 1 THEN jsonb_build_object('field','DAYOFF','conflict_type','conflict_dayoff','msg',format('Row has conflicting DAYOFF for %s; applying last row value "%s"', p.emp_no, ea.coalesced_dayoff)) END UNION ALL

          -- Missing HRCO Warning
          SELECT CASE WHEN row_hrco.id IS NULL AND v_resolved_hrco_id IS NULL AND (p.hrco_email_raw IS NULL OR trim(p.hrco_email_raw) = '') THEN jsonb_build_object('field','HRCO_EMAIL','conflict_type','missing_hrco','msg','No account-level HRCO assigned and HRCO_EMAIL column is blank') END UNION ALL

          -- Schedule / Rest Day Overlap Warning
          SELECT CASE WHEN p.dayoff_raw IS NOT NULL AND p.sched_days_raw IS NOT NULL AND position(upper(trim(p.dayoff_raw)) IN upper(trim(p.sched_days_raw))) > 0 THEN jsonb_build_object('field','SCHEDULE_DAYS','conflict_type','schedule_rest_day_overlap','msg',format('SCHEDULE_DAYS (%s) overlaps with DAYOFF (%s); duty days should exclude designated rest days', p.sched_days_raw, p.dayoff_raw)) END UNION ALL

          -- Over 20 stores roving warning
          SELECT CASE WHEN p.emp_no IS NOT NULL AND COALESCE(esc.store_cnt, 0) > 20 THEN jsonb_build_object('field','EMPLOYEE_NO','conflict_type','over_20_stores','msg',format('Employee %s assigned to %s stores (exceeds standard 20-store guideline)', p.emp_no, esc.store_cnt)) END
        ) sub_flg WHERE flg IS NOT NULL
      ) AS validation_flags,

      -- Duplicate pair within batch (identical store + emp_no already seen)
      (evd.row_num IS NOT NULL) AS is_dup_pair

    FROM parsed p
    LEFT JOIN vcode_conflicts vc ON vc.vcode = p.vcode
    LEFT JOIN store_conflicts sc ON sc.store_upper = upper(trim(p.store_nm))
    LEFT JOIN emp_store_counts esc ON esc.emp_no = p.emp_no
    LEFT JOIN emp_vcode_dups evd ON evd.row_num = p.row_num
    LEFT JOIN emp_agg ea ON ea.emp_no = p.emp_no
    LEFT JOIN name_emp_conflicts nec ON nec.emp_no = p.emp_no
    LEFT JOIN name_emp_distinct_dob nedd ON nedd.emp_no = p.emp_no
    LEFT JOIN LATERAL (
      SELECT s.id, s.account_id, s.group_id, s.store_name
      FROM public.stores s
      WHERE upper(s.vcode) = p.vcode AND s.status = 'active'
      ORDER BY s.created_at LIMIT 1
    ) db_store ON true
    LEFT JOIN public.mother_account_configs mac ON upper(trim(mac.mother_account)) = upper(trim(p.mother_acct))
    LEFT JOIN LATERAL (
      SELECT
        pl.id,
        pl.account_id,
        pl.status,
        upper(trim(pl.last_name)) AS last_name,
        upper(trim(pl.first_name)) AS first_name,
        upper(trim(pl.middle_name)) AS middle_name,
        public.fn_normalize_name_suffix(pl.suffix) AS suffix,
        pl.date_hired::text AS date_hired,
        (
          (pl.source_baseline_import_batch_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.plantilla_import_batches pib
            WHERE pib.id = pl.source_baseline_import_batch_id
              AND pib.status = 'rolled_back'
          ))
          OR COALESCE(pl.archive_reason, '') ILIKE '%rollback%'
        ) AS is_rollback
      FROM public.plantilla pl
      WHERE pl.employee_no = p.emp_no
        AND pl.is_deleted = false
      ORDER BY
        CASE
          WHEN pl.status IN ('Active','For Deactivation','On Leave','Pending Deactivation') THEN 1
          WHEN pl.status IN ('Inactive','Rejected Deactivation') AND NOT (
            (pl.source_baseline_import_batch_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM public.plantilla_import_batches pib
              WHERE pib.id = pl.source_baseline_import_batch_id
                AND pib.status = 'rolled_back'
            ))
            OR COALESCE(pl.archive_reason, '') ILIKE '%rollback%'
          ) THEN 2
          WHEN pl.status IN ('Inactive','Rejected Deactivation') THEN 3
          ELSE 4
        END,
        pl.created_at DESC
      LIMIT 1
    ) db_plantilla ON (p.emp_no IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT
        pl.id,
        pl.employee_no,
        CASE
          WHEN ea.coalesced_dob_date IS NOT NULL AND COALESCE(pl.date_of_birth, pl.birthdate) IS NOT NULL AND ea.coalesced_dob_date = COALESCE(pl.date_of_birth, pl.birthdate) THEN 'same_dob'
          WHEN ea.coalesced_dob_date IS NULL AND COALESCE(pl.date_of_birth, pl.birthdate) IS NULL THEN 'both_dob_missing'
          WHEN ea.coalesced_dob_date IS NULL THEN 'file_dob_missing'
          ELSE 'db_dob_missing'
        END AS dob_status
      FROM public.plantilla pl
      WHERE pl.is_deleted = false
        AND pl.employee_no IS NOT NULL
        AND upper(trim(pl.last_name)) = p.last_name
        AND upper(trim(pl.first_name)) = p.first_name
        AND upper(trim(pl.middle_name)) = p.middle_name
        AND COALESCE(public.fn_normalize_name_suffix(pl.suffix), '') = COALESCE(ea.coalesced_suffix, '')
        AND pl.employee_no <> p.emp_no
        AND (
          ea.coalesced_dob_date IS NULL
          OR COALESCE(pl.date_of_birth, pl.birthdate) IS NULL
          OR ea.coalesced_dob_date = COALESCE(pl.date_of_birth, pl.birthdate)
        )
        AND NOT (
          (pl.source_baseline_import_batch_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.plantilla_import_batches pib
            WHERE pib.id = pl.source_baseline_import_batch_id
              AND pib.status = 'rolled_back'
          ))
          OR COALESCE(pl.archive_reason, '') ILIKE '%rollback%'
        )
      ORDER BY
        CASE WHEN ea.coalesced_dob_date IS NOT NULL AND COALESCE(pl.date_of_birth, pl.birthdate) = ea.coalesced_dob_date THEN 1 ELSE 2 END,
        pl.created_at DESC
      LIMIT 1
    ) db_name_conflict ON (p.emp_no IS NOT NULL AND p.last_name IS NOT NULL AND p.first_name IS NOT NULL AND p.middle_name IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT
        pl.id,
        pl.employee_no
      FROM public.plantilla pl
      WHERE pl.is_deleted = false
        AND pl.employee_no IS NOT NULL
        AND upper(trim(pl.last_name)) = p.last_name
        AND upper(trim(pl.first_name)) = p.first_name
        AND upper(trim(pl.middle_name)) = p.middle_name
        AND COALESCE(public.fn_normalize_name_suffix(pl.suffix), '') = COALESCE(ea.coalesced_suffix, '')
        AND pl.employee_no <> p.emp_no
        AND ea.coalesced_dob_date IS NOT NULL
        AND COALESCE(pl.date_of_birth, pl.birthdate) IS NOT NULL
        AND ea.coalesced_dob_date <> COALESCE(pl.date_of_birth, pl.birthdate)
        AND NOT (
          (pl.source_baseline_import_batch_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.plantilla_import_batches pib
            WHERE pib.id = pl.source_baseline_import_batch_id
              AND pib.status = 'rolled_back'
          ))
          OR COALESCE(pl.archive_reason, '') ILIKE '%rollback%'
        )
      ORDER BY pl.created_at DESC
      LIMIT 1
    ) db_name_distinct_dob ON (p.emp_no IS NOT NULL AND p.last_name IS NOT NULL AND p.first_name IS NOT NULL AND p.middle_name IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT
        e.id,
        upper(trim(e.last_name)) AS last_name,
        upper(trim(e.first_name)) AS first_name,
        upper(trim(e.middle_name)) AS middle_name,
        public.fn_normalize_name_suffix(e.suffix) AS suffix,
        e.date_hired::text AS date_hired
      FROM public.employees e
      WHERE e.employee_no = p.emp_no
      LIMIT 1
    ) db_emp ON (p.emp_no IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT
        e.id,
        e.employee_no,
        CASE
          WHEN ea.coalesced_dob_date IS NOT NULL AND e.birthdate IS NOT NULL AND ea.coalesced_dob_date = e.birthdate THEN 'same_dob'
          WHEN ea.coalesced_dob_date IS NULL AND e.birthdate IS NULL THEN 'both_dob_missing'
          WHEN ea.coalesced_dob_date IS NULL THEN 'file_dob_missing'
          ELSE 'db_dob_missing'
        END AS dob_status
      FROM public.employees e
      WHERE e.employee_no IS NOT NULL
        AND upper(trim(e.last_name)) = p.last_name
        AND upper(trim(e.first_name)) = p.first_name
        AND upper(trim(e.middle_name)) = p.middle_name
        AND COALESCE(public.fn_normalize_name_suffix(e.suffix), '') = COALESCE(ea.coalesced_suffix, '')
        AND e.employee_no <> p.emp_no
        AND (
          ea.coalesced_dob_date IS NULL
          OR e.birthdate IS NULL
          OR ea.coalesced_dob_date = e.birthdate
        )
      ORDER BY
        CASE WHEN ea.coalesced_dob_date IS NOT NULL AND e.birthdate = ea.coalesced_dob_date THEN 1 ELSE 2 END
      LIMIT 1
    ) db_emp_name_conflict ON (p.emp_no IS NOT NULL AND p.last_name IS NOT NULL AND p.first_name IS NOT NULL AND p.middle_name IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT
        e.id,
        e.employee_no
      FROM public.employees e
      WHERE e.employee_no IS NOT NULL
        AND upper(trim(e.last_name)) = p.last_name
        AND upper(trim(e.first_name)) = p.first_name
        AND upper(trim(e.middle_name)) = p.middle_name
        AND COALESCE(public.fn_normalize_name_suffix(e.suffix), '') = COALESCE(ea.coalesced_suffix, '')
        AND e.employee_no <> p.emp_no
        AND ea.coalesced_dob_date IS NOT NULL
        AND e.birthdate IS NOT NULL
        AND ea.coalesced_dob_date <> e.birthdate
      LIMIT 1
    ) db_emp_name_distinct_dob ON (p.emp_no IS NOT NULL AND p.last_name IS NOT NULL AND p.first_name IS NOT NULL AND p.middle_name IS NOT NULL)
    LEFT JOIN LATERAL (
      SELECT u.id FROM public.users_profile u
      WHERE p.hrco_email_raw IS NOT NULL
        AND lower(u.email) = lower(trim(p.hrco_email_raw))
        AND u.is_active = true
      LIMIT 1
    ) row_hrco ON true
  )
  SELECT
    e.row_num,
    e.raw_row,
    e.vcode,
    e.final_store_name,
    e.mother_acct,
    e.prov,
    e.city,
    e.position_val AS "position",
    e.emp_no,
    e.last_name,
    e.first_name,
    e.middle_name,
    e.date_hired,
    e.civil_status,
    e.rate_raw,
    e.birthdate_raw,
    e.contact_raw,
    e.address_raw,
    e.sched_days_raw,
    e.sched_time_raw,
    e.dayoff_raw,
    e.coord_raw,
    e.hrco_email_raw,
    e.row_final_hrco_id,
    e.row_needs_hrco,
    e.resolved_store_id,
    e.is_new_store,
    e.is_existing_emp,
    e.is_roving,
    e.roving_store_count,
    e.employment_type,
    e.required_hc_raw,
    e.with_penalty_raw,
    e.validation_errors,
    e.validation_flags,
    e.is_dup_pair,
    CASE
      WHEN jsonb_array_length(e.validation_errors) > 0 THEN 'blocked'
      WHEN e.is_dup_pair THEN 'skipped'
      WHEN jsonb_array_length(e.validation_flags) > 0 THEN 'flagged'
      ELSE 'valid'
    END AS validation_status,
    e.suffix_val AS suffix
  FROM evaluated e;
END;
$func$;

REVOKE ALL ON FUNCTION public._evaluate_plantilla_import_rows(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._evaluate_plantilla_import_rows(uuid, uuid, jsonb) TO authenticated, service_role;

-- 5. Surgical patch: public.validate_plantilla_baseline_import (base: 20262606000085)
CREATE OR REPLACE FUNCTION public.validate_plantilla_baseline_import(
  p_file_name   text,
  p_group_id    uuid,
  p_account_id  uuid,
  p_rows        jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $func$
DECLARE
  v_role         text := public.get_my_role();
  v_acct_group   uuid;
  v_acct_name    text;
  v_acct_hrco_id uuid;

  v_total      int := 0;
  v_valid      int := 0;
  v_flagged    int := 0;
  v_skipped    int := 0;
  v_blocked    int := 0;
  v_roving     int := 0;
  v_new_stores int := 0;
  v_ex_stores  int := 0;
  v_xacct      int := 0;
  v_xgroup     int := 0;

  v_summary    jsonb;
  v_rows_json  jsonb;
BEGIN
  -- RBAC & Governance check (must match submit gate exactly)
  IF NOT (
    public.fn_can_upload_plantilla_import()
    OR public.i_have_full_access()
    OR public.fn_is_admin()
    OR lower(COALESCE(v_role, '')) IN ('om', 'operations manager', 'hrco', 'hr coordinator')
  ) THEN
    RAISE EXCEPTION 'forbidden: caller lacks permission to import plantilla' USING ERRCODE = '42501';
  END IF;
  PERFORM public.fn_assert_governance_enabled('import_plantilla');
  PERFORM public.fn_assert_freeze_inactive('audit_freeze');

  -- Input checks
  IF p_file_name IS NULL OR length(trim(p_file_name)) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: file_name required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows must be a jsonb array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows is empty' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'INVALID_INPUT: max 5000 rows per batch' USING ERRCODE = '22023';
  END IF;

  -- Scope check
  SELECT group_id, account_name, hrco_user_id
    INTO v_acct_group, v_acct_name, v_acct_hrco_id
    FROM public.accounts WHERE id = p_account_id;
  IF v_acct_group IS NULL THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: %', p_account_id USING ERRCODE = '23503';
  END IF;
  IF v_acct_group <> p_group_id THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: account % does not belong to group %', p_account_id, p_group_id USING ERRCODE = '23503';
  END IF;
  IF NOT public.i_have_full_access() AND NOT (p_account_id = ANY (public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: target account is outside caller scope' USING ERRCODE = '42501';
  END IF;

  -- Evaluate rows through single source of truth helper
  SELECT
    count(*)::int,
    count(*) FILTER (WHERE e.validation_status = 'valid')::int,
    count(*) FILTER (WHERE e.validation_status = 'flagged')::int,
    count(*) FILTER (WHERE e.validation_status = 'skipped')::int,
    count(*) FILTER (WHERE e.validation_status = 'blocked')::int,
    count(*) FILTER (WHERE e.is_roving = true)::int,
    count(*) FILTER (WHERE e.vcode IS NOT NULL AND e.validation_status <> 'blocked' AND e.is_new_store = true)::int,
    count(*) FILTER (WHERE e.vcode IS NOT NULL AND e.validation_status <> 'blocked' AND e.is_new_store = false)::int,
    count(*) FILTER (WHERE e.validation_errors @> '[{"field":"VCODE","msg":"cross-account: store VCODE belongs to a different account in DB"}]'::jsonb OR e.validation_errors @> '[{"field":"EMPLOYEE_NO","msg":"cross-account: employee exists in active plantilla under a different account"}]'::jsonb)::int,
    count(*) FILTER (WHERE e.validation_errors @> '[{"field":"VCODE","msg":"cross-group: store VCODE belongs to a different group in DB"}]'::jsonb)::int,
    COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'row_number', e.row_num,
          'vcode', e.vcode,
          'store_name', e.final_store_name,
          'mother_account', e.mother_acct,
          'area_province', e.prov,
          'area_city', e.city,
          'position', e."position",
          'employment_type', e.employment_type,
          'required_hc', e.required_hc_raw,
          'employee_no', e.emp_no,
          'last_name', e.last_name,
          'first_name', e.first_name,
          'middle_name', e.middle_name,
          'suffix', e.suffix,
          'date_hired', e.date_hired,
          'is_roving', e.is_roving,
          'roving_store_count', e.roving_store_count,
          'is_new_store', e.is_new_store,
          'needs_hrco', e.row_needs_hrco,
          'resolved_hrco_user_id', e.row_final_hrco_id,
          'hrco_email_raw', e.hrco_email_raw,
          'validation_status', e.validation_status,
          'validation_errors', e.validation_errors,
          'validation_flags', e.validation_flags
        ) ORDER BY e.row_num
      ),
      '[]'::jsonb
    )
  INTO
    v_total, v_valid, v_flagged, v_skipped, v_blocked,
    v_roving, v_new_stores, v_ex_stores, v_xacct, v_xgroup,
    v_rows_json
  FROM public._evaluate_plantilla_import_rows(p_group_id, p_account_id, p_rows) e;

  v_summary := jsonb_build_object(
    'total_rows', v_total,
    'valid_rows', v_valid,
    'flagged_rows', v_flagged,
    'skipped_rows', v_skipped,
    'blocked_rows', v_blocked,
    'roving_detected', v_roving,
    'new_stores_count', v_new_stores,
    'existing_stores_count', v_ex_stores,
    'cross_account_conflicts', v_xacct,
    'cross_group_conflicts', v_xgroup
  );

  RETURN jsonb_build_object(
    'status', CASE WHEN v_blocked > 0 THEN 'blocked' ELSE 'valid' END,
    'total_rows', v_total,
    'valid_rows', v_valid,
    'flagged_rows', v_flagged,
    'skipped_rows', v_skipped,
    'blocked_rows', v_blocked,
    'error_summary', v_summary,
    'rows', v_rows_json
  );
END;
$func$;

REVOKE ALL ON FUNCTION public.validate_plantilla_baseline_import(text, uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.validate_plantilla_baseline_import(text, uuid, uuid, jsonb) TO authenticated, service_role;

-- 6. Surgical patch: public.submit_plantilla_baseline_import (base: 20262606000085)
CREATE OR REPLACE FUNCTION public.submit_plantilla_baseline_import(
  p_file_name   text,
  p_group_id    uuid,
  p_account_id  uuid,
  p_rows        jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $func$
DECLARE
  v_uid              uuid := auth.uid();
  v_role             text := public.get_my_role();
  v_acct_group       uuid;
  v_acct_name        text;
  v_acct_hrco_id     uuid;
  v_batch_id         uuid;

  v_total      int := 0;
  v_valid      int := 0;
  v_flagged    int := 0;
  v_skipped    int := 0;
  v_blocked    int := 0;
  v_roving     int := 0;
  v_new_stores int := 0;
  v_ex_stores  int := 0;
  v_xacct      int := 0;
  v_xgroup     int := 0;

  v_summary jsonb;
  v_final   text;
BEGIN
  -- RBAC & Governance
  IF NOT (
    public.fn_can_upload_plantilla_import()
    OR public.i_have_full_access()
    OR public.fn_is_admin()
    OR lower(COALESCE(v_role, '')) IN ('om', 'operations manager', 'hrco', 'hr coordinator')
  ) THEN
    RAISE EXCEPTION 'forbidden: caller lacks permission to import plantilla' USING ERRCODE = '42501';
  END IF;
  PERFORM public.fn_assert_governance_enabled('import_plantilla');
  PERFORM public.fn_assert_freeze_inactive('audit_freeze');

  -- Input checks
  IF p_file_name IS NULL OR length(trim(p_file_name)) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: file_name required' USING ERRCODE = '22023';
  END IF;
  IF jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows must be a jsonb array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) = 0 THEN
    RAISE EXCEPTION 'INVALID_INPUT: p_rows is empty' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_rows) > 5000 THEN
    RAISE EXCEPTION 'INVALID_INPUT: max 5000 rows per batch' USING ERRCODE = '22023';
  END IF;

  -- Scope check
  SELECT group_id, account_name, hrco_user_id
    INTO v_acct_group, v_acct_name, v_acct_hrco_id
    FROM public.accounts WHERE id = p_account_id;
  IF v_acct_group IS NULL THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: %', p_account_id USING ERRCODE = '23503';
  END IF;
  IF v_acct_group <> p_group_id THEN
    RAISE EXCEPTION 'INVALID_ACCOUNT: account % does not belong to group %', p_account_id, p_group_id USING ERRCODE = '23503';
  END IF;
  IF NOT public.i_have_full_access() AND NOT (p_account_id = ANY (public.get_my_allowed_account_ids())) THEN
    RAISE EXCEPTION 'forbidden: target account is outside caller scope' USING ERRCODE = '42501';
  END IF;

  -- Seed any unseeded mother accounts from the batch
  INSERT INTO public.mother_account_configs (mother_account, with_penalty)
  SELECT DISTINCT
    upper(trim(r->>'MOTHER_ACCOUNT')),
    (lower(COALESCE(r->>'WITH_PENALTY','')) IN ('yes','y','true','1'))
  FROM jsonb_array_elements(p_rows) AS r
  WHERE NULLIF(trim(r->>'MOTHER_ACCOUNT'), '') IS NOT NULL
  ON CONFLICT (mother_account) DO NOTHING;

  -- Create batch in draft state
  INSERT INTO public.plantilla_import_batches (
    file_name, uploaded_by, uploaded_role,
    selected_group_id, selected_account_id, status
  ) VALUES (
    p_file_name, v_uid, v_role, p_group_id, p_account_id, 'draft_uploaded'
  ) RETURNING id INTO v_batch_id;

  -- Insert evaluated rows using shared helper
  INSERT INTO public.plantilla_import_rows (
    batch_id, row_number, raw_data,
    vcode, store_name, mother_account, area_province, area_city, position,
    employment_type, required_hc_raw, with_penalty_raw,
    employee_no, last_name, first_name, middle_name, suffix, date_hired_raw,
    civil_status, rate_raw, birthdate_raw, contact_raw, address_raw,
    schedule_days, schedule_time, dayoff_raw, coordinator_raw, hrco_email_raw,
    resolved_hrco_user_id, needs_hrco,
    resolved_store_id, resolved_account_id, resolved_group_id,
    validation_status, validation_errors, validation_flags,
    is_roving, roving_store_count, is_new_store, is_existing_employee
  )
  SELECT
    v_batch_id,
    e.row_num,
    e.raw_row,
    e.vcode,
    e.final_store_name,
    e.mother_acct,
    e.prov,
    e.city,
    e."position",
    e.employment_type,
    e.required_hc_raw,
    e.with_penalty_raw,
    e.emp_no,
    e.last_name,
    e.first_name,
    e.middle_name,
    e.suffix,
    e.date_hired,
    e.civil_status,
    e.rate_raw,
    e.birthdate_raw,
    e.contact_raw,
    e.address_raw,
    e.sched_days_raw,
    e.sched_time_raw,
    e.dayoff_raw,
    e.coord_raw,
    e.hrco_email_raw,
    e.row_final_hrco_id,
    e.row_needs_hrco,
    e.resolved_store_id,
    p_account_id,
    p_group_id,
    e.validation_status,
    e.validation_errors,
    e.validation_flags,
    e.is_roving,
    e.roving_store_count,
    e.is_new_store,
    e.is_existing_emp
  FROM public._evaluate_plantilla_import_rows(p_group_id, p_account_id, p_rows) e;

  -- Aggregate batch summary
  SELECT
    count(*)::int,
    count(*) FILTER (WHERE validation_status = 'valid')::int,
    count(*) FILTER (WHERE validation_status = 'flagged')::int,
    count(*) FILTER (WHERE validation_status = 'skipped')::int,
    count(*) FILTER (WHERE validation_status = 'blocked')::int,
    count(*) FILTER (WHERE is_roving = true)::int,
    count(*) FILTER (WHERE vcode IS NOT NULL AND validation_status <> 'blocked' AND is_new_store = true)::int,
    count(*) FILTER (WHERE vcode IS NOT NULL AND validation_status <> 'blocked' AND is_new_store = false)::int,
    count(*) FILTER (WHERE validation_errors @> '[{"field":"VCODE","msg":"cross-account: store VCODE belongs to a different account in DB"}]'::jsonb OR validation_errors @> '[{"field":"EMPLOYEE_NO","msg":"cross-account: employee exists in active plantilla under a different account"}]'::jsonb)::int,
    count(*) FILTER (WHERE validation_errors @> '[{"field":"VCODE","msg":"cross-group: store VCODE belongs to a different group in DB"}]'::jsonb)::int
  INTO
    v_total, v_valid, v_flagged, v_skipped, v_blocked,
    v_roving, v_new_stores, v_ex_stores, v_xacct, v_xgroup
  FROM public.plantilla_import_rows
  WHERE batch_id = v_batch_id;

  -- Hard blocking guard: server refuses any batch with blocked rows
  IF v_blocked > 0 THEN
    RAISE EXCEPTION 'BATCH_BLOCKED: import contains % blocked row(s). Review and resolve all errors before submitting.', v_blocked
      USING ERRCODE = '22000';
  END IF;

  v_summary := jsonb_build_object(
    'total_rows', v_total,
    'valid_rows', v_valid,
    'flagged_rows', v_flagged,
    'skipped_rows', v_skipped,
    'blocked_rows', v_blocked,
    'roving_detected', v_roving,
    'new_stores_count', v_new_stores,
    'existing_stores_count', v_ex_stores,
    'cross_account_conflicts', v_xacct,
    'cross_group_conflicts', v_xgroup
  );

  v_final := 'pending_approval';

  UPDATE public.plantilla_import_batches
     SET status = v_final,
         total_rows = v_total,
         valid_rows = v_valid,
         flagged_rows = v_flagged,
         skipped_rows = v_skipped,
         blocked_rows = v_blocked,
         roving_detected = v_roving,
         new_stores_count = v_new_stores,
         existing_stores_count = v_ex_stores,
         cross_account_conflicts = v_xacct,
         cross_group_conflicts = v_xgroup,
         error_summary = v_summary,
         updated_at = now()
   WHERE id = v_batch_id;

  RETURN jsonb_build_object(
    'batch_id', v_batch_id,
    'status', v_final,
    'total_rows', v_total,
    'valid_rows', v_valid,
    'flagged_rows', v_flagged,
    'skipped_rows', v_skipped,
    'blocked_rows', v_blocked,
    'error_summary', v_summary
  );
END;
$func$;

REVOKE ALL ON FUNCTION public.submit_plantilla_baseline_import(text, uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_plantilla_baseline_import(text, uuid, uuid, jsonb) TO authenticated, service_role;

-- 7. Surgical patch: public.approve_plantilla_import_batch (base: 20262701000044)
CREATE OR REPLACE FUNCTION public.approve_plantilla_import_batch(p_batch_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '60s'
AS $function$
DECLARE
  v_uid            uuid := auth.uid();
  v_actor          uuid := public.get_current_profile_id();
  v_user_name      text;
  v_batch          public.plantilla_import_batches%ROWTYPE;
  v_acct_name      text;
  v_acct_hrco_id   uuid;
  v_acct_hrco_name text;

  -- Phase A locals
  v_srow               record;
  v_existing_store_id  uuid;
  v_new_store_id       uuid;
  v_old_store_snap     jsonb;
  v_pen_bool           boolean;
  v_stores_done        int := 0;

  -- Phase B locals
  v_vrow           record;
  v_emp_rec        record;
  v_store_rec      record;
  v_plantilla_id   uuid;
  v_primary_store_id uuid;
  v_parsed_rate    numeric;
  v_parsed_date_hired date;
  v_parsed_birthdate  date;
  v_norm_civil_status text;
  v_norm_suffix    text;
  v_store_cnt      int;
  v_filled         numeric(8,4);
  v_emp_name       text;
  v_old_plant_snap jsonb;
  v_old_slot_snap  jsonb;
  v_new_alloc_id   uuid;
  v_employees_done int := 0;
  v_alloc_done     int := 0;
  v_vacant_slots   int := 0;

  -- Target linkage locals
  v_store_acct_id     uuid;
  v_store_grp_id      uuid;
  v_target_account_id uuid;
  v_target_group_id   uuid;
  v_target_acct_name  text;

  -- HRCO resolution locals
  v_final_hrco_id   uuid;
  v_final_hrco_name text;
  v_needs_hrco      boolean;

  -- Slot claiming & assignment locals
  v_target_slot_id uuid;
  v_next_ordinal   int;
  v_batch_created_slot_ids uuid[] := '{}'::uuid[];

  -- Coverage group auto-provisioning locals (ADR-002 Invariants 3 & 4)
  v_cov_group_id    uuid;
  v_cov_cgcode      text;
  v_cov_slot_id     uuid;
  v_cov_slot_ord    int;
  v_cov_pos_id      uuid;
  v_cov_anchor_id   uuid;
  v_cov_store_ids   uuid[];
  v_cov_s_id        uuid;

  -- Commit counts & pre-commit guards
  v_blocked_cnt int := 0;
  v_committable int := 0;
  v_approved_timestamp timestamptz;

  -- Error handling
  v_err_state text;
  v_err_msg   text;
  v_err_out   text;
BEGIN
  IF NOT public.fn_can_approve_plantilla_import() THEN
    RAISE EXCEPTION 'forbidden: Head Admin or Super Admin required' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_batch
    FROM public.plantilla_import_batches WHERE id = p_batch_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'BATCH_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;
  IF v_batch.status NOT IN ('pending_approval', 'commit_failed') THEN
    RAISE EXCEPTION 'INVALID_STATE: only pending_approval or commit_failed can be approved (current=%)', v_batch.status USING ERRCODE = '22023';
  END IF;

  SELECT full_name INTO v_user_name FROM public.users_profile WHERE id = v_actor;
  SELECT account_name, hrco_user_id INTO v_acct_name, v_acct_hrco_id
    FROM public.accounts WHERE id = v_batch.selected_account_id;

  IF v_acct_hrco_id IS NOT NULL THEN
    SELECT full_name INTO v_acct_hrco_name
      FROM public.users_profile
     WHERE id = v_acct_hrco_id;
  END IF;

  -- Pre-commit guard 1: Block approval strictly if there are hard-blocked rows
  SELECT count(*) INTO v_blocked_cnt
    FROM public.plantilla_import_rows
   WHERE batch_id = p_batch_id
     AND validation_status = 'blocked';

  IF v_blocked_cnt > 0 THEN
    RAISE EXCEPTION 'Cannot approve batch: % blocked rows must be resolved or removed first', v_blocked_cnt USING ERRCODE = '22023';
  END IF;

  -- Pre-commit guard 2: Committable includes valid and flagged rows with vcode
  SELECT count(*) INTO v_committable
    FROM public.plantilla_import_rows
   WHERE batch_id = p_batch_id
     AND validation_status IN ('valid', 'flagged')
     AND vcode IS NOT NULL;

  IF v_committable = 0 THEN
    RAISE EXCEPTION 'COMMIT_EMPTY: no committable rows in batch' USING ERRCODE = '22023';
  END IF;

  BEGIN
    -- ========================================================================
    -- Phase A: Store upsert for all committable rows (valid + flagged)
    -- ========================================================================
    FOR v_srow IN
      SELECT DISTINCT ON (vcode)
             vcode, store_name, mother_account, area_province, area_city,
             employment_type, with_penalty_raw, schedule_days, schedule_time,
             row_number, id AS row_id
        FROM public.plantilla_import_rows
       WHERE batch_id = p_batch_id
         AND validation_status IN ('valid', 'flagged')
         AND vcode IS NOT NULL
       ORDER BY vcode, row_number
    LOOP
      v_pen_bool := (lower(COALESCE(v_srow.with_penalty_raw,'')) IN ('yes','y','true','1'));

      SELECT to_jsonb(s.*) INTO v_old_store_snap
        FROM public.stores s
       WHERE upper(s.vcode) = upper(v_srow.vcode)
         AND (s.status = 'active' OR (s.account_id = v_batch.selected_account_id AND s.status = 'archived'))
       ORDER BY CASE WHEN s.status = 'active' THEN 1 ELSE 2 END, s.created_at LIMIT 1;

      IF v_old_store_snap IS NULL THEN
        INSERT INTO public.stores (
          vcode, store_name, mother_account, area_province, province, area_city,
          employment_type, with_penalty, schedule_days, schedule_time,
          group_id, account_id, status, hrco_user_id,
          created_by, updated_by, approved_by, approved_at, source_import_id
        ) VALUES (
          v_srow.vcode, v_srow.store_name, v_srow.mother_account,
          v_srow.area_province, v_srow.area_province, v_srow.area_city,
          COALESCE(v_srow.employment_type, 'stationary'), v_pen_bool, v_srow.schedule_days, v_srow.schedule_time,
          v_batch.selected_group_id, v_batch.selected_account_id, 'active', v_acct_hrco_id,
          v_uid, v_uid, v_uid, now(), p_batch_id
        ) RETURNING id INTO v_new_store_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, v_srow.row_id, 'store', v_new_store_id, 'insert', NULL, v_uid);
      ELSE
        v_existing_store_id := (v_old_store_snap->>'id')::uuid;

        UPDATE public.stores
           SET store_name       = v_srow.store_name,
               mother_account   = COALESCE(v_srow.mother_account, mother_account),
               area_province    = COALESCE(v_srow.area_province, area_province),
               province         = COALESCE(v_srow.area_province, province),
               area_city        = COALESCE(v_srow.area_city, area_city),
               employment_type  = COALESCE(v_srow.employment_type, employment_type),
               with_penalty     = COALESCE(v_pen_bool, with_penalty),
               schedule_days    = COALESCE(v_srow.schedule_days, schedule_days),
               schedule_time    = COALESCE(v_srow.schedule_time, schedule_time),
               account_id       = COALESCE(stores.account_id, v_batch.selected_account_id),
               group_id         = COALESCE(stores.group_id, v_batch.selected_group_id),
               hrco_user_id     = COALESCE(v_acct_hrco_id, hrco_user_id),
               status           = 'active',
               is_active        = true,
               is_archived      = false,
               archived_at      = NULL,
               updated_at       = now(),
               updated_by       = v_uid,
               approved_by      = v_uid,
               approved_at      = now(),
               source_import_id = p_batch_id
         WHERE id = v_existing_store_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, v_srow.row_id, 'store', v_existing_store_id, 'update', v_old_store_snap, v_uid);
      END IF;

      v_stores_done := v_stores_done + 1;
    END LOOP;

    -- ========================================================================
    -- Phase B1: Vacant Store Slot Creation (committable rows where employee_no IS NULL)
    -- ========================================================================
    FOR v_vrow IN
      SELECT vcode, store_name, position, area_province, area_city, id AS row_id
        FROM public.plantilla_import_rows pir
       WHERE pir.batch_id = p_batch_id
         AND pir.validation_status IN ('valid', 'flagged')
         AND pir.employee_no IS NULL
         AND pir.vcode IS NOT NULL
       ORDER BY pir.vcode, pir.row_number
    LOOP
      v_new_store_id := NULL;
      v_store_acct_id := NULL;
      v_store_grp_id := NULL;

      SELECT id, account_id, group_id
        INTO v_new_store_id, v_store_acct_id, v_store_grp_id
        FROM public.stores
       WHERE upper(vcode) = upper(v_vrow.vcode) AND status = 'active'
       ORDER BY created_at LIMIT 1;

      v_target_account_id := COALESCE(v_batch.selected_account_id, v_store_acct_id);
      v_target_group_id   := COALESCE(v_batch.selected_group_id, v_store_grp_id);

      IF v_target_account_id IS NOT NULL AND (v_acct_name IS NULL OR v_acct_name = 'Unknown Account') THEN
        SELECT account_name INTO v_target_acct_name FROM public.accounts WHERE id = v_target_account_id;
      ELSE
        v_target_acct_name := v_acct_name;
      END IF;

      -- Calculate next available ordinal for this store
      SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
        FROM public.plantilla_slots
       WHERE store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_vrow.vcode));

      INSERT INTO public.plantilla_slots (
        store_id, account_id, group_id,
        position, employment_type, is_roving,
        slot_status, slot_ordinal, legacy_vcode,
        current_occupant_plantilla_id,
        created_at, updated_at, created_by, updated_by
      ) VALUES (
        v_new_store_id, v_target_account_id, v_target_group_id,
        COALESCE(v_vrow.position, 'Merchandiser'), 'stationary', false,
        'open', v_next_ordinal::smallint, v_vrow.vcode, NULL,
        now(), now(), v_actor, v_actor
      ) RETURNING id INTO v_target_slot_id;

      v_batch_created_slot_ids := array_append(v_batch_created_slot_ids, v_target_slot_id);

      -- Sync vacancies record for shadow view
      INSERT INTO public.vacancies (
        vcode, account, position, store_name, area_city, province, area_name,
        required_headcount, status, store_id, account_id, group_id,
        hrco_user_id, hrco_name,
        created_at, updated_at, created_by
      ) VALUES (
        v_vrow.vcode,
        COALESCE(v_target_acct_name, v_acct_name, 'Unknown Account'),
        COALESCE(v_vrow.position, 'Merchandiser'),
        v_vrow.store_name,
        v_vrow.area_city,
        v_vrow.area_province,
        v_vrow.area_province || ' - ' || v_vrow.area_city,
        1, 'Open', v_new_store_id, v_target_account_id, v_target_group_id,
        v_acct_hrco_id, v_acct_hrco_name,
        now(), now(), v_actor
      ) ON CONFLICT (vcode) DO UPDATE
      SET status = 'Open',
          account = CASE
            WHEN EXCLUDED.account IS NOT NULL AND EXCLUDED.account <> 'Unknown Account' THEN EXCLUDED.account
            ELSE COALESCE(NULLIF(vacancies.account, 'Unknown Account'), EXCLUDED.account)
          END,
          position = EXCLUDED.position,
          store_name = EXCLUDED.store_name,
          area_city = EXCLUDED.area_city,
          province = EXCLUDED.province,
          area_name = EXCLUDED.area_name,
          store_id = COALESCE(EXCLUDED.store_id, vacancies.store_id),
          account_id = COALESCE(EXCLUDED.account_id, vacancies.account_id),
          group_id = COALESCE(EXCLUDED.group_id, vacancies.group_id),
          required_headcount = GREATEST(vacancies.required_headcount, 1),
          hrco_user_id = COALESCE(EXCLUDED.hrco_user_id, vacancies.hrco_user_id),
          hrco_name = COALESCE(EXCLUDED.hrco_name, vacancies.hrco_name),
          deleted_at = NULL,
          is_archived = false,
          updated_at = now();

      INSERT INTO public.slot_history (
        slot_id, account_id, action_type, old_value, new_value,
        reason_code, performed_by, remarks, created_at
      ) VALUES (
        v_target_slot_id, v_target_account_id, 'created',
        NULL, 'open',
        CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_VACANT_SLOT') THEN 'IMPORT_VACANT_SLOT' ELSE NULL END,
        v_actor,
        format('Vacant slot created by baseline import batch %s', p_batch_id), now()
      );

      INSERT INTO public.plantilla_import_commit_snapshots
        (batch_id, import_row_id, entity_type, entity_id, action, previous_snapshot, committed_by)
      VALUES (p_batch_id, v_vrow.row_id, 'slot', v_target_slot_id, 'insert', NULL, v_uid);

      v_vacant_slots := v_vacant_slots + 1;
    END LOOP;

    -- ========================================================================
    -- Phase B2: Assigned Employee Upsert & Slot Provisioning (valid + flagged)
    -- Enforces LAST-ROW-WINS persistence for coalesced demographic, compensation & rest-day fields
    -- Enforces ADR-002 Invariants 3 & 4: Universal Automatic Coverage Group Provisioning
    -- ========================================================================
    FOR v_emp_rec IN
      SELECT
        employee_no,
        count(DISTINCT vcode)                                                       AS store_count,
        (array_agg(last_name   ORDER BY row_number DESC))[1]                        AS last_name,
        (array_agg(first_name  ORDER BY row_number DESC))[1]                        AS first_name,
        (array_agg(middle_name ORDER BY row_number DESC))[1]                        AS middle_name,
        (array_agg(suffix      ORDER BY row_number DESC) FILTER (WHERE suffix IS NOT NULL))[1] AS suffix,
        (array_agg(position    ORDER BY row_number DESC) FILTER (WHERE position IS NOT NULL))[1] AS position,
        (array_agg(vcode       ORDER BY row_number) FILTER (WHERE vcode IS NOT NULL))[1] AS primary_vcode,
        (array_agg(store_name  ORDER BY row_number) FILTER (WHERE store_name IS NOT NULL))[1] AS primary_store_name,
        (array_agg(mother_account ORDER BY row_number) FILTER (WHERE mother_account IS NOT NULL))[1] AS mother_account,
        (array_agg(area_province ORDER BY row_number) FILTER (WHERE area_province IS NOT NULL))[1] AS area_province,
        (array_agg(area_city ORDER BY row_number) FILTER (WHERE area_city IS NOT NULL))[1] AS area_city,
        (array_agg(civil_status ORDER BY row_number DESC) FILTER (WHERE civil_status IS NOT NULL))[1] AS civil_status,
        (array_agg(rate_raw ORDER BY row_number DESC) FILTER (WHERE rate_raw IS NOT NULL))[1] AS rate_raw,
        (array_agg(birthdate_raw ORDER BY row_number DESC) FILTER (WHERE birthdate_raw IS NOT NULL))[1] AS birthdate_raw,
        (array_agg(date_hired_raw ORDER BY row_number DESC) FILTER (WHERE date_hired_raw IS NOT NULL))[1] AS date_hired_raw,
        (array_agg(contact_raw ORDER BY row_number DESC) FILTER (WHERE contact_raw IS NOT NULL))[1] AS contact_raw,
        (array_agg(address_raw ORDER BY row_number DESC) FILTER (WHERE address_raw IS NOT NULL))[1] AS address_raw,
        (array_agg(schedule_days ORDER BY row_number DESC) FILTER (WHERE schedule_days IS NOT NULL))[1] AS schedule_days,
        (array_agg(schedule_time ORDER BY row_number DESC) FILTER (WHERE schedule_time IS NOT NULL))[1] AS schedule_time,
        (array_agg(dayoff_raw ORDER BY row_number DESC) FILTER (WHERE dayoff_raw IS NOT NULL))[1] AS dayoff_raw,
        (array_agg(coordinator_raw ORDER BY row_number DESC) FILTER (WHERE coordinator_raw IS NOT NULL))[1] AS coordinator_raw,
        bool_or(needs_hrco) AS needs_hrco_agg,
        (array_agg(resolved_hrco_user_id ORDER BY row_number DESC) FILTER (WHERE resolved_hrco_user_id IS NOT NULL))[1] AS hrco_id
        FROM public.plantilla_import_rows
       WHERE batch_id = p_batch_id
         AND validation_status IN ('valid', 'flagged')
         AND employee_no IS NOT NULL
       GROUP BY employee_no
    LOOP
      v_employees_done := v_employees_done + 1;
      v_store_cnt := v_emp_rec.store_count;
      v_filled    := round(1.0 / GREATEST(v_store_cnt, 1), 4);
      v_norm_suffix := public.fn_normalize_name_suffix(v_emp_rec.suffix);
      v_emp_name  := v_emp_rec.last_name || ', ' || v_emp_rec.first_name
                     || COALESCE(' ' || NULLIF(trim(v_emp_rec.middle_name), ''), '')
                     || COALESCE(' ' || v_norm_suffix, '');

      -- Resolve Primary Store ID
      v_primary_store_id := NULL;
      IF v_emp_rec.primary_vcode IS NOT NULL THEN
        SELECT id INTO v_primary_store_id
          FROM public.stores
         WHERE upper(vcode) = upper(v_emp_rec.primary_vcode) AND status = 'active'
         ORDER BY created_at LIMIT 1;
      END IF;

      -- Parse numeric rate and dates
      v_parsed_rate := public.safe_parse_numeric(v_emp_rec.rate_raw);
      v_parsed_date_hired := public.safe_parse_date(v_emp_rec.date_hired_raw);
      v_parsed_birthdate := public.safe_parse_date(v_emp_rec.birthdate_raw);
      v_norm_civil_status := CASE
        WHEN v_emp_rec.civil_status IS NULL THEN NULL
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'single' THEN 'Single'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'married' THEN 'Married'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) IN ('widowed', 'widow', 'widower') THEN 'Widowed'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'separated' THEN 'Separated'
        WHEN LOWER(TRIM(v_emp_rec.civil_status)) = 'divorced' THEN 'Divorced'
        ELSE NULL
      END;

      -- HRCO resolution: row-level first, then Account assigned HRCO fallback
      v_final_hrco_id := COALESCE(v_emp_rec.hrco_id, v_acct_hrco_id);
      IF v_final_hrco_id IS NOT NULL THEN
        IF v_final_hrco_id = v_acct_hrco_id AND v_acct_hrco_name IS NOT NULL THEN
          v_final_hrco_name := v_acct_hrco_name;
        ELSE
          SELECT full_name INTO v_final_hrco_name
            FROM public.users_profile
           WHERE id = v_final_hrco_id;
        END IF;
        v_needs_hrco := false;
      ELSE
        v_final_hrco_name := NULL;
        v_needs_hrco := true;
      END IF;

      -- Plantilla lookup (active employees only; rolled-back inactive rows are NOT reused as update targets)
      v_plantilla_id := NULL;
      SELECT id INTO v_plantilla_id
        FROM public.plantilla
       WHERE employee_no = v_emp_rec.employee_no
         AND is_deleted = false
         AND status IN ('Active','For Deactivation','On Leave','Pending Deactivation','Floating')
       LIMIT 1;

      SELECT to_jsonb(p.*) INTO v_old_plant_snap
        FROM public.plantilla p WHERE id = v_plantilla_id;

      IF v_plantilla_id IS NULL THEN
        -- Insert new plantilla record with all inherited fields
        INSERT INTO public.plantilla (
          employee_name, employee_no, emploc_no, account, status,
          account_id, last_name, first_name, middle_name, suffix,
          mother_account, position, deployment_type,
          store_id, store_name, vcode,
          area, area_name_snapshot,
          civil_status, rate, daily_rate, birthdate, date_of_birth, date_hired,
          contact_no, address,
          schedule, schedule_days, schedule_time, dayoff, coordinator,
          hrco_user_id_snapshot, hrco_name, needs_hrco,
          source_baseline_import_batch_id, created_by, moved_by_user_id
        ) VALUES (
          v_emp_name, v_emp_rec.employee_no, v_emp_rec.employee_no, v_acct_name, 'Active',
          v_batch.selected_account_id, v_emp_rec.last_name, v_emp_rec.first_name, v_emp_rec.middle_name, v_norm_suffix,
          v_emp_rec.mother_account, v_emp_rec.position,
          CASE WHEN v_store_cnt > 1 THEN 'Roving' ELSE 'Stationary' END,
          v_primary_store_id, v_emp_rec.primary_store_name, v_emp_rec.primary_vcode,
          COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
          COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
          v_norm_civil_status,
          v_parsed_rate,
          v_parsed_rate,
          v_parsed_birthdate,
          v_parsed_birthdate,
          v_parsed_date_hired,
          v_emp_rec.contact_raw, v_emp_rec.address_raw,
          v_emp_rec.schedule_days, v_emp_rec.schedule_days, v_emp_rec.schedule_time,
          v_emp_rec.dayoff_raw, v_emp_rec.coordinator_raw,
          v_final_hrco_id, v_final_hrco_name, v_needs_hrco,
          p_batch_id, v_actor, v_actor
        ) RETURNING id INTO v_plantilla_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'plantilla', v_plantilla_id, 'insert', NULL, v_uid);
      ELSE
        -- Update existing plantilla record with inherited fields (last-row-wins)
        UPDATE public.plantilla
           SET employee_name      = v_emp_name,
               last_name          = v_emp_rec.last_name,
               first_name         = v_emp_rec.first_name,
               middle_name        = v_emp_rec.middle_name,
               suffix             = COALESCE(v_norm_suffix, suffix),
               mother_account     = COALESCE(v_emp_rec.mother_account, mother_account),
               position           = COALESCE(v_emp_rec.position, position),
               deployment_type    = CASE WHEN v_store_cnt > 1 THEN 'Roving' ELSE 'Stationary' END,
               store_id           = COALESCE(v_primary_store_id, store_id),
               store_name         = COALESCE(v_emp_rec.primary_store_name, store_name),
               vcode              = COALESCE(v_emp_rec.primary_vcode, vcode),
               rate               = COALESCE(v_parsed_rate, rate),
               daily_rate         = COALESCE(v_parsed_rate, daily_rate),
               date_hired         = COALESCE(v_parsed_date_hired, date_hired),
               address            = COALESCE(v_emp_rec.address_raw, address),
               contact_no         = COALESCE(v_emp_rec.contact_raw, contact_no),
               birthdate          = COALESCE(v_parsed_birthdate, birthdate),
               date_of_birth      = COALESCE(v_parsed_birthdate, date_of_birth),
               civil_status       = COALESCE(v_norm_civil_status, civil_status),
               schedule_days      = COALESCE(v_emp_rec.schedule_days, schedule_days),
               schedule_time      = COALESCE(v_emp_rec.schedule_time, schedule_time),
               dayoff             = COALESCE(v_emp_rec.dayoff_raw, dayoff),
               coordinator        = COALESCE(v_emp_rec.coordinator_raw, coordinator),
               hrco_user_id_snapshot = COALESCE(v_final_hrco_id, hrco_user_id_snapshot),
               hrco_name          = COALESCE(v_final_hrco_name, hrco_name),
               needs_hrco         = CASE WHEN v_final_hrco_id IS NOT NULL THEN false ELSE COALESCE(v_emp_rec.needs_hrco_agg, needs_hrco) END,
               updated_at         = now(),
               source_baseline_import_batch_id = p_batch_id
         WHERE id = v_plantilla_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'plantilla', v_plantilla_id, 'update', v_old_plant_snap, v_uid);
      END IF;

      -- ======================================================================
      -- Coverage Group Auto-Provisioning (ADR-002 Invariants 3 & 4)
      -- ======================================================================
      v_cov_group_id := NULL;
      v_cov_slot_id  := NULL;

      IF v_store_cnt > 1 THEN
        SELECT array_agg(DISTINCT s.id ORDER BY s.id)
          INTO v_cov_store_ids
          FROM public.plantilla_import_rows pir
          JOIN public.stores s ON upper(s.vcode) = upper(pir.vcode) AND s.status = 'active'
         WHERE pir.batch_id = p_batch_id
           AND pir.employee_no = v_emp_rec.employee_no
           AND pir.validation_status IN ('valid', 'flagged')
           AND s.account_id = v_batch.selected_account_id;

        IF COALESCE(array_length(v_cov_store_ids, 1), 0) > 1 THEN
          SELECT cgs.coverage_group_id
            INTO v_cov_group_id
            FROM public.coverage_group_stores cgs
            JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
           WHERE cg.account_id = v_batch.selected_account_id
             AND cg.archived_at IS NULL
             AND lower(COALESCE(cg.status, '')) <> 'archived'
             AND cgs.archived_at IS NULL
           GROUP BY cgs.coverage_group_id
          HAVING array_agg(cgs.store_id ORDER BY cgs.store_id) = v_cov_store_ids
           LIMIT 1;

          IF v_cov_group_id IS NOT NULL THEN
            UPDATE public.coverage_groups
               SET required_headcount = GREATEST(required_headcount, (
                     SELECT count(*) FROM public.coverage_slots WHERE coverage_group_id = v_cov_group_id
                   ) + 1),
                   updated_at = now()
             WHERE id = v_cov_group_id;
          ELSE
            v_cov_cgcode   := public.fn_generate_cgcode_for_account(v_batch.selected_account_id);
            v_cov_group_id := gen_random_uuid();

            SELECT id INTO v_cov_pos_id
              FROM public.positions
             WHERE lower(position_name) = lower(v_emp_rec.position)
             LIMIT 1;

            IF v_cov_pos_id IS NULL THEN
              SELECT position_id INTO v_cov_pos_id
                FROM public.v_account_position_options
               WHERE account_id = v_batch.selected_account_id
               LIMIT 1;
            END IF;

            INSERT INTO public.coverage_groups (
              id, coverage_code, account_id, position_id, employment_type,
              required_headcount, status, area_name, created_by, created_at
            ) VALUES (
              v_cov_group_id, v_cov_cgcode, v_batch.selected_account_id, v_cov_pos_id,
              COALESCE(v_emp_rec.civil_status, 'Regular'), 1, 'open',
              COALESCE(v_emp_rec.area_city, v_emp_rec.area_province),
              v_actor, now()
            );

            v_cov_anchor_id := COALESCE(v_primary_store_id, v_cov_store_ids[1]);
            IF NOT (v_cov_anchor_id = ANY(v_cov_store_ids)) THEN
              v_cov_anchor_id := v_cov_store_ids[1];
            END IF;

            FOREACH v_cov_s_id IN ARRAY v_cov_store_ids LOOP
              INSERT INTO public.coverage_group_stores (
                coverage_group_id, store_id, is_anchor, added_by, added_at, hc_share
              ) VALUES (
                v_cov_group_id, v_cov_s_id, (v_cov_s_id = v_cov_anchor_id),
                v_actor, now(), round(1.0 / array_length(v_cov_store_ids, 1), 4)
              ) ON CONFLICT (coverage_group_id, store_id) WHERE (archived_at IS NULL)
              DO UPDATE SET hc_share = round(1.0 / array_length(v_cov_store_ids, 1), 4);
            END LOOP;
            PERFORM public.fn_recompute_cg_hc_shares(v_cov_group_id);
          END IF;

          SELECT id INTO v_cov_slot_id
            FROM public.coverage_slots
           WHERE coverage_group_id = v_cov_group_id
             AND current_occupant_plantilla_id = v_plantilla_id
           LIMIT 1;

          IF v_cov_slot_id IS NULL THEN
            SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_cov_slot_ord
              FROM public.coverage_slots
             WHERE coverage_group_id = v_cov_group_id;

            INSERT INTO public.coverage_slots (
              id, coverage_group_id, slot_ordinal, slot_status,
              current_occupant_plantilla_id, created_at, updated_at
            ) VALUES (
              gen_random_uuid(), v_cov_group_id, v_cov_slot_ord, 'active',
              v_plantilla_id, now(), now()
            ) RETURNING id INTO v_cov_slot_id;
          END IF;

          UPDATE public.plantilla
             SET coverage_group_id = v_cov_group_id,
                 coverage_slot_id  = v_cov_slot_id,
                 roving_assignment_id = NULL,
                 deployment_type   = 'Roving',
                 updated_at        = now()
           WHERE id = v_plantilla_id;
        END IF;
      END IF;

      -- Snapshot existing active allocations prior to deactivation for rollback restoration
      INSERT INTO public.plantilla_import_commit_snapshots
        (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
      SELECT
        p_batch_id, 'allocation', a.id, 'update', to_jsonb(a.*), v_uid
        FROM public.employee_store_allocations a
       WHERE a.employee_no = v_emp_rec.employee_no
         AND a.is_active
         AND a.account_id = v_batch.selected_account_id;

      -- Deactivate old allocations
      UPDATE public.employee_store_allocations
         SET is_active = false, effective_end = CURRENT_DATE
        WHERE employee_no = v_emp_rec.employee_no
          AND is_active
          AND account_id = v_batch.selected_account_id;

      -- Store allocations loop (committable valid + flagged)
      FOR v_store_rec IN
        SELECT DISTINCT ON (pir.vcode)
               pir.vcode, pir.store_name, pir.schedule_days, pir.schedule_time
          FROM public.plantilla_import_rows pir
         WHERE pir.batch_id = p_batch_id
           AND pir.employee_no = v_emp_rec.employee_no
           AND pir.validation_status IN ('valid', 'flagged')
         ORDER BY pir.vcode, pir.row_number
      LOOP
        v_new_store_id := NULL;
        v_store_acct_id := NULL;
        v_store_grp_id := NULL;

        SELECT id, account_id, group_id
          INTO v_new_store_id, v_store_acct_id, v_store_grp_id
          FROM public.stores
         WHERE upper(vcode) = upper(v_store_rec.vcode) AND status = 'active'
         ORDER BY created_at LIMIT 1;

        v_target_account_id := COALESCE(v_batch.selected_account_id, v_store_acct_id);
        v_target_group_id   := COALESCE(v_batch.selected_group_id, v_store_grp_id);

        INSERT INTO public.employee_store_allocations (
          plantilla_id, employee_no, roving_group_id,
          store_id, vcode, store_name,
          account_id, group_id,
          filled_hc, active_store_count,
          schedule_days, schedule_time,
          effective_start, is_active,
          source_import_batch_id, created_by
        ) VALUES (
          v_plantilla_id, v_emp_rec.employee_no, v_cov_group_id,
          v_new_store_id, v_store_rec.vcode, v_store_rec.store_name,
          v_target_account_id, v_target_group_id,
          v_filled, v_store_cnt,
          v_store_rec.schedule_days, v_store_rec.schedule_time,
          CURRENT_DATE, true,
          p_batch_id, v_actor
        ) RETURNING id INTO v_new_alloc_id;

        INSERT INTO public.plantilla_import_commit_snapshots
          (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
        VALUES (p_batch_id, 'allocation', v_new_alloc_id, 'insert', NULL, v_uid);

        v_alloc_done := v_alloc_done + 1;

        -- Sync active roving link in plantilla_store_links for safe view consistency
        INSERT INTO public.plantilla_store_links (
          plantilla_id, vcode, store_name, account, status, linked_at
        ) VALUES (
          v_plantilla_id, v_store_rec.vcode, v_store_rec.store_name, v_acct_name, 'Active', now()
        ) ON CONFLICT (plantilla_id, vcode) WHERE (deleted_at IS NULL)
        DO UPDATE SET
          store_name = EXCLUDED.store_name,
          account = EXCLUDED.account,
          status = 'Active';

        v_target_slot_id := NULL;

        SELECT id INTO v_target_slot_id
          FROM public.plantilla_slots
         WHERE (store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode)))
           AND current_occupant_plantilla_id = v_plantilla_id
           AND slot_status IN ('occupied', 'filled')
         LIMIT 1;

        IF v_target_slot_id IS NOT NULL THEN
          UPDATE public.plantilla_slots
             SET store_id        = COALESCE(store_id, v_new_store_id),
                 account_id      = COALESCE(account_id, v_target_account_id),
                 group_id        = COALESCE(group_id, v_target_group_id),
                 position        = COALESCE(v_emp_rec.position, position),
                 is_roving       = (v_store_cnt > 1),
                 employment_type = CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
                 updated_at      = now(),
                 updated_by      = v_actor
           WHERE id = v_target_slot_id;
        ELSE
          SELECT id INTO v_target_slot_id
            FROM public.plantilla_slots
           WHERE (store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode)))
             AND slot_status = 'open'
             AND (v_batch_created_slot_ids IS NULL OR id <> ALL(v_batch_created_slot_ids))
           ORDER BY slot_ordinal ASC
           LIMIT 1;

          IF v_target_slot_id IS NOT NULL THEN
            SELECT to_jsonb(ps.*) INTO v_old_slot_snap
              FROM public.plantilla_slots ps
             WHERE id = v_target_slot_id;

            UPDATE public.plantilla_slots
               SET slot_status = 'occupied',
                   store_id = COALESCE(store_id, v_new_store_id),
                   account_id = COALESCE(account_id, v_target_account_id),
                   group_id = COALESCE(group_id, v_target_group_id),
                   position = COALESCE(v_emp_rec.position, position),
                   is_roving = (v_store_cnt > 1),
                   employment_type = CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
                   current_occupant_plantilla_id = v_plantilla_id,
                   updated_at = now(),
                   updated_by = v_actor
             WHERE id = v_target_slot_id;

            UPDATE public.vacancies
               SET status = 'Filled',
                   updated_at = now()
             WHERE upper(vcode) = upper(v_store_rec.vcode)
               AND status = 'Open';

            INSERT INTO public.slot_history (
              slot_id, account_id, action_type, old_value, new_value,
              reason_code, performed_by, remarks, created_at
            ) VALUES (
              v_target_slot_id, v_target_account_id, 'occupied',
              'open', 'occupied',
              CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_CLAIM_VACANT') THEN 'IMPORT_CLAIM_VACANT' ELSE NULL END,
              v_actor,
              format('Claimed vacant slot for employee %s via batch %s', v_emp_rec.employee_no, p_batch_id),
              now()
            );

            INSERT INTO public.plantilla_import_commit_snapshots
              (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
            VALUES (p_batch_id, 'slot', v_target_slot_id, 'update', v_old_slot_snap, v_uid);
          ELSE
            SELECT COALESCE(MAX(slot_ordinal), 0) + 1 INTO v_next_ordinal
              FROM public.plantilla_slots
             WHERE store_id = v_new_store_id OR (store_id IS NULL AND upper(legacy_vcode) = upper(v_store_rec.vcode));

            INSERT INTO public.plantilla_slots (
              store_id, account_id, group_id,
              position, employment_type, is_roving,
              slot_status, slot_ordinal, legacy_vcode,
              current_occupant_plantilla_id,
              created_at, updated_at, created_by, updated_by
            ) VALUES (
              v_new_store_id, v_target_account_id, v_target_group_id,
              COALESCE(v_emp_rec.position, 'Unknown'),
              CASE WHEN v_store_cnt > 1 THEN 'roving' ELSE 'stationary' END,
              (v_store_cnt > 1),
              'occupied', v_next_ordinal::smallint, v_store_rec.vcode,
              v_plantilla_id,
              now(), now(), v_actor, v_actor
            ) RETURNING id INTO v_target_slot_id;

            INSERT INTO public.slot_history (
              slot_id, account_id, action_type, old_value, new_value,
              reason_code, performed_by, remarks, created_at
            ) VALUES (
              v_target_slot_id, v_target_account_id, 'occupied',
              NULL, 'occupied',
              CASE WHEN EXISTS (SELECT 1 FROM public.slot_reason_codes WHERE code = 'IMPORT_OCCUPIED') THEN 'IMPORT_OCCUPIED' ELSE NULL END,
              v_actor,
              format('New occupied slot ordinal %s for employee %s', v_next_ordinal, v_emp_rec.employee_no),
              now()
            );

            INSERT INTO public.plantilla_import_commit_snapshots
              (batch_id, entity_type, entity_id, action, previous_snapshot, committed_by)
            VALUES (p_batch_id, 'slot', v_target_slot_id, 'insert', NULL, v_uid);
          END IF;
        END IF;

      END LOOP;

      IF v_store_cnt > 1 THEN
        PERFORM public.fn_recompute_employee_allocation_hc(v_emp_rec.employee_no);
      END IF;

    END LOOP;

    -- Update batch status with ADR-002 rollback governance metadata
    v_approved_timestamp := clock_timestamp();
    UPDATE public.plantilla_import_batches
       SET status              = 'approved',
           approved_by         = v_uid,
           approved_at         = v_approved_timestamp,
           approved_by_name    = v_user_name,
           rejection_reason    = NULL,
           commit_error        = NULL,
           committed_stores    = v_stores_done,
           committed_employees = v_employees_done,
           stores_created      = v_stores_done,
           employees_created   = v_employees_done,
           allocations_created = v_alloc_done,
           rollback_ready      = true,
           updated_at          = v_approved_timestamp
     WHERE id = p_batch_id;

    RETURN jsonb_build_object(
      'success', true,
      'batch_id', p_batch_id,
      'status', 'approved',
      'stores_processed', v_stores_done,
      'employees_processed', v_employees_done,
      'allocations_created', v_alloc_done,
      'vacant_slots_created', v_vacant_slots,
      'rollback_ready', true,
      'approved_at', v_approved_timestamp
    );

  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS
      v_err_state = RETURNED_SQLSTATE,
      v_err_msg   = MESSAGE_TEXT;
    v_err_out := format('[%s] %s', v_err_state, v_err_msg);

    UPDATE public.plantilla_import_batches
       SET status       = 'commit_failed',
           commit_error = v_err_out
     WHERE id = p_batch_id;

    RAISE EXCEPTION 'COMMIT_FAILED: %', v_err_out USING ERRCODE = v_err_state;
  END;
END;
$function$;

REVOKE ALL ON FUNCTION public.approve_plantilla_import_batch(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_plantilla_import_batch(uuid) TO authenticated, service_role;

COMMENT ON FUNCTION public.approve_plantilla_import_batch(uuid) IS
  'ADR-002 Invariant #16 Suffix + DOB Disambiguation + Invariants 3 & 4 Universal Automatic Coverage Group Provisioning.';
