-- Migration: 20262701000047_vacancy_penalty_rates_and_report.sql
-- Created: 2026-12-02T07:18:36.000Z
-- Description: Vacancy Penalty Rates by (Account, Mother Account) with DOLE-style Data Team management & ADR-001/002 slot-based penalty report RPC

BEGIN;

-- ============================================================================
-- 1. public.vacancy_penalty_rates (DOLE Wage Orders pattern, Data Team editable)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.vacancy_penalty_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  mother_account text NOT NULL DEFAULT '',
  daily_penalty numeric(12, 2) NOT NULL CHECK (daily_penalty >= 0),
  grace_period_days integer NOT NULL DEFAULT 0 CHECK (grace_period_days >= 0),
  effective_date date NOT NULL DEFAULT CURRENT_DATE,
  is_active boolean NOT NULL DEFAULT true,
  remarks text NULL,
  created_by uuid NULL,
  updated_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_vacancy_penalty_rates_key UNIQUE (account_id, mother_account, effective_date)
);

CREATE INDEX IF NOT EXISTS idx_vacancy_penalty_rates_lookup
  ON public.vacancy_penalty_rates (account_id, mother_account, is_active, effective_date DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.vacancy_penalty_rates TO authenticated, service_role;

ALTER TABLE public.vacancy_penalty_rates ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vacancy_penalty_rates_select_scoped ON public.vacancy_penalty_rates;
CREATE POLICY vacancy_penalty_rates_select_scoped
  ON public.vacancy_penalty_rates
  FOR SELECT
  TO authenticated
  USING (
    account_id = ANY(public.get_my_allowed_account_ids())
    OR EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

DROP POLICY IF EXISTS vacancy_penalty_rates_write_data_team ON public.vacancy_penalty_rates;
CREATE POLICY vacancy_penalty_rates_write_data_team
  ON public.vacancy_penalty_rates
  FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM public.users_profile up
      JOIN public.roles r ON r.id = up.role_id
      WHERE up.auth_user_id = auth.uid()
        AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
        AND COALESCE(up.is_active, true) = true
        AND up.archived_at IS NULL
    )
  );

-- ============================================================================
-- 2. Triggers: Normalization, Safe Audit Logging, and Auto-Sync stores.with_penalty
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_vacancy_penalty_rates_before_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  NEW.mother_account := UPPER(TRIM(COALESCE(NEW.mother_account, '')));
  NEW.updated_at := now();
  NEW.updated_by := auth.uid();
  IF TG_OP = 'INSERT' THEN
    NEW.created_at := COALESCE(NEW.created_at, now());
    NEW.created_by := COALESCE(NEW.created_by, auth.uid());
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vacancy_penalty_rates_before_write ON public.vacancy_penalty_rates;
CREATE TRIGGER trg_vacancy_penalty_rates_before_write
  BEFORE INSERT OR UPDATE ON public.vacancy_penalty_rates
  FOR EACH ROW EXECUTE FUNCTION public.fn_vacancy_penalty_rates_before_write();

DROP TRIGGER IF EXISTS trg_audit_vacancy_penalty_rates ON public.vacancy_penalty_rates;
CREATE TRIGGER trg_audit_vacancy_penalty_rates
  AFTER INSERT OR UPDATE ON public.vacancy_penalty_rates
  FOR EACH ROW EXECUTE FUNCTION public.fn_audit_log();

