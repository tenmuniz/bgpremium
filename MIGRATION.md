# Migração para fora da Lovable

Estado em 13/12/2026. O objetivo é o app continuar funcionando mesmo sem a
assinatura da Lovable.

## O que já está feito

| Peça | Situação |
|---|---|
| Projeto Supabase próprio | criado: `kdkyeanwrtkixvgrfvgc` (org 20CIPM, São Paulo) |
| Banco (8 tabelas) | criado por [`supabase/baseline.sql`](supabase/baseline.sql) |
| RLS | service_role em todas; `anon`/`authenticated` revogados |
| Cron `check-bg-notify` | agendado a cada 5 min (`*/5 * * * *`) |
| Secrets do cron | criados no Vault pela própria `check-settings` |
| Edge Functions (9) | publicadas |
| Frontend | `netlify.toml` pronto; falta conectar a hospedagem |

O código **não mudou de dono**: continua no GitHub `tenmuniz/bgpremium`.

## O que falta

### 1. Secrets do app

No projeto novo (Dashboard → Project Settings → Edge Functions → Secrets), ou
pela CLI `supabase secrets set NOME=valor --remote=kdkyeanwrtkixvgrfvgc`:

| Secret | De onde vem |
|---|---|
| `GESTORWEB_CPF` / `GESTORWEB_SENHA` | seu login do Gestor.Web |
| `WHATSAPI_SERVER_URL` | painel da sua instância Evolution |
| `WHATSAPI_INSTANCE_TOKEN` | idem |
| `WHATSAPI_INSTANCE_NAME` | idem (ex.: `20cipm`) |
| `RESEND_API_KEY` | crie uma nova em resend.com/api-keys |
| `EMAIL_FROM` | opcional, ex.: `BG Notify <onboarding@resend.dev>` |
| `SITE_URL` | URL final do app (usada nos e-mails) |

`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` são fornecidos pelo projeto.

### 2. Hospedagem do frontend

O repositório é privado, e GitHub Pages em repositório privado exige plano pago.
Opções gratuitas: Netlify ou Vercel conectados ao repositório, com as variáveis
`VITE_SUPABASE_URL` e `VITE_SUPABASE_PUBLISHABLE_KEY` apontando para o projeto
novo. O [`netlify.toml`](netlify.toml) já traz build, publish e o redirect da SPA.

### 3. Dados que só existem na Lovable

Copiar da tela de Configurações antes de desligar a assinatura:

- destinatários do WhatsApp (nome, telefone ou link do grupo);
- destinatários de e-mail (nome, endereço).

Histórico de envios e inscrições de push não são migráveis — as chaves VAPID
são novas, então cada aparelho precisa tocar no sino outra vez.

## Ordem da virada

1. Preencher os secrets (item 1).
2. Subir o site na hospedagem nova e testar com a Lovable ainda no ar.
3. Recadastrar destinatários e conferir `Configurações → Verificação automática`.
4. Só então cancelar a Lovable.

## Como reiniciar o banco do zero

```sh
# projeto vazio, com a senha do banco em mãos
supabase db push --workdir .baseline --remote=<ref> --password <senha> --skip-vault
```

O `.baseline/` é um diretório de trabalho local com o `baseline.sql` copiado como
migração — não versionado.
