

## Envio do BG por WhatsApp via whatsapi.my

Quando o sistema detectar um BG novo, ele vai baixar o PDF e enviar automaticamente para os números cadastrados via API do whatsapi.my.

### O que vamos construir

**1. Cadastro de números (UI)**
- Nova seção em `SettingsDialog.tsx`: lista de destinatários WhatsApp (nome + número com DDI/DDD).
- Botões: adicionar, editar, remover. Validação de formato (apenas dígitos, 10–15 caracteres).
- Os números ficam salvos no backend, então qualquer pessoa que abrir o app pode gerenciar a lista.

**2. Backend: tabela e API**
- Nova tabela `whatsapp_recipients` (id, name, phone, active, created_at).
- RLS pública (SELECT/INSERT/UPDATE/DELETE para `anon`), já que o app não tem login — mesmo padrão das outras tabelas.
- Edge Function `whatsapp-recipients` (CRUD) chamada pelo frontend.

**3. Edge Function `send-bg-whatsapp`**
- Recebe: nada (busca tudo internamente) ou `{ bgUrl, bgTitle }`.
- Lógica:
  1. Chama `download-bg` internamente para obter o PDF como blob.
  2. Lê todos os números ativos de `whatsapp_recipients`.
  3. Para cada número, chama a API do whatsapi.my enviando o PDF + legenda (`"📋 Novo BG: {título} – {data}"`).
  4. Registra resultado (sucesso/erro por número) em log.
- Token da API guardado como secret `WHATSAPI_TOKEN` (e `WHATSAPI_URL` se precisar configurar).

**4. Integração com `check-bg-notify`**
- Após enviar push com sucesso, chama `send-bg-whatsapp` na mesma execução.
- Se WhatsApp falhar, push já foi enviado — não bloqueia o fluxo.
- Mesmo guard do `notification_log`: só dispara uma vez por dia.

**5. Botão manual (opcional, recomendado)**
- Em `BGChecker.tsx`, ao lado do botão "Baixar PDF", adicionar "Enviar no WhatsApp" para disparo manual durante testes.

### O que preciso de você antes de implementar

1. **Endpoint exato da API** do whatsapi.my (URL completa, ex.: `https://api.whatsapi.my/v1/sendDocument`).
2. **Formato do payload** (multipart com arquivo? base64? URL pública?).
3. **Cabeçalho de autenticação** (`Authorization: Bearer ...`, `apikey: ...`, query param?).
4. **Token da API** — vou pedir como secret quando começar a codificar.

### Detalhes técnicos

```text
Cron (a cada 5 min)
   └─> check-bg-notify
         ├─> fetch-bg (verifica novo BG)
         ├─> envia push (loop subscribers)
         ├─> NEW: chama send-bg-whatsapp
         │     ├─> download-bg (baixa PDF)
         │     ├─> lê whatsapp_recipients
         │     └─> POST whatsapi.my/sendDocument (loop números)
         └─> grava notification_log
```

Tabela:
```sql
create table public.whatsapp_recipients (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  phone text not null,
  active boolean not null default true,
  created_at timestamptz default now()
);
```

Aviso de segurança: como não há login no app, qualquer um que acesse a URL pode adicionar/remover números. Se isso for um problema, depois podemos adicionar uma senha simples na tela de Configurações.

