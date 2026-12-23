// v3 interruptor whatsapp_enabled
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fetchWithTimeout = (input: string, init: RequestInit, timeoutMs: number): Promise<Response> =>
  fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });

const getEvolutionError = async (res: Response): Promise<string> => {
  const text = await res.text().catch(() => "");
  if (!text) return `HTTP ${res.status}`;
  try {
    const data = JSON.parse(text);
    const raw = String(data?.error ?? data?.message ?? text);
    if (raw.includes("463") || raw.toLowerCase().includes("temporary restriction")) {
      const until = data?.details?.reachout_timelock?.until;
      return `WhatsApp bloqueou temporariamente o envio para novas conversas (erro 463)${
        until ? ` até ${new Date(until).toLocaleString("pt-BR")}` : ""
      }. Envios para grupos continuam funcionando.`;
    }
    return raw;
  } catch {
    return text;
  }
};

const isInvalidGroupMembership = (message?: string) =>
  Boolean(message?.toLowerCase().includes("not participating in that group"));

const blobToBase64 = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

interface SendItem {
  url: string;
  title: string;
  isAdit?: boolean;
  number?: string | null;
}

interface PreparedFile {
  title: string;
  isAdit: boolean;
  docName: string;
  base64: string;
}

const prepareFile = async (item: SendItem, supabaseUrl: string, serviceKey: string): Promise<PreparedFile> => {
  const dlRes = await fetchWithTimeout(
    `${supabaseUrl}/functions/v1/download-bg`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ url: item.url }),
    },
    60_000,
  );

  if (!dlRes.ok) {
    const errTxt = await dlRes.text().catch(() => "");
    throw new Error(`Falha ao baixar ${item.title}: HTTP ${dlRes.status}${errTxt ? ` - ${errTxt.slice(0, 300)}` : ""}`);
  }

  const cd = dlRes.headers.get("content-disposition") ?? "";
  const filenameStar = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const filenameRaw = cd
    .match(/filename=([^;]+)/i)?.[1]
    ?.replace(/"/g, "")
    .trim();
  let docName = "BG.pdf";
  if (filenameStar) {
    try {
      docName = decodeURIComponent(filenameStar);
    } catch {
      docName = filenameStar;
    }
  } else if (filenameRaw) {
    docName = filenameRaw;
  } else {
    docName = `${item.title.replace(/[\\/:*?"<>|]+/g, " ").trim()}.pdf`;
  }

  const buf = await dlRes.arrayBuffer();
  return {
    title: item.title,
    isAdit: item.isAdit ?? false,
    docName,
    base64: blobToBase64(buf),
  };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  // Interruptor do canal (bg_check_settings.whatsapp_enabled). Desligado, a
  // função não envia nada e devolve complete=true, para o envio automático
  // seguir só com o e-mail. A lógica abaixo continua intacta para religar.
  const { data: channelCfg } = await supabase
    .from("bg_check_settings")
    .select("whatsapp_enabled")
    .eq("id", 1)
    .maybeSingle();
  if (channelCfg?.whatsapp_enabled === false) {
    return json({
      skipped: true,
      disabled: true,
      complete: true,
      sent: 0,
      total: 0,
      reason: "WhatsApp desligado nas configurações. O BG está saindo só por e-mail.",
    });
  }

  const wapiUrl = (Deno.env.get("WHATSAPI_SERVER_URL") ?? "").replace(/\/$/, "");
  const wapiToken = Deno.env.get("WHATSAPI_INSTANCE_TOKEN") ?? "";
  const instanceName = Deno.env.get("WHATSAPI_INSTANCE_NAME") ?? "20cipm";

  if (!wapiUrl || !wapiToken) {
    return json({ error: "WHATSAPI_SERVER_URL ou WHATSAPI_INSTANCE_TOKEN não configurados" }, 500);
  }

  try {
    const started = Date.now();
    // Orçamento de tempo por invocação. Envios restantes são retomados na
    // próxima execução do cron (a função é idempotente por arquivo/destinatário).
    const TIME_BUDGET_MS = 90_000;
    const body = await req.json().catch(() => ({}));

    // Modo novo (items[]) ou legado (bgUrl/bgTitle)
    const bgDate = String(body.bgDate ?? new Date().toLocaleDateString("pt-BR"));
    const force = Boolean(body.force);
    let items: SendItem[] = [];

    if (Array.isArray(body.items) && body.items.length > 0) {
      items = body.items
        .map((it: any) => ({
          url: String(it.url ?? ""),
          title: String(it.title ?? "Boletim Geral"),
          isAdit: Boolean(it.isAdit),
          number: it.number ?? null,
        }))
        .filter((it: SendItem) => it.url);
    } else if (body.bgUrl) {
      items = [
        {
          url: String(body.bgUrl),
          title: String(body.bgTitle ?? "Boletim Geral"),
          isAdit: false,
          number: null,
        },
      ];
    }

    if (items.length === 0) {
      return json({ error: "Nenhum item para enviar (forneça items[] ou bgUrl)" }, 400);
    }

    // 1. Destinatários ativos
    const { data: allRecipients, error: recErr } = await supabase
      .from("whatsapp_recipients")
      .select("id, name, phone, active, kind")
      .eq("active", true)
      .order("created_at", { ascending: true });
    if (recErr) throw recErr;

    // Modo teste: { onlyPhone: "<número cadastrado>" } envia só para esse destinatário
    const onlyPhone = String(body.onlyPhone ?? "").replace(/\D/g, "");
    const recipients = onlyPhone
      ? (allRecipients ?? []).filter((r) =>
          String(r.phone ?? "")
            .replace(/\D/g, "")
            .endsWith(onlyPhone),
        )
      : allRecipients;
    if (onlyPhone && !recipients?.length) {
      return json({ error: "onlyPhone não corresponde a nenhum destinatário ativo" }, 400);
    }

    if (!recipients?.length) {
      return json({ skipped: true, complete: true, reason: "Nenhum destinatário ativo", sent: 0 });
    }

    // 2. Envios já confirmados hoje (idempotência / retomada)
    const alreadySent = new Set<string>();
    if (!force) {
      const { data: doneRows, error: doneErr } = await supabase
        .from("whatsapp_send_log")
        .select("recipient_phone, bg_title")
        .eq("bg_date", bgDate)
        .eq("success", true);
      if (doneErr) console.error("Falha ao ler histórico de envios:", doneErr.message);
      for (const row of doneRows ?? []) {
        alreadySent.add(`${row.recipient_phone}|${row.bg_title ?? ""}`);
      }
    }

    // 3. Pares (destinatário x arquivo) que ainda faltam
    const pendingPairs: Array<{ recipient: (typeof recipients)[number]; item: SendItem }> = [];
    for (const r of recipients) {
      for (const item of items) {
        if (!alreadySent.has(`${r.phone}|${item.title}`)) {
          pendingPairs.push({ recipient: r, item });
        }
      }
    }

    if (pendingPairs.length === 0) {
      return json({
        success: true,
        complete: true,
        alreadyComplete: true,
        sent: 0,
        pending: 0,
        recipients: recipients.length,
        files: items.length,
      });
    }

    // 4. Baixa apenas os arquivos ainda necessários (em paralelo)
    const neededTitles = new Set(pendingPairs.map((p) => p.item.title));
    // Processa um PDF por invocação para não exceder o limite de execução com
    // arquivos grandes. O cron retoma os demais usando o histórico idempotente.
    const neededItems = items.filter((it) => neededTitles.has(it.title)).slice(0, 1);

    const downloadResults = await Promise.allSettled(
      neededItems.map((item) => prepareFile(item, supabaseUrl, serviceKey)),
    );
    const preparedByTitle = new Map<string, PreparedFile>();
    const downloadErrors: string[] = [];
    downloadResults.forEach((result, idx) => {
      if (result.status === "fulfilled") {
        preparedByTitle.set(neededItems[idx].title, result.value);
      } else {
        const message = result.reason instanceof Error ? result.reason.message : "Falha desconhecida no download";
        downloadErrors.push(message);
        console.error(message);
      }
    });

    if (preparedByTitle.size === 0) {
      return json({ error: "Falha ao baixar todos os arquivos", complete: false, downloadErrors }, 502);
    }

    let sent = 0;
    let failed = 0;
    let skippedInvalid = 0;
    let timedOut = false;
    const invalidGroupPhones = new Set<string>();
    const results: Array<{ phone: string; title: string; success: boolean; error?: string }> = [];

    const total = items.length;
    const titleIndex = new Map(items.map((it, i) => [it.title, i]));

    // 5. Envia cada par pendente, respeitando o orçamento de tempo
    for (const pair of pendingPairs) {
      if (Date.now() - started > TIME_BUDGET_MS) {
        timedOut = true;
        break;
      }
      const r = pair.recipient;
      if (invalidGroupPhones.has(r.phone)) continue;

      const file = preparedByTitle.get(pair.item.title);
      if (!file) continue; // download falhou; tenta na próxima execução

      const idx = titleIndex.get(pair.item.title) ?? 0;
      const caption =
        total > 1 ? `📋 BG ${bgDate} (${idx + 1}/${total}): ${file.title}` : `📋 Novo BG: ${file.title} – ${bgDate}`;

      let ok = false;
      let errMsg: string | undefined;
      try {
        const res = await fetchWithTimeout(
          `${wapiUrl}/send/media`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              token: wapiToken,
            },
            body: JSON.stringify({
              number: r.phone,
              type: "document",
              file: file.base64,
              docName: file.docName,
              text: caption,
              instance: instanceName,
            }),
          },
          30_000,
        );

        ok = res.ok;
        if (!ok) errMsg = await getEvolutionError(res);
      } catch (e) {
        ok = false;
        errMsg = e instanceof Error ? e.message : "Erro desconhecido";
      }

      const invalidGroup = !ok && r.kind === "group" && isInvalidGroupMembership(errMsg);
      if (ok) sent++;
      else if (invalidGroup) {
        skippedInvalid++;
        invalidGroupPhones.add(r.phone);
      } else failed++;

      results.push({ phone: r.phone, title: file.title, success: ok, error: errMsg });

      const { error: logError } = await supabase.from("whatsapp_send_log").insert({
        bg_date: bgDate,
        bg_title: file.title,
        recipient_phone: r.phone,
        recipient_name: r.name,
        success: ok,
        error_message: errMsg ?? null,
      });
      if (logError) console.error("Falha ao registrar envio:", logError.message);

      // Anti-rate-limit entre envios consecutivos
      await sleep(600);
    }

    const attempted = sent + failed + skippedInvalid;
    const pending = pendingPairs.length - attempted;
    const complete = pending <= 0 && downloadErrors.length === 0;
    const success = sent > 0;
    const onlyInvalidRecipients = sent === 0 && failed === 0 && skippedInvalid > 0;

    return json(
      {
        success,
        complete,
        pending: Math.max(pending, 0),
        timedOut,
        sent,
        failed,
        skippedInvalid,
        skipped: onlyInvalidRecipients,
        reason: onlyInvalidRecipients
          ? "Grupo inválido: a instância não participa desse grupo. O destinatário não foi desmarcado."
          : undefined,
        files: preparedByTitle.size,
        downloadFailed: downloadErrors.length,
        downloadErrors,
        recipients: recipients.length,
        total: items.length * recipients.length,
        results,
      },
      success || onlyInvalidRecipients ? 200 : 502,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-whatsapp error:", msg);
    return json({ error: msg }, 500);
  }
});
