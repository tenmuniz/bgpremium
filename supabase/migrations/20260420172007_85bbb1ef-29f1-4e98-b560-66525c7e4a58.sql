-- WhatsApp recipients table
CREATE TABLE public.whatsapp_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.whatsapp_recipients ENABLE ROW LEVEL SECURITY;

-- App has no auth; allow anon full access (same pattern as other tables managed via edge functions)
CREATE POLICY "service_role_all" ON public.whatsapp_recipients
  FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "anon_read" ON public.whatsapp_recipients
  FOR SELECT TO anon USING (true);

-- Log of WhatsApp send attempts
CREATE TABLE public.whatsapp_send_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bg_date TEXT NOT NULL,
  bg_title TEXT,
  recipient_phone TEXT NOT NULL,
  recipient_name TEXT,
  success BOOLEAN NOT NULL,
  error_message TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.whatsapp_send_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service_role_all" ON public.whatsapp_send_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);