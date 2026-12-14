-- Fix: Only treat user_scopes.group_id as a group-wide HRCO scope when account_id IS NULL.
-- Account-scoped rows (account_id IS NOT NULL) also store their parent group_id, which previously
-- caused account-scoped HRCOs to project onto every account in the same group.

CREATE OR REPLACE FUNCTION public.get_all_account_group_hrcos_map()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result jsonb;
BEGIN
  WITH hrco_users AS (
    SELECT
      up.id AS profile_id,
      up.full_name,
      up.email,
      up.hrco_global_visibility,
      array_remove(array_agg(DISTINCT us.account_id), NULL) AS account_ids,
      array_remove(array_agg(DISTINCT CASE WHEN us.account_id IS NULL THEN us.group_id END), NULL) AS group_ids
    FROM public.users_profile up
    JOIN public.roles r ON r.id = up.role_id
    LEFT JOIN public.user_scopes us ON us.user_id = up.id
    WHERE r.role_name = 'HRCO'
      AND coalesce(up.is_active, true) = true
      AND up.archived_at IS NULL
    GROUP BY up.id, up.full_name, up.email, up.hrco_global_visibility
  )
  SELECT jsonb_agg(
    jsonb_build_object(
      'profile_id', hu.profile_id,
      'full_name', hu.full_name,
      'email', hu.email,
      'hrco_global_visibility', hu.hrco_global_visibility,
      'account_ids', hu.account_ids,
      'group_ids', hu.group_ids
    )
  )
  INTO v_result
  FROM hrco_users hu;

  RETURN coalesce(v_result, '[]'::jsonb);
END;
$$;

REVOKE ALL ON FUNCTION public.get_all_account_group_hrcos_map() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_all_account_group_hrcos_map() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_all_account_group_hrcos_map() TO authenticated;
