-- Cleanup limbo pending approvals and stale hr_emploc rows
-- 1. Reject pending requests pointing to missing/archived parent records
-- 2. Reject stale pending requests older than 60 days
-- 3. Archive non-onboarded hr_emploc rows whose applicant is already archived

-- 1a. employee_deactivation_requests pointing to missing/archived plantilla
UPDATE public.employee_deactivation_requests edr
SET status = 'Rejected'
WHERE edr.status ILIKE 'pending%'
  AND edr.plantilla_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.plantilla p
    WHERE p.id = edr.plantilla_id
      AND p.is_archived = false
  );

-- 1b. applicant_profile_edit_requests pointing to missing/archived applicants
UPDATE public.applicant_profile_edit_requests aper
SET
  status = 'Rejected',
  reviewer_remarks = CASE
    WHEN COALESCE(aper.reviewer_remarks, '') = '' THEN 'Auto-rejected: Parent record no longer exists'
    ELSE aper.reviewer_remarks || ' | Auto-rejected: Parent record no longer exists'
  END
WHERE aper.status ILIKE 'pending%'
  AND NOT EXISTS (
    SELECT 1
    FROM public.applicants app
    WHERE app.id = aper.applicant_id
      AND app.is_archived = false
  );

-- 2a. Stale account_requests (>60 days)
UPDATE public.account_requests
SET
  status = 'rejected',
  rejection_reason = CASE
    WHEN COALESCE(rejection_reason, '') = '' THEN 'Auto-rejected: Stale request (>60 days)'
    ELSE rejection_reason || ' | Auto-rejected: Stale request (>60 days)'
  END
WHERE status::text ILIKE 'pending%'
  AND created_at < NOW() - INTERVAL '60 days';

-- 2b. Stale workforce_assignment_requests (>60 days)
-- Disable trg_rnw_reliever_decided during bulk cleanup to avoid legacy trigger column error (full_name)
ALTER TABLE public.workforce_assignment_requests DISABLE TRIGGER trg_rnw_reliever_decided;

UPDATE public.workforce_assignment_requests
SET
  status = 'Rejected',
  rejection_reason = CASE
    WHEN COALESCE(rejection_reason, '') = '' THEN 'Auto-rejected: Stale request (>60 days)'
    ELSE rejection_reason || ' | Auto-rejected: Stale request (>60 days)'
  END
WHERE status ILIKE 'pending%'
  AND created_at < NOW() - INTERVAL '60 days';

ALTER TABLE public.workforce_assignment_requests ENABLE TRIGGER trg_rnw_reliever_decided;

-- 2c. Stale headcount_requests (>60 days)
UPDATE public.headcount_requests
SET
  status = 'rejected',
  reviewer_remarks = CASE
    WHEN COALESCE(reviewer_remarks, '') = '' THEN 'Auto-rejected: Stale request (>60 days)'
    ELSE reviewer_remarks || ' | Auto-rejected: Stale request (>60 days)'
  END
WHERE status ILIKE 'pending%'
  AND created_at < NOW() - INTERVAL '60 days';

-- 2d. Stale vacancy_requests (>60 days)
UPDATE public.vacancy_requests
SET
  status = 'Rejected',
  reviewer_remarks = CASE
    WHEN COALESCE(reviewer_remarks, '') = '' THEN 'Auto-rejected: Stale request (>60 days)'
    ELSE reviewer_remarks || ' | Auto-rejected: Stale request (>60 days)'
  END
WHERE status ILIKE 'pending%'
  AND created_at < NOW() - INTERVAL '60 days';

-- 2e. Stale vacancy_closure_requests (>60 days)
UPDATE public.vacancy_closure_requests
SET
  status = 'Rejected',
  reviewer_remarks = CASE
    WHEN COALESCE(reviewer_remarks, '') = '' THEN 'Auto-rejected: Stale request (>60 days)'
    ELSE reviewer_remarks || ' | Auto-rejected: Stale request (>60 days)'
  END
WHERE status ILIKE 'pending%'
  AND created_at < NOW() - INTERVAL '60 days';

-- 3. Archive non-onboarded hr_emploc rows whose applicant is already archived
UPDATE public.hr_emploc h
SET
  is_archived = true,
  deleted_at = COALESCE(h.deleted_at, NOW())
WHERE h.is_archived = false
  AND h.status IN ('Pending Emploc', 'Ready for Plantilla', 'For Compliance')
  AND h.applicant_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM public.applicants app
    WHERE app.id = h.applicant_id
      AND app.is_archived = true
  );
