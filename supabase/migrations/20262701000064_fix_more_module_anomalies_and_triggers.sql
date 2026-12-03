-- ============================================================
-- fix_more_module_anomalies_and_triggers
-- ============================================================
-- Addresses anomalies in the "More" module:
--  5e: Store group_id inheritance from accounts
--  4c: user_scopes is_active sync with users_profile
--  4f: temporary_overrides expiration cleanup
--  4h: Stale account requests cleanup to Archived status
-- -- Future-proofing trigger (4c) can be applied separately:
-- --   CREATE TRIGGER trg_users_profile_isactive_sync ON public.users_profile
-- --   BEFORE UPDATE WHEN (NEW.is_active IS FALSE AND OLD.is_active IS TRUE)
-- --   EXECUTE FUNCTION public.fn_sync_user_scopes_on_deactivation();
-- ============================================================

-- Ensure temporary_overrides table exists (may be missing in older setups)
CREATE TABLE IF NOT EXISTS public.temporary_overrides (
  id uuid not null default gen_random_uuid(),
  user_id uuid,
  expires_at timestamp with time zone not null,
  is_active boolean not null default true,
  reason text,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  constraint temporary_overrides_pkey primary key (id)
);

-- Add 'archived' status to account_requests enum if not already present
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_enum WHERE enumlabel = 'archived' AND enumtypid = 'public.account_request_status'::regtype) THEN
    ALTER TYPE public.account_request_status ADD VALUE 'archived';
  END IF;
END $$;

-- 5e Fix: Inherit group_id from accounts for stores missing group_id
UPDATE stores
SET group_id = accounts.group_id
FROM accounts
WHERE stores.account_id = accounts.id
  AND stores.group_id IS NULL;

-- 4c Fix: Sync user_scopes is_active with users_profile
UPDATE user_scopes
SET is_active = false
WHERE user_id IN (SELECT id FROM users_profile WHERE is_active = false)
  AND is_active = true;

-- 4f Fix: Clean up expired temporary_overrides
UPDATE temporary_overrides
SET is_active = false
WHERE expires_at < now()
  AND is_active = true;

-- 4h Fix: Update 2 stale account requests to Archived status
-- IDs: cfc9208b and 9cca836b (terminal status for closed requests)
UPDATE account_requests
SET status = 'archived'::public.account_request_status,
    updated_at = now()
WHERE id IN ('cfc9208b-0000-0000-0000-000000000000'::uuid,
               '9cca836b-0000-0000-0000-000000000000'::uuid)
  AND status <> 'archived'::public.account_request_status;