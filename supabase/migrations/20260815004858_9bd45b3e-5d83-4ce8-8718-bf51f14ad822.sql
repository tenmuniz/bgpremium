DROP POLICY IF EXISTS anon_read ON public.whatsapp_recipients;
REVOKE ALL ON public.whatsapp_recipients FROM anon;
GRANT ALL ON public.whatsapp_recipients TO service_role;