-- Fix active stores with 0 quota by restoring 1 open slot (HC_READD) and ensuring an Open vacancy exists.
-- Per ADR: Every active store must have required_hc >= 1; stores are never left at 0 quota.

DO $$
DECLARE
  v_store RECORD;
  v_closed_slot_id uuid;
  v_next_ordinal integer;
  v_vacancy_id uuid;
  v_position text;
BEGIN
  FOR v_store IN
    SELECT s.id AS store_id,
           s.account_id,
           a.account_name,
           s.vcode,
           s.store_name
    FROM public.stores s
    JOIN public.accounts a ON a.id = s.account_id
    WHERE s.is_active = TRUE
      AND s.is_archived = FALSE
      AND s.archived_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.plantilla_slots ps
        WHERE ps.store_id = s.id
          AND ps.archived_at IS NULL
          AND ps.slot_status IN ('open', 'occupied', 'hr_processing', 'pipeline')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.plantilla p
        WHERE p.vcode = s.vcode
          AND p.account_id = s.account_id
          AND p.archived_at IS NULL
          AND p.status IN ('Active', 'On-Leave')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.vacancies v
        WHERE v.vcode = s.vcode
          AND v.account_id = s.account_id
          AND v.is_archived = FALSE
          AND v.status IN ('Open', 'Pipeline', 'Pending')
      )
  LOOP
    -- 1. Reopen latest closed slot if one exists; otherwise provision slot_ordinal = 1
    SELECT ps.id
    INTO v_closed_slot_id
    FROM public.plantilla_slots ps
    WHERE ps.store_id = v_store.store_id
      AND ps.archived_at IS NULL
      AND ps.slot_status = 'closed'
    ORDER BY ps.slot_ordinal ASC, ps.created_at DESC
    LIMIT 1;
    v_position := 'Merchandiser';

    IF v_closed_slot_id IS NOT NULL THEN
      PERFORM public.fn_set_slot_status(
        v_closed_slot_id,
        'open',
        'HC_READD',
        NULL,
        'Restore 1 open slot for active zero-quota store'
      );
    ELSE
      SELECT COALESCE(MAX(ps.slot_ordinal), 0) + 1
      INTO v_next_ordinal
      FROM public.plantilla_slots ps
      WHERE ps.store_id = v_store.store_id;

      INSERT INTO public.plantilla_slots (
        account_id,
        store_id,
        position,
        slot_ordinal,
        slot_status,
        employment_type
      ) VALUES (
        v_store.account_id,
        v_store.store_id,
        v_position,
        v_next_ordinal,
        'open',
        'Stationary'
      );
    END IF;

    -- 2. Ensure an Open vacancy row exists for this vcode (skip if unique_violation on active store_id/position_id)
    BEGIN
      SELECT v.id
      INTO v_vacancy_id
      FROM public.vacancies v
      WHERE v.vcode = v_store.vcode
      LIMIT 1;

      IF v_vacancy_id IS NOT NULL THEN
        UPDATE public.vacancies
        SET status = 'Open',
            is_archived = FALSE,
            required_headcount = GREATEST(COALESCE(required_headcount, 0), 1),
            vacant_date = COALESCE(vacant_date, CURRENT_DATE)
        WHERE id = v_vacancy_id;
      ELSE
        INSERT INTO public.vacancies (
          account_id,
          account,
          store_id,
          vcode,
          store_name,
          position,
          status,
          vacancy_type,
          source,
          required_headcount,
          vacant_date,
          is_archived
        ) VALUES (
          v_store.account_id,
          v_store.account_name,
          v_store.store_id,
          v_store.vcode,
          v_store.store_name,
          v_position,
          'Open',
          'New',
          'hc_request',
          1,
          CURRENT_DATE,
          FALSE
        );
      END IF;
    EXCEPTION WHEN unique_violation THEN
      NULL;
    END;
  END LOOP;
END $$;
