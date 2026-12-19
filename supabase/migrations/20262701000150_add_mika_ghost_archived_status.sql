-- Add 'Archived' status to public.possible_ghost_employees for MIKA Ghost Detection Center
-- Non-breaking: preserves all existing status values and excludes 'Archived' from open reconciliation index.

ALTER TABLE public.possible_ghost_employees
  DROP CONSTRAINT IF EXISTS possible_ghost_employees_status_check;

ALTER TABLE public.possible_ghost_employees
  ADD CONSTRAINT possible_ghost_employees_status_check
  CHECK (
    status = ANY (
      ARRAY[
        'Under Investigation'::text,
        'For Encoding'::text,
        'Cleared'::text,
        'Confirmed Ghost'::text,
        'For Termination'::text,
        'Resolved'::text,
        'Archived'::text
      ]
    )
  );

DROP INDEX IF EXISTS public.idx_ghost_open_for_reconciliation;

CREATE INDEX idx_ghost_open_for_reconciliation
  ON public.possible_ghost_employees USING btree (employee_no, ghost_type, account)
  WHERE (
    status <> ALL (
      ARRAY[
        'Resolved'::text,
        'Cleared'::text,
        'Confirmed Ghost'::text,
        'For Termination'::text,
        'Archived'::text
      ]
    )
  );
