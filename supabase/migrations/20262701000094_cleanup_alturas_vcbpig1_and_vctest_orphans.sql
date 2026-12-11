-- Cleanup mis-imported VCBPIG1_* and test VCTEST_* stores, open slots, and open vacancies under ALTURAS.
-- Preserves legitimate VCATG2_* Alturas stores. Idempotent and safe on both Staging and Prod.

DO $$
DECLARE
  v_alturas_id uuid;
  v_vacancies_archived integer := 0;
  v_slots_closed integer := 0;
  v_stores_archived integer := 0;
BEGIN
  SELECT id INTO v_alturas_id
  FROM public.accounts
  WHERE UPPER(TRIM(account_name)) = 'ALTURAS'
  LIMIT 1;

  IF v_alturas_id IS NULL THEN
    RAISE NOTICE '[cleanup_alturas] ALTURAS account not found; skipping.';
    RETURN;
  END IF;

  -- 1. Archive orphaned Open vacancies for VCBPIG1* and VCTEST_* under ALTURAS
  UPDATE public.vacancies
  SET status = 'Archived',
      is_archived = true,
      archived_at = COALESCE(archived_at, now()),
      updated_at = now()
  WHERE account_id = v_alturas_id
    AND (vcode LIKE 'VCBPIG1%' OR vcode LIKE 'VCTEST\_%' ESCAPE '\')
    AND deleted_at IS NULL
    AND (COALESCE(is_archived, false) = false OR status = 'Open');
  GET DIAGNOSTICS v_vacancies_archived = ROW_COUNT;

  -- 2. Close orphaned open plantilla_slots for VCBPIG1* and VCTEST_* under ALTURAS
  UPDATE public.plantilla_slots
  SET slot_status = 'closed',
      closed_at = COALESCE(closed_at, now()),
      updated_at = now()
  WHERE account_id = v_alturas_id
    AND (legacy_vcode LIKE 'VCBPIG1%' OR legacy_vcode LIKE 'VCTEST\_%' ESCAPE '\')
    AND slot_status = 'open';
  GET DIAGNOSTICS v_slots_closed = ROW_COUNT;

  -- 3. Archive mis-imported VCBPIG1* and test VCTEST_* stores under ALTURAS (preserving VCATG2_*)
  UPDATE public.stores
  SET status = 'archived',
      is_active = false,
      is_archived = true,
      archived_at = COALESCE(archived_at, now()),
      updated_at = now()
  WHERE account_id = v_alturas_id
    AND (vcode LIKE 'VCBPIG1%' OR vcode LIKE 'VCTEST\_%' ESCAPE '\')
    AND (
      is_active = true
      OR COALESCE(is_archived, false) = false
      OR COALESCE(status, '') <> 'archived'
    );
  GET DIAGNOSTICS v_stores_archived = ROW_COUNT;

  RAISE NOTICE '[cleanup_alturas] Archived % vacancies, closed % open slots, archived % stores under ALTURAS.',
    v_vacancies_archived, v_slots_closed, v_stores_archived;
END $$;
