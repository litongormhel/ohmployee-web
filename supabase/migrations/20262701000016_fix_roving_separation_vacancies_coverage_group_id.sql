-- Fix: fn_plantilla_separation_to_vacancy referenced non-existent vacancies.coverage_group_id
-- when transitioning Roving employees to Floating, Resigned, AWOL, or Terminated.
-- Base: 20262606000197_fix_emploc_name_and_separation_vacant_date.sql (lines 394-657)

CREATE OR REPLACE FUNCTION public.fn_plantilla_separation_to_vacancy()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_link        RECORD;
  v_vac         public.vacancies%ROWTYPE;
  v_esa         RECORD;
  v_new_link_id uuid;
  v_hc          numeric;
  v_resolved_requirement_id uuid;
  v_link_status text;
  v_link_vcode  text;
  v_actor_id    uuid := COALESCE(public.get_current_profile_id(), public.get_my_profile_id(), auth.uid());
  v_actor_name  text;
  v_sep_date    date := COALESCE(NEW.date_of_separation, CURRENT_DATE);
BEGIN
  -- Trigger filter logic: include 'Pending Deactivation' in allowed originating status
  IF OLD.status NOT IN ('Active', 'On Leave', 'For Deactivation', 'Pending Deactivation')
    OR NEW.status NOT IN ('Resigned', 'AWOL', 'Endo', 'Terminated', 'Others',
                          'Inactive', 'Floating', 'For Deactivation')
    OR OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  SELECT full_name INTO v_actor_name
  FROM public.users_profile
  WHERE id = v_actor_id
     OR auth_user_id = auth.uid()
  ORDER BY (id = v_actor_id) DESC
  LIMIT 1;
  v_actor_name := COALESCE(v_actor_name, 'System');

  -- Dynamic resolution of position_id if null or invalid
  IF NEW.position_id IS NULL AND NEW.position IS NOT NULL AND btrim(NEW.position) <> '' THEN
    SELECT p.id INTO NEW.position_id
    FROM public.positions p
    WHERE lower(btrim(p.position_name)) = lower(btrim(NEW.position))
    LIMIT 1;
    IF NEW.position_id IS NOT NULL THEN
      UPDATE public.plantilla
         SET position_id = NEW.position_id
       WHERE id = NEW.id;
    END IF;
  END IF;

  IF NEW.position_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.positions WHERE id = NEW.position_id
  ) THEN
    SELECT p.id INTO NEW.position_id
    FROM public.positions p
    WHERE lower(btrim(p.position_name)) = lower(btrim(NEW.position))
    LIMIT 1;
    IF NEW.position_id IS NOT NULL THEN
      UPDATE public.plantilla
         SET position_id = NEW.position_id
       WHERE id = NEW.id;
    END IF;
  END IF;

  -- 1. Release the Coverage Group slot this employee occupied, if any.
  IF NEW.coverage_slot_id IS NOT NULL THEN
    UPDATE public.coverage_slots
       SET slot_status = 'open',
           current_occupant_plantilla_id = NULL,
           updated_at = NOW()
     WHERE id = NEW.coverage_slot_id
       AND current_occupant_plantilla_id = NEW.id;

    UPDATE public.hr_emploc
       SET deleted_at = NOW()
     WHERE coverage_slot_id = NEW.coverage_slot_id
       AND deleted_at IS NULL
       AND status = 'Moved to Plantilla';

  ELSIF NEW.coverage_group_id IS NOT NULL THEN
    UPDATE public.coverage_slots
       SET slot_status = 'open',
           current_occupant_plantilla_id = NULL,
           updated_at = NOW()
     WHERE coverage_group_id = NEW.coverage_group_id
       AND current_occupant_plantilla_id = NEW.id;

    UPDATE public.hr_emploc
       SET deleted_at = NOW()
     WHERE coverage_group_id = NEW.coverage_group_id
       AND deleted_at IS NULL
       AND status = 'Moved to Plantilla'
       AND coverage_slot_id IN (
         SELECT id FROM public.coverage_slots
          WHERE coverage_group_id = NEW.coverage_group_id
            AND current_occupant_plantilla_id IS NULL
       );
  END IF;

  -- ── Coverage / Roving employee path ───────────────────────────────────────
  IF COALESCE(NEW.deployment_type, '') = 'Roving' OR NEW.coverage_slot_id IS NOT NULL OR NEW.coverage_group_id IS NOT NULL THEN

    v_link_status := CASE
      WHEN lower(COALESCE(NEW.separation_status, '')) IN ('awol','resigned','terminated','end of contract','endo','others')
        THEN 'Resigned'
      ELSE 'Backed Out'
    END;

    IF NEW.coverage_slot_id IS NOT NULL OR NEW.coverage_group_id IS NOT NULL THEN
      UPDATE public.plantilla_store_links
         SET status      = v_link_status,
             unlinked_at = NOW()
       WHERE plantilla_id = NEW.id
         AND status       = 'Active';

      UPDATE public.employee_store_allocations
         SET is_active     = false,
             effective_end = v_sep_date
       WHERE plantilla_id = NEW.id
         AND is_active    = true;

      -- Reset vacancy vacant_date to the actual separation date so SLA starts at 0 days
      UPDATE public.vacancies
         SET status               = 'Open',
             is_archived          = false,
             archived_at          = NULL,
             archived_by          = NULL,
             vacant_date          = v_sep_date,
             triggered_by_user_id = v_actor_id,
             triggered_by_name    = v_actor_name,
             updated_at           = NOW()
       WHERE (
         vcode IN (
           SELECT s.vcode
             FROM public.coverage_group_stores cgs
             JOIN public.stores s ON s.id = cgs.store_id
            WHERE cgs.coverage_group_id = COALESCE(
              NEW.coverage_group_id,
              (SELECT coverage_group_id FROM public.coverage_slots WHERE id = NEW.coverage_slot_id)
            )
              AND s.vcode IS NOT NULL
         )
         OR vcode = NEW.vcode
       )
       AND status NOT IN ('Archived', 'Cancelled');

      RETURN NEW;
    END IF;

    IF EXISTS (
      SELECT 1 FROM public.plantilla_store_links
       WHERE plantilla_id = NEW.id AND status = 'Active'
    ) THEN
      FOR v_link IN
        SELECT * FROM public.plantilla_store_links
         WHERE plantilla_id = NEW.id AND status = 'Active'
      LOOP
        SELECT COALESCE(esa.filled_hc, 1)::numeric INTO v_hc
          FROM public.employee_store_allocations esa
         WHERE esa.plantilla_id        = NEW.id
           AND esa.vcode               = v_link.vcode
           AND esa.is_active           = true
         LIMIT 1;

        v_hc := COALESCE(v_hc, 1);

        IF v_link.vacancy_id IS NOT NULL THEN
          SELECT * INTO v_vac FROM public.vacancies
           WHERE id = v_link.vacancy_id AND deleted_at IS NULL LIMIT 1;
        ELSE
          SELECT * INTO v_vac FROM public.vacancies
           WHERE vcode = v_link.vcode AND deleted_at IS NULL LIMIT 1;
        END IF;

        IF v_vac.id IS NOT NULL THEN
          IF v_vac.status IN ('Filled', 'Closed') THEN
            UPDATE public.vacancies
               SET status               = 'Open',
                   is_archived          = false,
                   archived_at          = NULL,
                   archived_by          = NULL,
                   vacant_date          = v_sep_date,
                   triggered_by_user_id = v_actor_id,
                   triggered_by_name    = v_actor_name,
                   required_headcount   = GREATEST(
                                         COALESCE(required_headcount, 0) + v_hc,
                                         1
                                       ),
                   updated_at           = NOW()
             WHERE id = v_vac.id;
          ELSE
            UPDATE public.vacancies
               SET required_headcount   = GREATEST(
                                         COALESCE(required_headcount, 0) + v_hc,
                                         1
                                       ),
                   vacant_date          = v_sep_date,
                   triggered_by_user_id = v_actor_id,
                   triggered_by_name    = v_actor_name,
                   updated_at           = NOW()
             WHERE id = v_vac.id;
          END IF;
        ELSE
          INSERT INTO public.vacancies (
            vcode, account, account_id, store_id, store_name, position, position_id,
            status, vacancy_type, required_headcount, employment_type,
            vacant_date, triggered_by_user_id, triggered_by_name,
            source, created_at, updated_at
          )
          SELECT
            v_link.vcode,
            NEW.account,
            NEW.account_id,
            s.id,
            s.store_name,
            COALESCE(p.position_name, NEW.position, 'UNSPECIFIED'),
            p.id,
            'Open',
            'Backfill',
            GREATEST(v_hc, 1),
            'Roving',
            v_sep_date,
            v_actor_id,
            v_actor_name,
            'plantilla',
            NOW(),
            NOW()
          FROM (SELECT 1) dummy
          LEFT JOIN public.positions p ON p.id = NEW.position_id
          LEFT JOIN public.stores s ON s.id = v_link.store_id;
        END IF;

        -- Unlink store
        UPDATE public.plantilla_store_links
           SET status      = v_link_status,
               unlinked_at = NOW()
         WHERE id = v_link.id;

        -- Archive previous applicants for this roving slot
        IF v_link.vcode IS NOT NULL THEN
          UPDATE public.applicants
             SET is_archived = true,
                 archived_at = NOW()
            WHERE vacancy_vcode = v_link.vcode
              AND COALESCE(is_archived, false) = false;
        END IF;

      END LOOP;
    END IF;

    UPDATE public.employee_store_allocations
       SET is_active     = false,
           effective_end = v_sep_date
     WHERE plantilla_id = NEW.id
       AND is_active    = true;

    RETURN NEW;
  END IF;

  -- ── Stationary employee path ─────────────────────────────────────────────
  PERFORM public.reopen_or_create_vacancy_for_plantilla(
    NEW.id,
    v_sep_date,
    'Backfill'
  );

  UPDATE public.employee_store_allocations
     SET is_active     = false,
         effective_end = v_sep_date
   WHERE plantilla_id = NEW.id
     AND is_active    = true;

  RETURN NEW;
END;
$function$;
