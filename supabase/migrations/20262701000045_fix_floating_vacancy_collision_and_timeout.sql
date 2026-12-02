-- Migration: 20262701000045_fix_floating_vacancy_collision_and_timeout.sql
-- Description:
--   1. Ensure uq_vacancy_source_plantilla is scoped to Open vacancies only.
--   2. In reopen_or_create_vacancy_for_plantilla, clear stale source_plantilla_id
--      on any other vacancy row before assigning source_plantilla_id = v_plantilla.id,
--      preventing unique constraint collisions when an employee was previously
--      floated/separated at another store.
--   3. Set statement_timeout = '30s' on set_plantilla_floating to prevent
--      cascading separation/slot-sync triggers from timing out.

ALTER TABLE public.vacancies
  DROP CONSTRAINT IF EXISTS uq_vacancy_source_plantilla;

DROP INDEX IF EXISTS public.uq_vacancy_source_plantilla;

CREATE UNIQUE INDEX uq_vacancy_source_plantilla
  ON public.vacancies USING btree (source_plantilla_id)
  WHERE (source_plantilla_id IS NOT NULL AND LOWER(status) = 'open');

CREATE OR REPLACE FUNCTION public.reopen_or_create_vacancy_for_plantilla(
  p_plantilla_id uuid,
  p_effective_date date,
  p_vacancy_type text DEFAULT 'Backfill'::text
)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_plantilla          public.plantilla;
  v_vacancy_id         uuid;
  v_actor_id           uuid := COALESCE(public.get_current_profile_id(), public.get_my_profile_id(), auth.uid());
  v_actor_name         text;
  v_effective_vac_date date := COALESCE(p_effective_date, CURRENT_DATE);
