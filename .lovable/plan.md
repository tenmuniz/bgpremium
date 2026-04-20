

## Enviar BG + todos os aditamentos do dia via WhatsApp

Hoje o sistema envia apenas **um arquivo por vez** (o BG principal no automático, ou um item específico no manual). Vou ajustar para que **todos os documentos do dia** (BG + aditamentos) sejam enviados juntos, tanto no fluxo automático quanto manualmente, com um único clique.

### O que vai mudar para você

**1. Envio automático (cron noturno)**
- Quando detectar que o BG do dia foi publicado, o sistema pega **todos os documentos daquele dia** (BG + ADIT 1, 2, 3...) e envia cada PDF, em sequência, para todos os destinatários ativos (contatos e grupos).
- A notificação push continua com o BG principal, mas a legenda no WhatsApp indica quantos arquivos estão sendo enviados (ex.: "📋 Novo BG: 20 ABR 2026 — Arquivo 1 de 3").

**2. Envio manual (na tela principal)**
- Cada documento listado continua tendo seu botão **WhatsApp** individual (envia só aquele).
- **Novidade:** quando houver 2+ documentos do dia, aparece acima da lista um botão **"Enviar tudo via WhatsApp"** que dispara todos os arquivos de uma vez.
- Toast mostra progresso: "Enviado 3 arquivos para 5 destinatários (1 falha)".

### Como funciona por baixo (técnico)

**Edge Function `send-bg-whatsapp`** — aceita dois modos:
- Modo atual (compatibilidade): `{ bgUrl, bgTitle, bgDate }` → envia 1 arquivo.
- Modo novo: `{ items: [{url, title, isAdit, number}], bgDate }` → baixa cada PDF via `download-bg`, e para cada destinatário envia em sequência (loop dentro do loop), com `caption` enumerado: `📋 BG 20 ABR 2026 (1/3): BG N 75`.
- Loga cada envio individualmente em `whatsapp_send_log` (já tem coluna `bg_title` por arquivo).
- Pequeno `await sleep(800ms)` entre envios pro mesmo destinatário evita rate-limit/bloqueio do WhatsApp.

**Edge Function `check-bg-notify`** — depois de detectar BG novo:
- Em vez de chamar `send-bg-whatsapp` só com `bgData.todayBG`, vai filtrar `bgData.items` pela data de hoje (BG + todos ADITs daquela data) e mandar a lista completa no payload `items`.

**Frontend `BGChecker.tsx`**:
- Nova função `handleSendAllWhatsApp()` que monta a lista a partir de `matchedItems` e chama a edge com `items[]`.
- Botão "Enviar tudo via WhatsApp" renderizado quando `matchedItems.length >= 2`, com loader e toast de resultado consolidado.

### Arquivos afetados

- `supabase/functions/send-bg-whatsapp/index.ts` — aceita `items[]` ou modo single legado.
- `supabase/functions/check-bg-notify/index.ts` — passa lista de aditamentos do dia.
- `src/components/BGChecker.tsx` — botão "Enviar tudo" + handler.

### Fora de escopo (não vou fazer agora)

- Reagrupar os arquivos num único PDF combinado (ficaria um arquivão pesado e quebra a granularidade no log).
- Histórico visual dos envios em lote — pode virar uma próxima feature em cima de `whatsapp_send_log`.

