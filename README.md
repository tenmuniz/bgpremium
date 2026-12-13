# bg facil - tentativa de notificações ML

Criar uma aplicação web simples (MVP funcional) para verificação do Boletim Geral (BG) da PMPA. Objetivo: reduzir navegação manual. Funcionalidades: 1) Botão principal 'Verificar BG de hoje' que faz requisição HTTP GET à página do mês atual de BGs (URL base configurável, ex.: https://www.pm.pa.gov.br/bg-e-adit/category/2154-janeiro.html). 2) O sistema lê o HTML retornado, extrai a lista de títulos dos BGs (ex.: 'BG N.º 12, de 20 JAN 2026' e 'ADIT. BG N.º ...'). 3) Lógica de detecção: identificar se existe item contendo a data atual (DD + mês em JAN/FEV/... + AAAA). Ignorar itens 'ADIT.' por padrão, mas permitir opção de incluir. 4) Respostas possíveis: 'Ainda não publicado' ou 'Publicado — BG N.º X (data)'. 5) Quando publicado, exibir botão 'Abrir BG de hoje' que redireciona para a página do arquivo do BG (ex.: /bg-e-adit/file/ID-bg-n-...html). 6) Botão opcional 'Abrir último BG disponível' que abre o item mais recente da lista. Login: não gerenciar credenciais; usar sessão do navegador do usuário (se não logado, o site solicitará login normalmente). Design: tela única, limpa, foco funcional, botões grandes, layout responsivo para celular. Configurações: permitir editar URLs por mês/ano e formato de data. Backend simples para fetch e parsing de HTML; sem banco de dados inicialmente. Mensagens claras em PT-BR. Segurança: sem armazenamento de senha. Entregar pronto para uso pessoal.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://bgpremium.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/dd37e465-2b15-4b1b-824b-8f06716ca081).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Envio do BG por e-mail

Além do WhatsApp, o BG (PDF em anexo) pode ser enviado por e-mail para os
endereços cadastrados em **Configurações → E-mail**.

### 1. Banco de dados

Rode uma vez no **SQL Editor** do Supabase (ou aplique a migração
`supabase/migrations/20261213003752_email_recipients.sql`):

```sql
CREATE TABLE IF NOT EXISTS public.email_recipients (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS email_recipients_email_key
  ON public.email_recipients (lower(email));
ALTER TABLE public.email_recipients ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_all" ON public.email_recipients;
CREATE POLICY "service_role_all" ON public.email_recipients
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.email_recipients FROM anon, authenticated;
GRANT ALL ON public.email_recipients TO service_role;

CREATE TABLE IF NOT EXISTS public.email_send_log (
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
DROP POLICY IF EXISTS "service_role_all" ON public.email_send_log;
CREATE POLICY "service_role_all" ON public.email_send_log
  FOR ALL TO service_role USING (true) WITH CHECK (true);
REVOKE ALL ON public.email_send_log FROM anon, authenticated;
GRANT ALL ON public.email_send_log TO service_role;
CREATE INDEX IF NOT EXISTS email_send_log_lookup
  ON public.email_send_log (bg_date, recipient_email);
```

### 2. Edge Functions

```sh
supabase functions deploy email-recipients
supabase functions deploy send-bg-email
supabase functions deploy check-bg-notify   # agora também chama send-bg-email
```

### 3. Qual provedor usar

O `send-bg-email` detecta o provedor pelos *secrets* do projeto
(Supabase Dashboard → **Project Settings → Edge Functions → Secrets**).

**Opção A — Resend (mais rápido, 1 secret)**

| Secret | Valor |
| --- | --- |
| `RESEND_API_KEY` | chave criada em https://resend.com/api-keys |
| `EMAIL_FROM` (opcional) | ex.: `BG Notify <onboarding@resend.dev>` |

Sem domínio verificado, o Resend só entrega no e-mail da própria conta —
o que atende o uso pessoal (receber no seu Gmail).

**Opção B — Gmail (envia da sua própria conta, para qualquer endereço)**

| Secret | Valor |
| --- | --- |
| `GMAIL_CLIENT_ID` | Client ID do OAuth (Google Cloud) |
| `GMAIL_CLIENT_SECRET` | Client Secret do OAuth |
| `GMAIL_REFRESH_TOKEN` | refresh token com o escopo `https://mail.google.com/` |
| `GMAIL_FROM` (opcional) | seu endereço; se vazio, usa o da conta autenticada |

Como obter o *refresh token*: crie um projeto no Google Cloud, ative a
**Gmail API**, configure a tela de consentimento (tipo *External*, você como
*test user*) e crie um **OAuth client ID** do tipo *Web application* com o
redirect `https://developers.google.com/oauthplayground`. No
[OAuth Playground](https://developers.google.com/oauthplayground), abra a
engrenagem, marque *Use your own OAuth credentials*, informe client id/secret,
autorize o escopo `https://mail.google.com/` e copie o *refresh token*.

### 4. Como funciona

- `check-bg-notify` (cron) continua detectando o BG da noite e chama
  `send-bg-whatsapp` e `send-bg-email` para o mesmo lote.
- Os dois canais são idempotentes por *arquivo × destinatário*
  (`email_send_log`), então uma falha parcial é retomada na verificação
  seguinte.
- A noite só é marcada como concluída quando os dois canais terminam.
  Um endereço com defeito é abandonado depois de 3 tentativas para não
  travar a fila.
- Sem destinatário de e-mail ou sem provedor configurado, o envio por
  e-mail é simplesmente ignorado — o WhatsApp segue funcionando.

## Development


Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
