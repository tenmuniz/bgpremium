-- Baseline completo do Consulta BG (20ª CIPM · PMPA)
--
-- Reconstrói um banco do zero para rodar o app fora da Lovable.
-- As migrações em supabase/migrations/ contam a história do projeto, mas não
-- criam bg_check_settings nem a função apply_bg_check_schedule (que existiam
-- só no projeto gerenciado). Este arquivo é o ponto de partida único.
--
-- Uso: aplicar num projeto vazio. Antes, criar os dois secrets no Vault:
--   select vault.create_secret('https://<ref>.supabase.co', 'SUPABASE_URL');
--   select vault.create_secret('<service_role_key>', 'SUPABASE_SERVICE_ROLE_KEY');
-- (o cron do check-bg-notify lê esses dois valores)

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
grant usage on schema cron to postgres;

-- ── Tabelas ──────────────────────────────────────────────────────────

create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz default now()
);

create table if not exists public.vapid_keys (
  id int primary key default 1,
  public_key text not null,
  private_key text not null,
  created_at timestamptz default now()
);

create table if not exists public.notification_log (
  id uuid primary key default gen_random_uuid(),
  bg_date text not null unique,
  sent_count int default 0,
  notified_at timestamptz default now()
);

create table if not exists public.whatsapp_recipients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  kind text not null default 'contact' check (kind in ('contact', 'group')),
  -- quem recebe o resumo por IA além do PDF
  summary boolean not null default false
);

create table if not exists public.whatsapp_send_log (
  id uuid primary key default gen_random_uuid(),
  bg_date text not null,
  bg_title text,
  recipient_phone text not null,
  recipient_name text,
  success boolean not null,
  error_message text,
  sent_at timestamptz not null default now()
);

create table if not exists public.email_recipients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists email_recipients_email_key on public.email_recipients (lower(email));

create table if not exists public.email_send_log (
  id uuid primary key default gen_random_uuid(),
  bg_date text not null,
  bg_title text,
  recipient_email text not null,
  recipient_name text,
  success boolean not null,
  error_message text,
  sent_at timestamptz not null default now()
);
create index if not exists email_send_log_lookup on public.email_send_log (bg_date, recipient_email);

-- Configuração do agendamento (linha única, id = 1)
create table if not exists public.bg_check_settings (
  id int primary key default 1,
  interval_minutes int not null default 5,
  start_hour int not null default 19,
  end_hour int not null default 24,
  completed_date text,
  updated_at timestamptz not null default now()
);

insert into public.bg_check_settings (id, interval_minutes, start_hour, end_hour)
values (1, 5, 19, 24)
on conflict (id) do nothing;

-- ── RLS: tudo é acessado pelas Edge Functions com service_role ────────

alter table public.push_subscriptions enable row level security;
alter table public.vapid_keys enable row level security;
alter table public.notification_log enable row level security;
alter table public.whatsapp_recipients enable row level security;
alter table public.whatsapp_send_log enable row level security;
alter table public.email_recipients enable row level security;
alter table public.email_send_log enable row level security;
alter table public.bg_check_settings enable row level security;

do $$
declare t text;
begin
  foreach t in array array[
    'push_subscriptions','vapid_keys','notification_log','whatsapp_recipients',
    'whatsapp_send_log','email_recipients','email_send_log','bg_check_settings'
  ] loop
    execute format('drop policy if exists "service_role_all" on public.%I', t);
    execute format('create policy "service_role_all" on public.%I for all to service_role using (true) with check (true)', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- ── Agendamento do check-bg-notify ───────────────────────────────────
-- Recria o job do pg_cron com o intervalo salvo em bg_check_settings.
-- A janela noturna (19h → 3h, dias úteis) é decidida dentro da função.

create or replace function public.apply_bg_check_schedule()
returns text
language plpgsql
security definer
set search_path = public, cron, vault, extensions
as $$
declare
  v_interval int;
  v_url text;
  v_key text;
  v_job record;
  v_schedule text;
  v_command text;
begin
  select interval_minutes into v_interval from public.bg_check_settings where id = 1;
  v_interval := coalesce(v_interval, 5);
  if v_interval < 5 or v_interval > 60 then
    v_interval := 5;
  end if;
  v_schedule := '*/' || v_interval || ' * * * *';

  for v_job in select jobid from cron.job where jobname = 'check-bg-notify-job' loop
    perform cron.unschedule(v_job.jobid);
  end loop;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'SUPABASE_URL' limit 1;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY' limit 1;

  if v_url is null or v_key is null then
    return 'secrets SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY ausentes no Vault';
  end if;

  v_command := format(
    'select extensions.http_post(url := %L, headers := %L::jsonb, body := %L::jsonb);',
    v_url || '/functions/v1/check-bg-notify',
    json_build_object('Authorization', 'Bearer ' || v_key, 'Content-Type', 'application/json')::text,
    '{}'
  );

  perform cron.schedule('check-bg-notify-job', v_schedule, v_command);
  return 'check-bg-notify agendado: ' || v_schedule;
end;
$$;

grant execute on function public.apply_bg_check_schedule() to service_role;

-- Numa instalação nova o Vault está vazio, e sem os secrets o cron não tem como
-- chamar a função. Esta RPC deixa a própria Edge Function (que já recebe
-- SUPABASE_URL e a service key no ambiente) semear o Vault e criar o job.
create or replace function public.set_bg_cron_secrets(p_url text, p_key text)
returns text
language plpgsql
security definer
set search_path = public, vault
as $$
begin
  if coalesce(p_url, '') = '' or coalesce(p_key, '') = '' then
    return 'valores ausentes';
  end if;

  if not exists (select 1 from vault.secrets where name = 'SUPABASE_URL') then
    perform vault.create_secret(p_url, 'SUPABASE_URL', 'URL do projeto');
  end if;

  if not exists (select 1 from vault.secrets where name = 'SUPABASE_SERVICE_ROLE_KEY') then
    perform vault.create_secret(p_key, 'SUPABASE_SERVICE_ROLE_KEY', 'service role key');
  end if;

  return public.apply_bg_check_schedule();
end;
$$;

grant execute on function public.set_bg_cron_secrets(text, text) to service_role;
