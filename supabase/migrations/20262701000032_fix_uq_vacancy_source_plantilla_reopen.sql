-- Migration: 20262701000032_fix_uq_vacancy_source_plantilla_reopen.sql
-- Description: Scope uq_vacancy_source_plantilla to Open vacancies only so an employee who was
--              previously Floating/Separated, re-assigned to a store, and tagged Floating again
--              does not collide with historical Filled/Closed vacancy records.

ALTER TABLE public.vacancies
  DROP CONSTRAINT IF EXISTS uq_vacancy_source_plantilla;

DROP INDEX IF EXISTS public.uq_vacancy_source_plantilla;

CREATE UNIQUE INDEX uq_vacancy_source_plantilla
  ON public.vacancies USING btree (source_plantilla_id)
  WHERE (source_plantilla_id IS NOT NULL AND LOWER(status) = 'open');
