-- Fix notifications RLS: scope SELECT and UPDATE strictly to recipient_user_id = auth.uid()
-- Previously, `OR (SELECT i_have_full_access())` allowed Super Admins to see and update
-- every other recipient's notification rows (causing duplicate/N-recipient fanout in their feed).

DROP POLICY IF EXISTS notif_select_own ON public.notifications;
CREATE POLICY notif_select_own
  ON public.notifications
  FOR SELECT
  TO authenticated
  USING (recipient_user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS notif_update_own ON public.notifications;
CREATE POLICY notif_update_own
  ON public.notifications
  FOR UPDATE
  TO authenticated
  USING (recipient_user_id = (SELECT auth.uid()))
  WITH CHECK (recipient_user_id = (SELECT auth.uid()));