CREATE OR REPLACE FUNCTION public.fn_sync_stores_with_penalty_from_rates()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_pair record;
BEGIN
  FOR v_pair IN
    SELECT DISTINCT t.account_id, t.mother_account
    FROM (
      SELECT
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN NEW.account_id ELSE NULL END AS account_id,
        CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN UPPER(TRIM(COALESCE(NEW.mother_account, ''))) ELSE NULL END AS mother_account
      UNION ALL
      SELECT
        CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN OLD.account_id ELSE NULL END AS account_id,
        CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN UPPER(TRIM(COALESCE(OLD.mother_account, ''))) ELSE NULL END AS mother_account
    ) t
    WHERE t.account_id IS NOT NULL
  LOOP
    UPDATE public.stores s
    SET with_penalty = EXISTS (
      SELECT 1
      FROM public.vacancy_penalty_rates r
      WHERE r.account_id = s.account_id
        AND r.is_active = true
        AND r.daily_penalty > 0
        AND (
          r.mother_account = ''
          OR r.mother_account = UPPER(TRIM(COALESCE(s.mother_account, '')))
        )
    )
    WHERE s.account_id = v_pair.account_id
      AND COALESCE(s.is_active, true) = true
      AND COALESCE(s.is_archived, false) = false
      AND (
        v_pair.mother_account = ''
        OR UPPER(TRIM(COALESCE(s.mother_account, ''))) = v_pair.mother_account
      )
      AND s.with_penalty IS DISTINCT FROM EXISTS (
        SELECT 1
        FROM public.vacancy_penalty_rates r2
        WHERE r2.account_id = s.account_id
          AND r2.is_active = true
          AND r2.daily_penalty > 0
          AND (
            r2.mother_account = ''
            OR r2.mother_account = UPPER(TRIM(COALESCE(s.mother_account, '')))
          )
      );
  END LOOP;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_stores_with_penalty_from_rates ON public.vacancy_penalty_rates;
CREATE TRIGGER trg_sync_stores_with_penalty_from_rates
  AFTER INSERT OR UPDATE OR DELETE ON public.vacancy_penalty_rates
  FOR EACH ROW EXECUTE FUNCTION public.fn_sync_stores_with_penalty_from_rates();

-- ============================================================================
-- 3. Helper RPC: public.list_vacancy_penalty_rate_targets()
-- ============================================================================
CREATE OR REPLACE FUNCTION public.list_vacancy_penalty_rate_targets()
RETURNS TABLE (
  account_id uuid,
  account_name text,
  mother_account text,
  store_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_is_data_team boolean;
  v_allowed_account_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.auth_user_id = auth.uid()
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
      AND COALESCE(up.is_active, true) = true
      AND up.archived_at IS NULL
  )
  INTO v_is_data_team;

  v_allowed_account_ids := public.get_my_allowed_account_ids();

  RETURN QUERY
  WITH scoped_accounts AS (
    SELECT a.id, a.account_name
    FROM public.accounts a
    WHERE COALESCE(a.is_active, true) = true
      AND (v_is_data_team OR a.id = ANY(v_allowed_account_ids))
  ),
  mother_targets AS (
    SELECT
      sa.id AS account_id,
      sa.account_name,
      UPPER(TRIM(s.mother_account)) AS mother_account,
      COUNT(s.id)::bigint AS store_count
    FROM scoped_accounts sa
    JOIN public.stores s
      ON s.account_id = sa.id
     AND COALESCE(s.is_active, true) = true
     AND COALESCE(s.is_archived, false) = false
     AND NULLIF(TRIM(s.mother_account), '') IS NOT NULL
    GROUP BY sa.id, sa.account_name, UPPER(TRIM(s.mother_account))
  ),
  account_defaults AS (
    SELECT
      sa.id AS account_id,
      sa.account_name,
      ''::text AS mother_account,
      COUNT(s.id)::bigint AS store_count
    FROM scoped_accounts sa
    LEFT JOIN public.stores s
      ON s.account_id = sa.id
     AND COALESCE(s.is_active, true) = true
     AND COALESCE(s.is_archived, false) = false
    GROUP BY sa.id, sa.account_name
  )
  SELECT t.account_id, t.account_name, t.mother_account, t.store_count
  FROM (
    SELECT * FROM mother_targets
    UNION ALL
    SELECT * FROM account_defaults
  ) t
  ORDER BY t.account_name ASC, (CASE WHEN t.mother_account = '' THEN 1 ELSE 0 END) ASC, t.mother_account ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_vacancy_penalty_rate_targets() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.list_vacancy_penalty_rate_targets() TO authenticated, service_role;

