-- Interruptor do canal WhatsApp. Desligado em 23/12/2026 a pedido do
-- comandante: o BG sai só por e-mail. A função e os contatos continuam
-- intactos; para religar, basta voltar para true (ou usar o interruptor em
-- Configurações → Verificação automática).
ALTER TABLE public.bg_check_settings
  ADD COLUMN IF NOT EXISTS whatsapp_enabled boolean NOT NULL DEFAULT true;

UPDATE public.bg_check_settings SET whatsapp_enabled = false, updated_at = now() WHERE id = 1;
