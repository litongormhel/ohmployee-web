-- Backfill missing reviewed_at and reviewed_by_name on finalized headcount_requests.
-- Audit invariant: preserve approver display name snapshots even if the approver
-- account is later archived or deleted (no is_active / archived_at filter).

-- 1. Backfill from public.audit_logs where available.
WITH latest_audit AS (
  SELECT DISTINCT ON (al.record_id)
    al.record_id,
    al."timestamp" AS audit_at,
    COALESCE(
      NULLIF(BTRIM(up.full_name), ''),
      NULLIF(BTRIM(up.email), ''),
      NULLIF(BTRIM(al.role), '')
    ) AS actor_display_name
  FROM public.audit_logs al
  LEFT JOIN public.users_profile up
    ON up.id = al.actor_id
  WHERE al.module IN ('headcount_requests', 'approvals', 'headcount')
    AND al.action::text IN ('UPDATE', 'APPROVE', 'REJECT')
  ORDER BY al.record_id, al."timestamp" DESC
)
UPDATE public.headcount_requests hr
SET
  reviewed_at = COALESCE(hr.reviewed_at, la.audit_at),
  reviewed_by_name = COALESCE(NULLIF(BTRIM(hr.reviewed_by_name), ''), la.actor_display_name)
FROM latest_audit la
WHERE hr.id = la.record_id
  AND LOWER(COALESCE(hr.status, '')) IN (
    'approved',
    'completed',
    'approved_pending_vcode',
    'rejected',
    'cancelled'
  )
  AND (hr.reviewed_at IS NULL OR NULLIF(BTRIM(hr.reviewed_by_name), '') IS NULL);

-- 2. Fallback reviewed_at from row timestamps for legacy rows without audit_logs.
UPDATE public.headcount_requests hr
SET
  reviewed_at = COALESCE(hr.updated_at, hr.requested_at, hr.created_at)
WHERE LOWER(COALESCE(hr.status, '')) IN (
    'approved',
    'completed',
    'approved_pending_vcode',
    'rejected',
    'cancelled'
  )
  AND hr.reviewed_at IS NULL;