-- ============================================================================
-- 4. Refactored Slot-Based RPC: public.get_vacancy_penalties
-- ============================================================================
DROP FUNCTION IF EXISTS public.get_vacancy_penalties(uuid, text);

CREATE OR REPLACE FUNCTION public.get_vacancy_penalties(
  p_account_id uuid DEFAULT NULL,
  p_month text DEFAULT NULL,
  p_include_unconfigured boolean DEFAULT false
)
RETURNS TABLE (
  account_id uuid,
  account_name text,
  store_id uuid,
  store_name text,
  vcode text,
  "position" text,
  daily_rate numeric,
  total_vacant_days bigint,
  covered_days bigint,
  uncovered_days bigint,
  total_penalty numeric,
  mother_account text,
  slot_id uuid,
  slot_ordinal smallint,
  slot_status text,
  is_roving boolean,
  hc_share numeric,
  grace_days bigint,
  billable_days bigint,
  effective_daily_rate numeric,
  rate_source text,
  vacant_start date,
  vacant_end date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Manila')::date;
  v_month text := COALESCE(NULLIF(trim(p_month), ''), to_char(v_today, 'YYYY-MM'));
  v_m_start date;
  v_m_end date;
  v_is_data_team boolean;
  v_allowed_account_ids uuid[];
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    WHERE up.auth_user_id = auth.uid()
      AND r.role_name IN ('Super Admin', 'Head Admin', 'Encoder')
      AND COALESCE(up.is_active, true) = true
      AND up.archived_at IS NULL
  )
  INTO v_is_data_team;

  v_allowed_account_ids := public.get_my_allowed_account_ids();

  v_m_start := to_date(v_month || '-01', 'YYYY-MM-DD');
  v_m_end := LEAST((v_m_start + INTERVAL '1 month - 1 day')::date, v_today);

  IF v_m_end < v_m_start THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH base_slots AS (
    SELECT
      ps.id AS slot_id,
      ps.account_id,
      a.account_name,
      ps.store_id,
      COALESCE(NULLIF(TRIM(s.store_name), ''), NULLIF(TRIM(vac.store_name), ''), 'Unknown Store') AS store_name,
      UPPER(TRIM(COALESCE(s.mother_account, ''))) AS norm_mother_account,
      COALESCE(NULLIF(TRIM(ps.legacy_vcode), ''), NULLIF(TRIM(vac.vcode), ''), 'UNASSIGNED') AS vcode,
      COALESCE(NULLIF(TRIM(ps.position), ''), NULLIF(TRIM(vac.position), ''), 'Unassigned Position') AS "position",
      COALESCE(ps.slot_ordinal, 1)::smallint AS slot_ordinal,
      ps.slot_status,
      COALESCE(ps.is_roving, false) AS is_roving,
      CASE
        WHEN COALESCE(ps.is_roving, false) THEN COALESCE(cg_share.hc_share, 1.00)::numeric
        ELSE 1.00::numeric
      END AS hc_share,
      (ps.created_at AT TIME ZONE 'Asia/Manila')::date AS slot_created_date,
      ps.closed_at AS slot_closed_at,
      vac.id AS vacancy_id,
      vac.vacant_date::date AS vacancy_vacant_date,
      vac.source_plantilla_id
    FROM public.plantilla_slots ps
    JOIN public.accounts a ON a.id = ps.account_id
    LEFT JOIN public.stores s ON s.id = ps.store_id
    LEFT JOIN LATERAL (
      SELECT
        v.id,
        v.vcode,
        v.store_name,
        v.position,
        v.vacant_date,
        v.source_plantilla_id
      FROM public.vacancies v
      WHERE v.deleted_at IS NULL
        AND (
          (ps.legacy_vcode IS NOT NULL AND v.vcode = ps.legacy_vcode)
          OR (ps.legacy_vcode IS NULL AND v.store_id = ps.store_id AND v.account_id = ps.account_id)
        )
      ORDER BY COALESCE(v.is_archived, false) ASC, v.created_at DESC
      LIMIT 1
    ) vac ON true
    LEFT JOIN LATERAL (
      SELECT cgs.hc_share
      FROM public.coverage_group_stores cgs
      JOIN public.coverage_groups cg ON cg.id = cgs.coverage_group_id
      WHERE COALESCE(ps.is_roving, false) = true
        AND cgs.store_id = ps.store_id
        AND COALESCE(cgs.is_archived, false) = false
        AND COALESCE(cg.is_archived, false) = false
        AND COALESCE(cg.status, 'open') NOT IN ('closed', 'dissolved', 'archived')
      ORDER BY (CASE WHEN cg.account_id = ps.account_id THEN 0 ELSE 1 END) ASC, cg.created_at DESC
      LIMIT 1
    ) cg_share ON true
    WHERE COALESCE(ps.is_archived, false) = false
      AND COALESCE(a.is_active, true) = true
      AND (v_is_data_team OR ps.account_id = ANY(v_allowed_account_ids))
      AND (p_account_id IS NULL OR ps.account_id = p_account_id)
  ),
  slot_windows AS (
    SELECT
      bs.*,
      CASE
        WHEN bs.slot_status IN ('open', 'pipeline', 'hr_processing') THEN
          CASE
            WHEN bs.vacancy_vacant_date IS NOT NULL
              AND (
                open_hist.last_settled_at IS NULL
                OR bs.vacancy_vacant_date >= (open_hist.last_settled_at AT TIME ZONE 'Asia/Manila')::date
              )
            THEN LEAST(bs.vacancy_vacant_date, COALESCE(open_hist.first_open_date, bs.vacancy_vacant_date))
            ELSE COALESCE(
              open_hist.first_open_date,
              GREATEST(
                bs.slot_created_date,
                COALESCE((open_hist.last_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
              )
            )
          END
        ELSE
          COALESCE(
            settled_open.open_before_end,
            GREATEST(
              bs.slot_created_date,
              COALESCE((settled_open.prior_settled_at AT TIME ZONE 'Asia/Manila')::date, '1900-01-01'::date)
            )
          )
      END AS slot_vacant_start,
      CASE
        WHEN bs.slot_status IN ('open', 'pipeline', 'hr_processing') THEN v_m_end
        ELSE LEAST(((settled_hist.end_transition_at AT TIME ZONE 'Asia/Manila')::date - 1), v_m_end)
      END AS slot_vacant_end
    FROM base_slots bs
    LEFT JOIN LATERAL (
      SELECT
        MAX(sh.created_at) FILTER (WHERE sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')) AS last_settled_at,
        MIN((sh.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE sh.new_value IN ('open', 'pipeline', 'hr_processing')
            AND sh.created_at >= COALESCE(
              (
                SELECT MAX(sh2.created_at)
                FROM public.slot_history sh2
                WHERE sh2.slot_id = bs.slot_id
                  AND sh2.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
              ),
              '-infinity'::timestamptz
            )
        ) AS first_open_date
      FROM public.slot_history sh
      WHERE bs.slot_status IN ('open', 'pipeline', 'hr_processing')
        AND sh.slot_id = bs.slot_id
    ) open_hist ON bs.slot_status IN ('open', 'pipeline', 'hr_processing')
    LEFT JOIN LATERAL (
      SELECT end_ts AS end_transition_at
      FROM (
        SELECT sh.created_at AS end_ts
        FROM public.slot_history sh
        WHERE bs.slot_status IN ('occupied', 'closed', 'hc_reduced')
          AND sh.slot_id = bs.slot_id
          AND sh.old_value IN ('open', 'pipeline', 'hr_processing')
          AND sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
          AND (sh.created_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
        UNION ALL
        SELECT bs.slot_closed_at AS end_ts
        WHERE bs.slot_status IN ('closed', 'hc_reduced')
          AND bs.slot_closed_at IS NOT NULL
          AND (bs.slot_closed_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
          AND NOT EXISTS (
            SELECT 1
            FROM public.slot_history sh_any
            WHERE sh_any.slot_id = bs.slot_id
              AND sh_any.old_value IN ('open', 'pipeline', 'hr_processing')
              AND sh_any.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
              AND (sh_any.created_at AT TIME ZONE 'Asia/Manila')::date >= v_m_start
          )
      ) candidates
      ORDER BY end_ts ASC
      LIMIT 1
    ) settled_hist ON bs.slot_status IN ('occupied', 'closed', 'hc_reduced')
    LEFT JOIN LATERAL (
      SELECT
        MAX(sh.created_at) FILTER (
          WHERE sh.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
            AND sh.created_at < settled_hist.end_transition_at
        ) AS prior_settled_at,
        MIN((sh.created_at AT TIME ZONE 'Asia/Manila')::date) FILTER (
          WHERE sh.new_value IN ('open', 'pipeline', 'hr_processing')
            AND sh.created_at < settled_hist.end_transition_at
            AND sh.created_at >= COALESCE(
              (
                SELECT MAX(sh2.created_at)
                FROM public.slot_history sh2
                WHERE sh2.slot_id = bs.slot_id
                  AND sh2.new_value IN ('occupied', 'filled', 'closed', 'hc_reduced')
                  AND sh2.created_at < settled_hist.end_transition_at
              ),
              '-infinity'::timestamptz
            )
        ) AS open_before_end
      FROM public.slot_history sh
      WHERE settled_hist.end_transition_at IS NOT NULL
        AND sh.slot_id = bs.slot_id
    ) settled_open ON settled_hist.end_transition_at IS NOT NULL
    WHERE (
      bs.slot_status IN ('open', 'pipeline', 'hr_processing')
      OR settled_hist.end_transition_at IS NOT NULL
    )
  ),
  active_slot_windows AS (
    SELECT *
    FROM slot_windows sw
    WHERE sw.slot_vacant_start IS NOT NULL
      AND sw.slot_vacant_end IS NOT NULL
      AND sw.slot_vacant_start <= sw.slot_vacant_end
      AND sw.slot_vacant_start <= v_m_end
      AND sw.slot_vacant_end >= v_m_start
  ),
  vacant_days AS (
    SELECT
      asw.*,
      gs::date AS day_date,
      COALESCE(rate_pick.daily_penalty, 0::numeric) AS day_rate,
      COALESCE(rate_pick.grace_period_days, 0) AS day_grace_period,
      COALESCE(rate_pick.rate_source, 'unconfigured') AS day_rate_source
    FROM active_slot_windows asw
    CROSS JOIN LATERAL generate_series(
      GREATEST(asw.slot_vacant_start, v_m_start),
      LEAST(asw.slot_vacant_end, v_m_end),
      INTERVAL '1 day'
    ) AS gs
    LEFT JOIN LATERAL (
      SELECT
        r.daily_penalty,
        r.grace_period_days,
        CASE
          WHEN r.mother_account = asw.norm_mother_account AND asw.norm_mother_account <> '' THEN 'account_mother'
          ELSE 'account_default'
        END AS rate_source
      FROM public.vacancy_penalty_rates r
      WHERE r.account_id = asw.account_id
        AND r.is_active = true
        AND r.effective_date <= gs::date
        AND (
          r.mother_account = ''
          OR (asw.norm_mother_account <> '' AND r.mother_account = asw.norm_mother_account)
        )
      ORDER BY
        (CASE WHEN r.mother_account = asw.norm_mother_account AND asw.norm_mother_account <> '' THEN 0 ELSE 1 END) ASC,
        r.effective_date DESC,
        r.updated_at DESC
      LIMIT 1
    ) rate_pick ON true
  ),
  day_coverage AS (
    SELECT
      vd.*,
      ((vd.day_date - vd.slot_vacant_start) < vd.day_grace_period) AS is_grace,
      (
        NOT ((vd.day_date - vd.slot_vacant_start) < vd.day_grace_period)
        AND EXISTS (
          SELECT 1
          FROM public.workforce_assignments wa
          WHERE wa.deleted_at IS NULL
            AND wa.status IN ('Active', 'Approved')
            AND vd.day_date BETWEEN wa.start_date AND wa.end_date
            AND (
              (vd.vacancy_id IS NOT NULL AND wa.covered_vacancy_id = vd.vacancy_id)
              OR (vd.source_plantilla_id IS NOT NULL AND wa.covered_plantilla_id = vd.source_plantilla_id)
              OR (
                wa.covered_vacancy_id IS NULL
                AND vd.store_id IS NOT NULL
                AND wa.assigned_store_id = vd.store_id
                AND wa.deployment_type = 'Reliever'
              )
            )
        )
      ) AS is_covered
    FROM vacant_days vd
  ),
  day_billed AS (
    SELECT
      dc.*,
      CASE
        WHEN dc.is_grace OR dc.is_covered THEN 0::numeric
        ELSE ROUND(dc.day_rate * dc.hc_share, 2)
      END AS day_penalty
    FROM day_coverage dc
  )
  SELECT
    db.account_id,
    db.account_name,
    db.store_id,
    db.store_name,
    db.vcode,
    db."position",
    (ARRAY_AGG(db.day_rate ORDER BY db.day_date DESC))[1]::numeric AS daily_rate,
    COUNT(*)::bigint AS total_vacant_days,
    COUNT(*) FILTER (WHERE db.is_covered)::bigint AS covered_days,
    COUNT(*) FILTER (WHERE NOT db.is_grace AND NOT db.is_covered)::bigint AS uncovered_days,
    COALESCE(SUM(db.day_penalty), 0)::numeric AS total_penalty,
    NULLIF(db.norm_mother_account, '') AS mother_account,
    db.slot_id,
    db.slot_ordinal,
    db.slot_status,
    db.is_roving,
    db.hc_share,
    COUNT(*) FILTER (WHERE db.is_grace)::bigint AS grace_days,
    COUNT(*) FILTER (WHERE NOT db.is_grace AND NOT db.is_covered)::bigint AS billable_days,
    ROUND(COALESCE((ARRAY_AGG(db.day_rate ORDER BY db.day_date DESC))[1], 0) * db.hc_share, 2)::numeric AS effective_daily_rate,
    (ARRAY_AGG(db.day_rate_source ORDER BY db.day_date DESC))[1]::text AS rate_source,
    db.slot_vacant_start AS vacant_start,
    LEAST(db.slot_vacant_end, v_m_end) AS vacant_end
  FROM day_billed db
  GROUP BY
    db.slot_id,
    db.account_id,
    db.account_name,
    db.norm_mother_account,
    db.store_id,
    db.store_name,
    db.vcode,
    db."position",
    db.slot_ordinal,
    db.slot_status,
    db.is_roving,
    db.hc_share,
    db.slot_vacant_start,
    db.slot_vacant_end
  HAVING (p_include_unconfigured = true OR COALESCE(MAX(db.day_rate), 0) > 0)
  ORDER BY
    db.account_name ASC,
    COALESCE(NULLIF(db.norm_mother_account, ''), 'ZZZZ') ASC,
    db.store_name ASC,
    db.vcode ASC,
    db.slot_ordinal ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_vacancy_penalties(uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_vacancy_penalties(uuid, text, boolean) TO authenticated, service_role;

COMMIT;