BEGIN
  SELECT *
    INTO v_plantilla
  FROM public.plantilla
  WHERE id = p_plantilla_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plantilla not found: %', p_plantilla_id;
  END IF;

  -- Resolve actor name for deterministic ownership attribution
  SELECT full_name INTO v_actor_name
  FROM public.users_profile
  WHERE id = v_actor_id
     OR auth_user_id = auth.uid()
  ORDER BY (id = v_actor_id) DESC
  LIMIT 1;
  v_actor_name := COALESCE(v_actor_name, 'System');

  -- Dynamic resolution of position_id if null or invalid
  IF v_plantilla.position_id IS NULL AND v_plantilla.position IS NOT NULL AND btrim(v_plantilla.position) <> '' THEN
    SELECT p.id INTO v_plantilla.position_id
    FROM public.positions p
    WHERE lower(btrim(p.position_name)) = lower(btrim(v_plantilla.position))
    LIMIT 1;
    IF v_plantilla.position_id IS NOT NULL THEN
      UPDATE public.plantilla
         SET position_id = v_plantilla.position_id
       WHERE id = v_plantilla.id;
    END IF;
  END IF;

  IF v_plantilla.position_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.positions WHERE id = v_plantilla.position_id
  ) THEN
    SELECT p.id INTO v_plantilla.position_id
    FROM public.positions p
    WHERE lower(btrim(p.position_name)) = lower(btrim(v_plantilla.position))
    LIMIT 1;
    IF v_plantilla.position_id IS NOT NULL THEN
      UPDATE public.plantilla
         SET position_id = v_plantilla.position_id
       WHERE id = v_plantilla.id;
    END IF;
  END IF;

  -- VCODE is the manpower slot identity.
  -- Reopen/reactivate existing slot first.
  SELECT id
    INTO v_vacancy_id
  FROM public.vacancies
  WHERE vcode = v_plantilla.vcode
  ORDER BY created_at ASC
  LIMIT 1;

  -- Clear any stale source_plantilla_id on other vacancies for this employee
  -- so uq_vacancy_source_plantilla never collides across store reassignments.
  UPDATE public.vacancies
     SET source_plantilla_id = NULL,
         updated_at          = NOW()
   WHERE source_plantilla_id = v_plantilla.id
     AND (v_vacancy_id IS NULL OR id <> v_vacancy_id);

  IF v_vacancy_id IS NOT NULL THEN
    UPDATE public.vacancies
    SET
      status               = 'Open',
      vacancy_type         = COALESCE(p_vacancy_type, vacancy_type, 'Backfill'),
      vacant_date          = v_effective_vac_date,
      triggered_by_user_id = v_actor_id,
      triggered_by_name    = v_actor_name,
      source_plantilla_id  = v_plantilla.id,
      account              = v_plantilla.account,
      account_id           = v_plantilla.account_id,
      chain_id             = v_plantilla.chain_id,
      store_id             = v_plantilla.store_id,
      province_id          = v_plantilla.province_id,
      position             = v_plantilla.position,
      position_id          = v_plantilla.position_id,
      area_name            = COALESCE(v_plantilla.area_name_snapshot, v_plantilla.area),
      store_name           = v_plantilla.store_name,
      is_archived          = FALSE,
      archived_at          = NULL,
      deleted_at           = NULL,
      has_pending_closure  = FALSE,
      updated_at           = NOW(),
      updated_by           = v_actor_id
    WHERE id = v_vacancy_id;

    -- Archive any previous applicants under this vcode so the reopened vacancy is clean & unoccupied
    IF v_plantilla.vcode IS NOT NULL THEN
      UPDATE public.applicants
         SET is_archived = true,
             archived_at = NOW()
       WHERE vacancy_vcode = v_plantilla.vcode
         AND COALESCE(is_archived, false) = false;
    END IF;

    RETURN v_vacancy_id;
  END IF;

  IF v_plantilla.position_id IS NOT NULL THEN
    INSERT INTO public.vacancies (
      vcode,
      account,
      position,
      account_id,
      chain_id,
      store_id,
      province_id,
      area_name,
      position_id,
      vacant_date,
      vacancy_type,
      status,
      source_plantilla_id,
      store_name,
      created_at,
      updated_at,
      created_by,
      updated_by,
      triggered_by_user_id,
      triggered_by_name,
      required_headcount
    )
    SELECT
      v_plantilla.vcode,
      v_plantilla.account,
      p.position_name,
      v_plantilla.account_id,
      v_plantilla.chain_id,
      v_plantilla.store_id,
      v_plantilla.province_id,
      COALESCE(v_plantilla.area_name_snapshot, v_plantilla.area),
      p.id,
      v_effective_vac_date,
      COALESCE(p_vacancy_type, 'Backfill'),
      'Open',
      v_plantilla.id,
      v_plantilla.store_name,
      NOW(),
      NOW(),
      v_actor_id,
      v_actor_id,
      v_actor_id,
      v_actor_name,
      1
    FROM public.positions p
    WHERE p.id = v_plantilla.position_id
    RETURNING id INTO v_vacancy_id;
  END IF;

  IF v_vacancy_id IS NULL THEN
    INSERT INTO public.vacancies (
      vcode,
      account,
      position,
      account_id,
      chain_id,
      store_id,
      province_id,
      area_name,
      position_id,
      vacant_date,
      vacancy_type,
      status,
      source_plantilla_id,
      store_name,
      created_at,
      updated_at,
      created_by,
      updated_by,
      triggered_by_user_id,
      triggered_by_name,
      required_headcount
    ) VALUES (
      v_plantilla.vcode,
      v_plantilla.account,
      COALESCE(NULLIF(TRIM(v_plantilla.position), ''), 'UNSPECIFIED'),
      v_plantilla.account_id,
      v_plantilla.chain_id,
      v_plantilla.store_id,
      v_plantilla.province_id,
      COALESCE(v_plantilla.area_name_snapshot, v_plantilla.area),
      v_plantilla.position_id,
      v_effective_vac_date,
      COALESCE(p_vacancy_type, 'Backfill'),
      'Open',
      v_plantilla.id,
      v_plantilla.store_name,
      NOW(),
      NOW(),
      v_actor_id,
      v_actor_id,
      v_actor_id,
      v_actor_name,
      1
    ) RETURNING id INTO v_vacancy_id;
  END IF;

  RETURN v_vacancy_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_plantilla_floating(
  p_plantilla_id uuid,
  p_remarks      text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '30s'
AS $function$
DECLARE
  v_row    public.plantilla;
  v_actor  uuid := public.get_current_profile_id();
BEGIN
  -- RBAC guard
  IF NOT (public.i_have_full_access() OR public.i_am_ops()) THEN
    RAISE EXCEPTION 'forbidden: Ops role required for employment status update'
      USING ERRCODE = '42501';
  END IF;

  -- Lock and fetch the plantilla row
  SELECT * INTO v_row
    FROM public.plantilla
   WHERE id = p_plantilla_id
     AND COALESCE(is_deleted, false) = false
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'plantilla record not found: %', p_plantilla_id;
  END IF;

  -- Scope guard for non-admin callers
  IF NOT public.i_have_full_access()
     AND NOT (v_row.account = ANY(public.get_my_allowed_accounts())) THEN
    RAISE EXCEPTION 'forbidden: account out of scope' USING ERRCODE = '42501';
  END IF;

  -- Employee must be Active or On Leave to go Floating
  IF v_row.status NOT IN ('Active', 'On Leave') THEN
    RAISE EXCEPTION 'employee must be Active or On Leave to set Floating (current status: %)', v_row.status;
  END IF;

  -- Update status to Inactive with Floating separation type
  UPDATE public.plantilla
  SET status            = 'Inactive',
      separation_status = 'Floating',
      inactive_at       = NOW(),
      remarks           = COALESCE(p_remarks, remarks),
      updated_by        = auth.uid(),
      updated_at        = NOW()
  WHERE id = p_plantilla_id
  RETURNING * INTO v_row;

  -- Release the employee's slot (non-blocking — same pattern as other separations)
  PERFORM public.fn_sync_slot_to_open(
    p_plantilla_id => p_plantilla_id,
    p_reason_code  => 'RESIGNED',
    p_performed_by => v_actor,
    p_source_fn    => 'set_plantilla_floating'
  );

  RETURN jsonb_build_object(
    'plantilla_id',      v_row.id,
    'status',            v_row.status,
    'separation_status', v_row.separation_status,
    'employee_no',       v_row.employee_no
  );
END;
$function$;
