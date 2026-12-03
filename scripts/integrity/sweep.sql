SELECT check_id, description, anomaly_count FROM (
  SELECT '1a' AS check_id, 'CENCOM group snapshot with missing/deleted group' AS description, count(*) AS anomaly_count
  FROM public.cencom_weekly_snapshots s
  WHERE s.snapshot_type = 'group' AND (s.group_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.groups g WHERE g.id = s.group_id))
  UNION ALL
  SELECT '1b', 'CENCOM weeks with group rows but no aggregate row', count(*)
  FROM (SELECT DISTINCT snapshot_date FROM public.cencom_weekly_snapshots WHERE snapshot_type = 'group') w
  WHERE NOT EXISTS (SELECT 1 FROM public.cencom_weekly_snapshots a WHERE a.snapshot_date = w.snapshot_date AND a.snapshot_type = 'aggregate' AND a.group_id IS NULL)
  UNION ALL
  SELECT '1c', 'CENCOM duplicate snapshot keys (week + type + group)', count(*)
  FROM (SELECT snapshot_date, snapshot_type, group_id FROM public.cencom_weekly_snapshots GROUP BY snapshot_date, snapshot_type, group_id HAVING count(*) > 1) d
  UNION ALL
  SELECT '1d', 'CENCOM type/group mismatch (aggregate w/ group_id)', count(*)
  FROM public.cencom_weekly_snapshots WHERE snapshot_type = 'aggregate' AND group_id IS NOT NULL
  UNION ALL
  SELECT '2a', 'Ack linked to missing user', count(*)
  FROM public.announcement_acknowledgements ack
  WHERE NOT EXISTS (SELECT 1 FROM public.users_profile up WHERE up.id = ack.user_id)
  UNION ALL
  SELECT '2b', 'Ack linked to missing announcement', count(*)
  FROM public.announcement_acknowledgements ack
  WHERE NOT EXISTS (SELECT 1 FROM public.announcements an WHERE an.id = ack.announcement_id)
  UNION ALL
  SELECT '2c', 'Ack from deactivated user (is_active = false)', count(*)
  FROM public.announcement_acknowledgements ack
  JOIN public.users_profile up ON up.id = ack.user_id WHERE up.is_active IS FALSE
  UNION ALL
  SELECT '3a', 'Active attachment with missing parent HR Emploc', count(*)
  FROM public.hr_emploc_correction_attachments att
  WHERE att.is_deleted = false AND att.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM public.hr_emploc he WHERE he.id = att.hr_emploc_id)
  UNION ALL
  SELECT '3b', 'Active attachment on soft-deleted/archived/backed-out HR Emploc', count(*)
  FROM public.hr_emploc_correction_attachments att
  JOIN public.hr_emploc he ON he.id = att.hr_emploc_id
  WHERE att.is_deleted = false AND att.deleted_at IS NULL AND (he.deleted_at IS NOT NULL OR he.is_archived IS TRUE OR lower(coalesce(he.hr_status, '')) IN ('backout', 'backed out', 'back out') OR lower(coalesce(he.status, '')) IN ('backout', 'backed out', 'back out'))
) results ORDER BY check_id;
