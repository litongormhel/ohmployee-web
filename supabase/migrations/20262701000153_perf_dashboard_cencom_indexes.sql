-- Targeted partial indexes to reduce cold-cache latency on Dashboard and CENCOM views
-- (vw_slot_derived_vacancy_shadow, v_cencom_group_allocation_kpi, v_account_allocation_kpi, fn_dashboard_metrics)

CREATE INDEX IF NOT EXISTS idx_vacancies_active_vcode
  ON public.vacancies (vcode, status)
  WHERE deleted_at IS NULL AND NOT COALESCE(is_archived, false);

CREATE INDEX IF NOT EXISTS idx_coverage_groups_active_id
  ON public.coverage_groups (id)
  WHERE archived_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_plantilla_active_status_account
  ON public.plantilla (account_id, status)
  WHERE NOT is_deleted AND NOT is_archived;
