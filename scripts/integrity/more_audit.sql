-- "More" module read-only integrity audit (DRAFT — not executed)
-- Scope: Users & Access (users_profile, roles, user_scopes, temp_permission_overrides,
-- acting_sessions, account_requests), Org Config (groups, accounts, stores),
-- Data Control (mika_import_logs, possible_ghost_employees).
SELECT check_id, description, anomaly_count FROM (
  -- 4. Users, roles & scopes
  SELECT '4a' AS check_id, 'User profile with missing role_id reference' AS description, count(*) AS anomaly_count
  FROM public.users_profile up
  WHERE up.role_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.roles r WHERE r.id = up.role_id)
  UNION ALL
  SELECT '4b', 'User profile role text drifts from roles.role_name', count(*)
  FROM public.users_profile up JOIN public.roles r ON r.id = up.role_id
  WHERE up.role IS NOT NULL AND lower(up.role) <> lower(r.role_name)
  UNION ALL
  SELECT '4c', 'Active user_scope on missing/deactivated user', count(*)
  FROM public.user_scopes us
  WHERE us.is_active IS TRUE AND NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = us.user_id AND up.is_active IS TRUE)
  UNION ALL
  SELECT '4d', 'Active user_scope on missing/archived group or account', count(*)
  FROM public.user_scopes us
  WHERE us.is_active IS TRUE AND (
    (us.group_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.groups g WHERE g.id = us.group_id AND g.is_archived IS NOT TRUE))
    OR (us.account_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = us.account_id AND a.is_archived IS NOT TRUE)))
  UNION ALL
  SELECT '4e', 'Active user_scope tied to revoked/expired temp override', count(*)
  FROM public.user_scopes us JOIN public.temp_permission_overrides t ON t.id = us.temp_override_id
  WHERE us.is_active IS TRUE AND (t.is_active IS NOT TRUE OR t.revoked_at IS NOT NULL OR t.expires_at < now())
  UNION ALL
  SELECT '4f', 'Temp override still active but expired or revoked', count(*)
  FROM public.temp_permission_overrides t
  WHERE t.is_active IS TRUE AND (t.expires_at < now() OR t.revoked_at IS NOT NULL)
  UNION ALL
  SELECT '4g', 'Acting session active but expired/ended or user inactive', count(*)
  FROM public.acting_sessions s
  WHERE s.is_active IS TRUE AND (s.ended_at IS NOT NULL OR s.expires_at < now()
    OR NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = s.user_id AND up.is_active IS TRUE))
  UNION ALL
  SELECT '4h', 'Approved account request with no matching user profile', count(*)
  FROM public.account_requests ar
  WHERE lower(coalesce(ar.status::text, '')) = 'approved'
    AND NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.auth_user_id = ar.auth_user_id)

  -- 5. Org configuration (groups / accounts / stores)
  UNION ALL
  SELECT '5a', 'Duplicate group_code among non-archived groups', count(*)
  FROM (SELECT lower(group_code) FROM public.groups WHERE is_archived IS NOT TRUE AND group_code IS NOT NULL GROUP BY lower(group_code) HAVING count(*) > 1) d
  UNION ALL
  SELECT '5b', 'Active account on missing/archived group', count(*)
  FROM public.accounts a
  WHERE a.is_active IS TRUE AND a.is_archived IS NOT TRUE
    AND NOT EXISTS (SELECT 1 FROM public.groups g WHERE g.id = a.group_id AND g.is_archived IS NOT TRUE)
  UNION ALL
  SELECT '5c', 'Active account with OM/ATL/HRCO user missing or deactivated', count(*)
  FROM public.accounts a
  WHERE a.is_active IS TRUE AND a.is_archived IS NOT TRUE AND EXISTS (
    SELECT 1 FROM unnest(ARRAY[a.om_user_id, a.atl_user_id, a.hrco_user_id]) u(uid)
    WHERE u.uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = u.uid AND up.is_active IS TRUE))
  UNION ALL
  SELECT '5d', 'Active store on missing/archived/inactive account', count(*)
  FROM public.stores st
  WHERE st.is_active IS TRUE AND st.is_archived IS NOT TRUE
    AND NOT EXISTS (SELECT 1 FROM public.accounts a WHERE a.id = st.account_id AND a.is_archived IS NOT TRUE AND a.is_active IS TRUE)
  UNION ALL
  SELECT '5e', 'Store group_id drifts from its account group_id', count(*)
  FROM public.stores st JOIN public.accounts a ON a.id = st.account_id
  WHERE st.is_archived IS NOT TRUE AND st.group_id IS DISTINCT FROM a.group_id
  UNION ALL
  SELECT '5f', 'Active store with OM/HRCO user missing or deactivated', count(*)
  FROM public.stores st
  WHERE st.is_active IS TRUE AND st.is_archived IS NOT TRUE AND EXISTS (
    SELECT 1 FROM unnest(ARRAY[st.om_user_id, st.hrco_user_id]) u(uid)
    WHERE u.uid IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = u.uid AND up.is_active IS TRUE))

  -- 6. Data Control
  UNION ALL
  SELECT '6a', 'Ghost record linked to missing MIKA import log', count(*)
  FROM public.possible_ghost_employees pg
  WHERE pg.import_log_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.mika_import_logs l WHERE l.id = pg.import_log_id)
  UNION ALL
  SELECT '6b', 'Open ghost record assigned to missing/deactivated encoder', count(*)
  FROM public.possible_ghost_employees pg
  WHERE pg.resolved_at IS NULL AND pg.is_archived IS NOT TRUE AND pg.assigned_encoder_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = pg.assigned_encoder_id AND up.is_active IS TRUE)
) results ORDER BY check_id;
