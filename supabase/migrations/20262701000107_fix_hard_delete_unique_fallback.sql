-- Handle unique_violation when reassigning NOT NULL FKs to the executing Super Admin
-- by deleting the duplicate row for the target user.

CREATE OR REPLACE FUNCTION public.fn_hard_delete_user_account(
  p_profile_id UUID
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_caller_id         UUID;
  v_caller_profile_id UUID;
  v_caller_level      INT;
  v_target_name       TEXT;
  v_target_email      TEXT;
  v_target_role       TEXT;
  v_auth_user_id      UUID;
  v_fk                RECORD;
  v_target_val        UUID;
  v_reassign_val      UUID;
BEGIN
  v_caller_id := auth.uid();

  -- ── Auth: Super Admin (role_level >= 100) only ────────────────────────────
  SELECT up.id, r.role_level
    INTO v_caller_profile_id, v_caller_level
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.auth_user_id = v_caller_id
     AND up.is_active = TRUE
     AND up.archived_at IS NULL;

  IF COALESCE(v_caller_level, 0) < 100 THEN
    RAISE EXCEPTION 'unauthorized: requires Super Admin'
      USING ERRCODE = '42501';
  END IF;

  -- ── Fetch target (locked FOR UPDATE) ──────────────────────────────────────
  SELECT up.full_name, up.email, up.auth_user_id, r.role_name
    INTO v_target_name, v_target_email, v_auth_user_id, v_target_role
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
   WHERE up.id = p_profile_id
   FOR UPDATE OF up;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user profile not found: %', p_profile_id
      USING ERRCODE = 'P0002';
  END IF;

  -- ── Guard: self-delete blocked ────────────────────────────────────────────
  IF v_auth_user_id = v_caller_id THEN
    RAISE EXCEPTION 'cannot hard delete your own account'
      USING ERRCODE = '42501';
  END IF;

  -- ── Guard: cannot delete the last active Super Admin (serialized) ─────────
  IF v_target_role IN ('Super Admin', 'superAdmin', 'super_admin') THEN
    PERFORM pg_advisory_xact_lock(hashtext('ohmployee:super_admin_quorum'));

    IF (
      SELECT COUNT(*) FROM public.users_profile up2
      JOIN public.roles r2 ON r2.id = up2.role_id
      WHERE r2.role_name IN ('Super Admin', 'superAdmin', 'super_admin')
        AND up2.is_active = TRUE
        AND up2.archived_at IS NULL
        AND up2.id <> p_profile_id
    ) = 0 THEN
      RAISE EXCEPTION 'cannot delete the last active Super Admin'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  -- ── Audit before deletion ─────────────────────────────────────────────────
  INSERT INTO public.audit_logs (actor_id, module, action, record_id, old_data, new_data)
  VALUES (
    v_caller_id,
    'User Management',
    'ARCHIVE_USER'::audit_action,
    p_profile_id,
    jsonb_build_object('full_name', v_target_name, 'email', v_target_email, 'role', v_target_role),
    jsonb_build_object('hard_deleted', TRUE, 'full_name', v_target_name, 'email', v_target_email)
  );

  -- ── Dynamically detach/clean/reassign all FK references ───────────────────
  FOR v_fk IN
    SELECT
      ns.nspname AS schema_name,
      cls.relname AS table_name,
      att.attname AS column_name,
      att.attnotnull AS is_not_null,
      ref_ns.nspname || '.' || ref_cls.relname AS ref_table
    FROM pg_constraint con
    JOIN pg_class cls ON cls.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = cls.relnamespace
    JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ANY(con.conkey)
    JOIN pg_class ref_cls ON ref_cls.oid = con.confrelid
    JOIN pg_namespace ref_ns ON ref_ns.oid = ref_cls.relnamespace
    WHERE con.contype = 'f'
      AND (
        (ref_ns.nspname = 'public' AND ref_cls.relname = 'users_profile')
        OR (ref_ns.nspname = 'auth' AND ref_cls.relname = 'users')
      )
      AND NOT (ns.nspname = 'auth' AND cls.relname = 'users')
  LOOP
    v_target_val := CASE
      WHEN v_fk.ref_table = 'public.users_profile' THEN p_profile_id
      ELSE v_auth_user_id
    END;
    v_reassign_val := CASE
      WHEN v_fk.ref_table = 'public.users_profile' THEN v_caller_profile_id
      ELSE v_caller_id
    END;

    IF v_target_val IS NOT NULL THEN
      IF v_fk.schema_name = 'public' AND v_fk.table_name = 'users_profile' THEN
        IF NOT v_fk.is_not_null THEN
          EXECUTE format(
            'UPDATE public.users_profile SET %I = NULL WHERE %I = $1 AND id <> $2',
            v_fk.column_name, v_fk.column_name
          ) USING v_target_val, p_profile_id;
        END IF;
      ELSIF v_fk.table_name IN (
        'user_scopes',
        'user_sessions',
        'notifications',
        'temporary_group_overrides',
        'push_tokens',
        'user_devices'
      ) THEN
        EXECUTE format(
          'DELETE FROM %I.%I WHERE %I = $1',
          v_fk.schema_name, v_fk.table_name, v_fk.column_name
        ) USING v_target_val;
      ELSIF v_fk.is_not_null THEN
        BEGIN
          EXECUTE format(
            'UPDATE %I.%I SET %I = $1 WHERE %I = $2',
            v_fk.schema_name, v_fk.table_name, v_fk.column_name, v_fk.column_name
          ) USING v_reassign_val, v_target_val;
        EXCEPTION
          WHEN unique_violation THEN
            EXECUTE format(
              'DELETE FROM %I.%I WHERE %I = $1',
              v_fk.schema_name, v_fk.table_name, v_fk.column_name
            ) USING v_target_val;
        END;
      ELSE
        EXECUTE format(
          'UPDATE %I.%I SET %I = NULL WHERE %I = $1',
          v_fk.schema_name, v_fk.table_name, v_fk.column_name, v_fk.column_name
        ) USING v_target_val;
      END IF;
    END IF;
  END LOOP;

  -- ── Hard delete profile & auth user ───────────────────────────────────────
  DELETE FROM public.users_profile
   WHERE id = p_profile_id;

  IF v_auth_user_id IS NOT NULL THEN
    DELETE FROM auth.users
     WHERE id = v_auth_user_id;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_hard_delete_user_account(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fn_hard_delete_user_account(uuid) TO authenticated;
