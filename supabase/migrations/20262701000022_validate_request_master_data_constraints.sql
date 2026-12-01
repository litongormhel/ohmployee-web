-- ============================================================================
-- Migration: 20262701000022_validate_request_master_data_constraints.sql
-- Purpose  : Audit, safely backfill legacy rows, and validate NOT VALID
--            CHECK constraints introduced in 20262701000021:
--              1. chk_hc_req_position_or_proposed
--              2. chk_hc_req_approved_requires_position
--              3. chk_nsr_account_or_proposed
-- ============================================================================

BEGIN;

DO $$
DECLARE
  v_has_position_title boolean;
  v_fallback_pos_id    uuid;
  v_cnt_hc_proposed    integer := 0;
  v_cnt_hc_approved    integer := 0;
  v_cnt_nsr_proposed   integer := 0;
BEGIN
  -- 1. Backfill chk_hc_req_position_or_proposed
  UPDATE public.headcount_requests
  SET proposed_position_title = 'Legacy Unspecified Position'
  WHERE position_id IS NULL
    AND (proposed_position_title IS NULL OR length(trim(proposed_position_title)) < 3);
  GET DIAGNOSTICS v_cnt_hc_proposed = ROW_COUNT;

  -- 2. Backfill chk_hc_req_approved_requires_position
  SELECT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'headcount_requests'
      AND column_name  = 'position_title'
  ) INTO v_has_position_title;

  SELECT id
  INTO v_fallback_pos_id
  FROM public.positions
  ORDER BY is_active DESC NULLS LAST, created_at ASC NULLS LAST, id ASC
  LIMIT 1;

  IF v_has_position_title THEN
    EXECUTE $sql$
      UPDATE public.headcount_requests hr
      SET position_id = COALESCE(
        (
          SELECT p.id
          FROM public.positions p
          WHERE lower(trim(p.position_name)) = lower(trim(COALESCE(NULLIF(trim(hr.position_title), ''), NULLIF(trim(hr.proposed_position_title), ''), '')))
          ORDER BY p.is_active DESC NULLS LAST, p.created_at ASC NULLS LAST, p.id ASC
          LIMIT 1
        ),
        $1
      )
      WHERE hr.status = 'Approved'
        AND hr.position_id IS NULL
    $sql$ USING v_fallback_pos_id;
    GET DIAGNOSTICS v_cnt_hc_approved = ROW_COUNT;
  ELSE
    UPDATE public.headcount_requests hr
    SET position_id = COALESCE(
      (
        SELECT p.id
        FROM public.positions p
        WHERE lower(trim(p.position_name)) = lower(trim(COALESCE(NULLIF(trim(hr.proposed_position_title), ''), '')))
        ORDER BY p.is_active DESC NULLS LAST, p.created_at ASC NULLS LAST, p.id ASC
        LIMIT 1
      ),
      v_fallback_pos_id
    )
    WHERE hr.status = 'Approved'
      AND hr.position_id IS NULL;
    GET DIAGNOSTICS v_cnt_hc_approved = ROW_COUNT;
  END IF;

  -- 3. Backfill chk_nsr_account_or_proposed
  UPDATE public.new_store_requests
  SET proposed_mother_account_name = 'Legacy Unspecified Account'
  WHERE account_id IS NULL
    AND (proposed_mother_account_name IS NULL OR length(trim(proposed_mother_account_name)) < 3);
  GET DIAGNOSTICS v_cnt_nsr_proposed = ROW_COUNT;

  RAISE NOTICE '[20262701000022] Backfill audit counts -> headcount_requests(proposed): %, headcount_requests(approved): %, new_store_requests(proposed): %',
    v_cnt_hc_proposed, v_cnt_hc_approved, v_cnt_nsr_proposed;
END $$;

-- 4. Validate all 3 constraints across 100% of rows
ALTER TABLE public.headcount_requests
  VALIDATE CONSTRAINT chk_hc_req_position_or_proposed;

ALTER TABLE public.headcount_requests
  VALIDATE CONSTRAINT chk_hc_req_approved_requires_position;

ALTER TABLE public.new_store_requests
  VALIDATE CONSTRAINT chk_nsr_account_or_proposed;

COMMIT;
