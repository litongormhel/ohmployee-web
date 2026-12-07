-- OHMni Role-Based Daily Rate Limiting: usage logs table & RLS
CREATE TABLE IF NOT EXISTS public.ohmni_usage_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'Ops',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ohmni_usage_logs_user_created
  ON public.ohmni_usage_logs (user_id, created_at DESC);

ALTER TABLE public.ohmni_usage_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ohmni_usage_logs FROM PUBLIC, anon;
GRANT SELECT, INSERT ON TABLE public.ohmni_usage_logs TO authenticated;

DROP POLICY IF EXISTS ohmni_usage_logs_select_own ON public.ohmni_usage_logs;
CREATE POLICY ohmni_usage_logs_select_own
  ON public.ohmni_usage_logs
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS ohmni_usage_logs_insert_own ON public.ohmni_usage_logs;
CREATE POLICY ohmni_usage_logs_insert_own
  ON public.ohmni_usage_logs
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT auth.uid()) = user_id);
