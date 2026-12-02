-- Migration: 20262701000049_fix_temp_override_expiry_user_scopes_cleanup.sql
-- Created: 2026-12-02T00:00:00.000Z
-- Description: ensure expired/revoked temporary permission overrides no longer
--   grant access through orphaned public.user_scopes rows. grant_temp_permission_override
--   writes scopes into public.user_scopes, but expire_temp_overrides only flipped
--   is_active = false and left those rows behind, so get_my_allowed_account_ids()
--   and get_effective_account_ids() kept resolving the expired accounts.
--
-- Changes (mirrors the existing revoke_temp_permission_override cleanup logic):
--   1. fn_cleanup_temp_override_user_scopes(): shared, idempotent cleanup helper.
--   2. trg_temp_override_deactivate_cleanup: fires on any is_active -> false flip.
--   3. expire_temp_overrides(): now also removes the temp-added user_scopes rows.
--   4. One-time backfill for already-expired (non-revoked) overrides.

BEGIN;

-- ── 1. Shared cleanup helper ────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_cleanup_temp_override_user_scopes(
  p_user_id             uuid,
  p_override_id         uuid,
  p_additional_groups   text[],
  p_additional_accounts uuid[],
  p_override_created    timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_group_name text;
  v_group_id   uuid;
  v_acc_id     uuid;
  v_covered    boolean;
BEGIN
  IF COALESCE(array_length(p_additional_accounts, 1), 0) > 0 THEN
    -- Account-specific override: remove only the temp-added account scopes.
    FOREACH v_acc_id IN ARRAY p_additional_accounts LOOP
      SELECT EXISTS (
        SELECT 1
          FROM public.temp_permission_overrides t
         WHERE t.user_id = p_user_id
           AND t.id <> p_override_id
           AND t.is_active = true
           AND (t.expires_at IS NULL OR t.expires_at > NOW())
           AND t.revoked_at IS NULL
           AND v_acc_id = ANY(t.additional_accounts)
      ) INTO v_covered;

      IF NOT v_covered THEN
        DELETE FROM public.user_scopes
         WHERE user_id    = p_user_id
           AND account_id = v_acc_id
           AND created_at >= p_override_created;
      END IF;
    END LOOP;
  ELSE
    -- Group-wide override: remove the temp-added group-level scopes.
    FOREACH v_group_name IN ARRAY COALESCE(p_additional_groups, '{}'::text[]) LOOP
      SELECT id INTO v_group_id
        FROM public.groups
       WHERE group_name = v_group_name
       LIMIT 1;

      CONTINUE WHEN v_group_id IS NULL;

      SELECT EXISTS (
        SELECT 1
          FROM public.temp_permission_overrides t
         WHERE t.user_id = p_user_id
           AND t.id <> p_override_id
           AND t.is_active = true
           AND (t.expires_at IS NULL OR t.expires_at > NOW())
           AND t.revoked_at IS NULL
           AND (t.additional_accounts IS NULL OR array_length(t.additional_accounts, 1) = 0)
           AND v_group_name = ANY(t.additional_groups)
      ) INTO v_covered;

      IF NOT v_covered THEN
        DELETE FROM public.user_scopes
         WHERE user_id    = p_user_id
           AND group_id   = v_group_id
           AND account_id IS NULL
           AND created_at >= p_override_created;
      END IF;
    END LOOP;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) IS
  'Removes temp-added public.user_scopes rows for an override once it is expired/revoked and not covered by another active override.';

REVOKE EXECUTE ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_cleanup_temp_override_user_scopes(uuid, uuid, text[], uuid[], timestamptz) TO service_role;

-- ── 2. Deactivation trigger (works for expire, revoke, and manual flips) ────
CREATE OR REPLACE FUNCTION public.trg_temp_override_deactivate_cleanup()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.is_active = false AND (OLD.is_active IS DISTINCT FROM false) THEN
    PERFORM public.fn_cleanup_temp_override_user_scopes(
      NEW.user_id,
      NEW.id,
      NEW.additional_groups,
      NEW.additional_accounts,
      NEW.created_at
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_temp_override_deactivate_cleanup() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_temp_override_deactivate_cleanup ON public.temp_permission_overrides;
CREATE TRIGGER trg_temp_override_deactivate_cleanup
  AFTER UPDATE OF is_active ON public.temp_permission_overrides
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_temp_override_deactivate_cleanup();

-- ── 3. Make expire_temp_overrides self-contained ────────────────────────────
CREATE OR REPLACE FUNCTION public.expire_temp_overrides()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT id, user_id, additional_groups, additional_accounts, created_at
      FROM public.temp_permission_overrides
     WHERE is_active = true
       AND expires_at < NOW()
  LOOP
    UPDATE public.temp_permission_overrides
       SET is_active = false
     WHERE id = r.id;

    -- Idempotent safety net in case the deactivation trigger is unavailable.
    PERFORM public.fn_cleanup_temp_override_user_scopes(
      r.user_id, r.id, r.additional_groups, r.additional_accounts, r.created_at
    );
  END LOOP;
END;
$$;

-- ── 4. One-time backfill for already-expired overrides ──────────────────────
SELECT public.expire_temp_overrides();

DO $$
DECLARE
  r record;
BEGIN
  -- Overrides already flipped inactive by a prior run, but still non-revoked.
  FOR r IN
    SELECT id, user_id, additional_groups, additional_accounts, created_at
      FROM public.temp_permission_overrides
     WHERE revoked_at IS NULL
       AND expires_at < NOW()
  LOOP
    PERFORM public.fn_cleanup_temp_override_user_scopes(
      r.user_id, r.id, r.additional_groups, r.additional_accounts, r.created_at
    );
  END LOOP;
END $$;

COMMIT;
