-- Idempotent cleanup for the final remaining PROD ADR row:
-- Close the extra 'open' slot on VCTG2_0003 matched via stores.vcode = 'VCTG2_0003'

BEGIN;

UPDATE public.plantilla_slots s
SET slot_status         = 'closed',
    closure_reason_code = 'HC_REDUCTION',
    closed_at           = COALESCE(s.closed_at, now()),
    updated_at          = now()
FROM public.stores st
WHERE s.store_id = st.id
  AND st.vcode = 'VCTG2_0003'
  AND s.slot_status = 'open';

COMMIT;
