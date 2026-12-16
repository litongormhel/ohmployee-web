-- Align CPSMJV21 (FOREVER OFFICE - Smco Kawit) with its active Roving Coverage Group CG-FG1-0006 (Option 1):
-- 1. Set vacancies.employment_type = 'Roving' and required_headcount = 1 on CPSMJV21.
-- 2. Close extra non-roving plantilla_slots (slot_ordinal > 1) via fn_set_slot_status and mark ord=1 is_roving = true.
-- 3. Link active unlinked applicants on CPSMJV21 to CG-FG1-0006 (coverage_group_id & coverage_slot_id).
-- 4. Transition CG-FG1-0006 coverage_slots from 'open' -> 'pipeline' via fn_set_coverage_slot_status.

BEGIN;

DO $$
DECLARE
  v_cg_id uuid;
  v_cs_id uuid;
  v_cs_status text;
  v_extra_slot record;
  v_res text;
BEGIN
  SELECT cg.id
  INTO v_cg_id
  FROM public.coverage_groups cg
  WHERE cg.coverage_code = 'CG-FG1-0006'
    AND cg.archived_at IS NULL
  LIMIT 1;

  IF v_cg_id IS NULL THEN
    RETURN;
  END IF;

  SELECT cs.id, cs.slot_status
  INTO v_cs_id, v_cs_status
  FROM public.coverage_slots cs
  WHERE cs.coverage_group_id = v_cg_id
  ORDER BY cs.slot_ordinal ASC
  LIMIT 1;

  -- 1. Align vacancy row to Roving 1 HC
  UPDATE public.vacancies
  SET employment_type = 'Roving',
      required_headcount = 1,
      updated_at = now()
  WHERE vcode = 'CPSMJV21'
    AND deleted_at IS NULL
    AND COALESCE(is_archived, false) = false;

  -- 2. Close extra non-roving slots (slot_ordinal > 1) via Slot Authority fn_set_slot_status
  FOR v_extra_slot IN
    SELECT ps.id, ps.slot_status
    FROM public.plantilla_slots ps
    WHERE ps.legacy_vcode = 'CPSMJV21'
      AND ps.closed_at IS NULL
      AND ps.slot_ordinal > 1
      AND ps.is_roving = false
  LOOP
    IF v_extra_slot.slot_status = 'pipeline' THEN
      PERFORM public.fn_set_slot_status(v_extra_slot.id, 'open', 'BACKOUT', NULL, 'Align CPSMJV21 to 1-HC Roving CG-FG1-0006', NULL);
    END IF;
    PERFORM public.fn_set_slot_status(v_extra_slot.id, 'closed', 'HC_REDUCTION', NULL, 'Remove duplicate stationary slot on Roving store CPSMJV21', NULL);
  END LOOP;

  -- Mark ord=1 slot as roving
  UPDATE public.plantilla_slots
  SET is_roving = true,
      updated_at = now()
  WHERE legacy_vcode = 'CPSMJV21'
    AND closed_at IS NULL
    AND slot_ordinal = 1
    AND is_roving = false;

  -- 3. Link active unlinked applicants on CPSMJV21 to CG-FG1-0006
  --    (uq_applicants_one_active_per_coverage_slot allows at most 1 active applicant per coverage_slot_id)
  UPDATE public.applicants
  SET coverage_group_id = v_cg_id,
      updated_at = now()
  WHERE vacancy_vcode = 'CPSMJV21'
    AND COALESCE(is_archived, false) = false
    AND status NOT IN ('Backout', 'Rejected', 'Failed', 'Did Not Report', 'Rejected by Ops', 'Withdrew', 'Hired', 'archived')
    AND coverage_group_id IS NULL;

  IF v_cs_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.applicants
    WHERE coverage_slot_id = v_cs_id
      AND COALESCE(is_archived, false) = false
      AND status NOT IN ('Backout', 'Rejected', 'Failed', 'Did Not Report', 'Rejected by Ops', 'Withdrew', 'Hired', 'archived')
  ) THEN
    UPDATE public.applicants
    SET coverage_slot_id = v_cs_id,
        updated_at = now()
    WHERE id = (
      SELECT id FROM public.applicants
      WHERE vacancy_vcode = 'CPSMJV21'
        AND coverage_group_id = v_cg_id
        AND COALESCE(is_archived, false) = false
        AND status NOT IN ('Backout', 'Rejected', 'Failed', 'Did Not Report', 'Rejected by Ops', 'Withdrew', 'Hired', 'archived')
      ORDER BY created_at ASC
      LIMIT 1
    );
  END IF;

  -- 4. Transition CG-FG1-0006 coverage slot open -> pipeline when active applicants exist
  IF v_cs_id IS NOT NULL AND v_cs_status = 'open' AND EXISTS (
    SELECT 1 FROM public.applicants
    WHERE coverage_group_id = v_cg_id
      AND COALESCE(is_archived, false) = false
      AND status NOT IN ('Backout', 'Rejected', 'Failed', 'Did Not Report', 'Rejected by Ops', 'Withdrew', 'Hired', 'archived')
  ) THEN
    SELECT public.fn_set_coverage_slot_status(v_cs_id, 'pipeline', NULL, 'Sync CG-FG1-0006 slot with active CPSMJV21 pipeline applicants', NULL)
    INTO v_res;
  END IF;
END $$;

COMMIT;
