-- ============================================================================
-- Migration: 20262701000077_remove_obsolete_plantilla_slot_transfer_permission.sql
-- Purpose: Remove obsolete plantilla_slot.transfer permission definition
--          (HR Emploc -> Plantilla transfer is now automatic).
-- ============================================================================

DELETE FROM public.role_permission_matrix
WHERE permission_definition_id IN (
  SELECT id
  FROM public.role_permission_definitions
  WHERE module_key = 'plantilla'
    AND resource_key = 'plantilla_slot'
    AND action_key = 'transfer'
);

DELETE FROM public.role_permission_definitions
WHERE module_key = 'plantilla'
  AND resource_key = 'plantilla_slot'
  AND action_key = 'transfer';
