
-- Service role bypasses RLS. These tables are only accessed by edge functions.
-- Add minimal policies so the linter is satisfied.

CREATE POLICY "service_role_all" ON public.push_subscriptions
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all" ON public.vapid_keys
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "service_role_all" ON public.notification_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);
