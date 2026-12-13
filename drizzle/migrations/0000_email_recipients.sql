-- Destinatários de e-mail (além do WhatsApp)
CREATE TABLE public.email_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Evita cadastrar o mesmo e-mail duas vezes (ignora maiúsculas/minúsculas)
CREATE UNIQUE INDEX email_recipients_email_key ON public.email_recipients (lower(email));

ALTER TABLE public.email_recipients ENABLE ROW LEVEL SECURITY;

-- Somente as Edge Functions (service_role) acessam esta tabela.
CREATE POLICY "service_role_all" ON public.email_recipients
  FOR ALL TO service_role USING (true) WITH CHECK (true);

REVOKE ALL ON public.email_recipients FROM anon, authenticated;
GRANT ALL ON public.email_recipients TO service_role;

-- Histórico de envios por e-mail (idempotência / retomada)
CREATE TABLE public.email_send_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bg_date TEXT NOT NULL,
  bg_title TEXT,
  recipient_email TEXT NOT NULL,
  recipient_name TEXT,
  success BOOLEAN NOT NULL,
  error_message TEXT,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.email_send_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "service_role_all" ON public.email_send_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);

REVOKE ALL ON public.email_send_log FROM anon, authenticated;
GRANT ALL ON public.email_send_log TO service_role;

CREATE INDEX email_send_log_lookup ON public.email_send_log (bg_date, recipient_email);
