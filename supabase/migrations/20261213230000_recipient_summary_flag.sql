-- Marca, por destinatário, quem recebe o resumo por IA (além do PDF).
-- O BG completo continua indo para todos os ativos; o resumo é opt-in.
alter table public.whatsapp_recipients
  add column if not exists summary boolean not null default false;
