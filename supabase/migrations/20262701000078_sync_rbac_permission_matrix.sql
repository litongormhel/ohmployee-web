-- ============================================================================
-- Migration: 20262701000078_sync_rbac_permission_matrix.sql
-- Purpose: Sync public.role_permission_matrix to the approved RBAC Excel matrix
--          (53 permissions x 11 roles).
-- ============================================================================

WITH desired_matrix (module_key, perm_key, role_name, is_allowed) AS (
  SELECT v.module_key, v.perm_key, r.role_name, r.is_allowed
  FROM (VALUES
    ('access_management', 'security_event.view', true, false, false, false, false, false, false, false, false, false, false),
    ('access_management', 'temp_permission.grant', true, true, false, false, false, false, false, false, false, false, false),
    ('admin_tools', 'admin_tools.view', true, false, false, false, false, false, false, false, false, false, false),
    ('admin_tools', 'permission_matrix.view', true, false, false, false, false, false, false, false, false, false, false),
    ('admin_tools', 'permission_matrix.edit', true, false, false, false, false, false, false, false, false, false, false),
    ('admin_tools', 'archive_all.execute', true, false, false, false, false, false, false, false, false, false, false),
    ('cencom', 'cencom_data.view', true, true, true, true, true, true, true, false, false, false, false),
    ('dashboard', 'dashboard_summary.view', true, true, true, true, true, true, true, true, true, true, true),
    ('data_control', 'hr_emploc_import.execute', true, true, false, false, false, false, true, false, false, false, false),
    ('data_control', 'vacancy_import.execute', true, true, false, false, false, false, true, false, false, false, false),
    ('data_control', 'plantilla_import.execute', true, true, false, false, false, false, true, false, false, false, false),
    ('data_control', 'payroll_import.execute', true, true, false, false, false, false, true, false, false, false, false),
    ('data_control', 'mika_sync.trigger', true, true, false, false, false, false, true, false, false, false, false),
    ('deactivation', 'deactivation_request.create', true, false, true, true, true, true, true, false, false, false, false),
    ('deactivation', 'deactivation_request.process', true, false, false, false, false, false, false, false, false, true, false),
    ('governance', 'audit_log.view', true, true, false, false, false, false, true, false, false, false, false),
    ('governance', 'edit_lock.toggle', true, true, false, false, false, false, false, false, false, false, false),
    ('governance', 'permission_overrides.manage', true, true, false, false, false, false, false, false, false, false, false),
    ('governance', 'role_permission_matrix.view', true, true, false, false, false, false, true, false, false, false, false),
    ('hr_emploc', 'hr_emploc.view', true, true, true, true, true, true, true, true, false, false, false),
    ('hr_emploc', 'hr_emploc.edit', true, false, true, true, true, true, false, true, false, false, false),
    ('hr_emploc', 'deficiency.approve_correction', true, false, false, false, false, false, false, true, false, false, false),
    ('hr_emploc', 'deficiency.reject_correction', true, false, false, false, false, false, false, true, false, false, false),
    ('hr_emploc', 'import_batch.rollback', true, true, false, false, false, false, false, false, false, false, false),
    ('plantilla', 'plantilla_slot.view', true, true, true, true, true, true, true, false, false, false, true),
    ('plantilla', 'plantilla.import', true, true, false, false, false, false, true, false, false, false, false),
    ('plantilla', 'lifecycle.update_status', true, false, true, true, true, true, false, false, false, false, false),
    ('plantilla', 'schedule.update_schedule', true, false, true, true, true, true, false, false, false, false, false),
    ('plantilla', 'pool_slot.request_conversion', true, false, true, true, true, true, false, false, false, false, false),
    ('plantilla', 'reliever.request_coverage', true, false, true, true, true, true, false, false, false, false, false),
    ('plantilla', 'new_store.submit_request', true, false, true, true, true, true, false, false, false, false, false),
    ('user_management', 'user_profile.view', true, true, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_profile.create', true, false, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_profile.edit', true, true, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_session.terminate', true, false, false, false, false, false, false, false, false, false, false),
    ('user_management', 'elevated_permissions.manage', true, true, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_status.deactivate_reactivate', true, true, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_account.archive', true, false, false, false, false, false, false, false, false, false, false),
    ('user_management', 'user_password.force_reset', true, true, false, false, false, false, false, false, false, false, false),
    ('vacancy', 'vacancy.view', true, true, true, true, true, true, true, false, true, false, true),
    ('vacancy', 'vacancy.approve_closure', true, true, false, false, false, false, true, false, false, false, false),
    ('vacancy', 'vacancy.archive', true, true, false, false, false, false, false, false, false, false, false),
    ('vacancy', 'applicant.create', true, false, true, true, true, true, false, false, true, false, false),
    ('vacancy', 'applicant.endorse_to_ops', true, false, true, true, true, true, false, false, true, false, false),
    ('vacancy', 'applicant.confirm_onboard', true, false, true, true, true, true, false, false, false, false, false),
    ('vacancy', 'vacancy.import', true, true, false, false, false, false, true, false, false, false, false),
    ('vacancy', 'applicant.transfer', true, false, true, true, true, true, false, false, false, false, false),
    ('vacancy', 'vacancy.close', true, true, true, true, true, true, false, false, false, false, false),
    ('vacancy', 'applicant.edit_profile_once', true, false, true, true, true, true, false, false, false, false, false),
    ('vacancy', 'applicant.edit_hired_date', true, true, false, false, false, false, true, false, false, false, false),
    ('vacancy', 'vacancy.reopen_slot', true, true, false, false, false, false, false, false, false, false, false),
    ('vacancy', 'applicant.request_movement', true, false, true, true, true, true, false, false, false, false, false),
    ('vacancy', 'vacancy.export_dataset', true, true, false, false, false, false, true, false, false, false, false)
  ) AS v(module_key, perm_key, sa, ha, om, hrco, atl, tl, enc, hrp, rec, bo, vwr)
  CROSS JOIN LATERAL (VALUES
    ('Super Admin', v.sa),
    ('Head Admin', v.ha),
    ('Operations Manager', v.om),
    ('HRCO', v.hrco),
    ('ATL', v.atl),
    ('TL', v.tl),
    ('Encoder', v.enc),
    ('HR Personnel', v.hrp),
    ('Recruitment Team', v.rec),
    ('Back Office', v.bo),
    ('Viewer', v.vwr)
  ) AS r(role_name, is_allowed)
),
resolved AS (
  SELECT
    rl.id AS role_id,
    d.id AS permission_definition_id,
    dm.is_allowed
  FROM desired_matrix dm
  JOIN public.roles rl ON rl.role_name = dm.role_name
  JOIN public.role_permission_definitions d
    ON d.module_key = dm.module_key
   AND (d.resource_key || '.' || d.action_key) = dm.perm_key
)
INSERT INTO public.role_permission_matrix (role_id, permission_definition_id, is_allowed)
SELECT role_id, permission_definition_id, is_allowed
FROM resolved
ON CONFLICT (role_id, permission_definition_id)
DO UPDATE SET is_allowed = EXCLUDED.is_allowed;
