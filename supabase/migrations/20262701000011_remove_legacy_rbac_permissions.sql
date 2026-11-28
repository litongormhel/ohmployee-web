-- Migration: 20262701000011_remove_legacy_rbac_permissions.sql
-- Purpose: Remove deprecated RBAC permission definitions from the permission catalog:
--   1. vacancy.vacancy.create ("add Vacancy"): vacancies are created only via HC requests,
--      store reactivation, or separation triggers; no manual vacancy-create flow exists.
--   2. plantilla.plantilla_slot.add_applicant ("Move to Plantilla"): already removed by
--      20262606000169_deprecate_dormant_rbac_definitions.sql; repeated here idempotently
--      in case any environment still carries the row.
-- Pattern mirrors 20262606000169 (null audit FK -> delete overrides -> delete matrix -> delete definitions).
-- Audit history is preserved: role_permission_audit_logs keeps denormalized module/resource/action keys.

BEGIN;

-- 1. Preserve audit trail: detach audit rows from the definitions (FK has no ON DELETE action)
UPDATE public.role_permission_audit_logs
SET permission_definition_id = NULL
WHERE permission_definition_id IN (
  SELECT id
  FROM public.role_permission_definitions
  WHERE (module_key = 'plantilla' AND resource_key = 'plantilla_slot' AND action_key = 'add_applicant')
     OR (module_key = 'vacancy'   AND resource_key = 'vacancy'        AND action_key = 'create')
);

-- 2. Remove any overrides referencing the deprecated permission definitions
DELETE FROM public.role_permission_overrides
WHERE permission_definition_id IN (
  SELECT id
  FROM public.role_permission_definitions
  WHERE (module_key = 'plantilla' AND resource_key = 'plantilla_slot' AND action_key = 'add_applicant')
     OR (module_key = 'vacancy'   AND resource_key = 'vacancy'        AND action_key = 'create')
);

-- 3. Remove matrix assignments referencing the deprecated permission definitions
DELETE FROM public.role_permission_matrix
WHERE permission_definition_id IN (
  SELECT id
  FROM public.role_permission_definitions
  WHERE (module_key = 'plantilla' AND resource_key = 'plantilla_slot' AND action_key = 'add_applicant')
     OR (module_key = 'vacancy'   AND resource_key = 'vacancy'        AND action_key = 'create')
);

-- 4. Remove the deprecated permission definitions from the catalog
DELETE FROM public.role_permission_definitions
WHERE (module_key = 'plantilla' AND resource_key = 'plantilla_slot' AND action_key = 'add_applicant')
   OR (module_key = 'vacancy'   AND resource_key = 'vacancy'        AND action_key = 'create');

COMMIT;
