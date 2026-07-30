import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const wapiUrl = (Deno.env.get("WHATSAPI_SERVER_URL") ?? "").replace(/\/$/, "");
  const wapiToken = Deno.env.get("WHATSAPI_INSTANCE_TOKEN") ?? "";
  const instanceName = Deno.env.get("WHATSAPI_INSTANCE_NAME") ?? "20cipm";

  if (!wapiUrl || !wapiToken) {
    return json({ error: "WHATSAPI_SERVER_URL ou WHATSAPI_INSTANCE_TOKEN não configurados" }, 500);
  }

  try {
    const body = await req.json().catch(() => ({}));

    // Modo novo (items[]) ou legado (bgUrl/bgTitle)
    const bgDate = String(body.bgDate ?? new Date().toLocaleDateString("pt-BR"));
    let items: SendItem[] = [];

    if (Array.isArray(body.items) && body.items.length > 0) {
      items = body.items.map((it: any) => ({
        url: String(it.url ?? ""),
        title: String(it.title ?? "Boletim Geral"),
        isAdit: Boolean(it.isAdit),
        number: it.number ?? null,
      })).filter((it: SendItem) => it.url);
    } else if (body.bgUrl) {
      items = [{
        url: String(body.bgUrl),
        title: String(body.bgTitle ?? "Boletim Geral"),
        isAdit: false,
        number: null,
      }];
    }

    if (items.length === 0) {
      return json({ error: "Nenhum item para enviar (forneça items[] ou bgUrl)" }, 400);
    }

    // 1. Baixar todos os PDFs uma vez (em sequência para não sobrecarregar)
    const prepared: PreparedFile[] = [];
    for (const it of items) {
      const dlRes = await fetch(`${supabaseUrl}/functions/v1/download-bg`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ url: it.url }),
      });

      if (!dlRes.ok) {
        const errTxt = await dlRes.text().catch(() => "");
        console.error(`Falha ao baixar ${it.title}: ${dlRes.status} ${errTxt}`);
        continue; // pula esse arquivo, segue os outros
      }

      const cd = dlRes.headers.get("content-disposition") ?? "";
      const filenameStar = cd.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
      const filenameRaw = cd.match(/filename=([^;]+)/i)?.[1]?.replace(/"/g, "").trim();
      let docName = "BG.pdf";
      if (filenameStar) {
        try { docName = decodeURIComponent(filenameStar); } catch { docName = filenameStar; }
      } else if (filenameRaw) {
        docName = filenameRaw;
      } else {
        docName = `${it.title.replace(/[\\/:*?"<>|]+/g, " ").trim()}.pdf`;
      }

      const buf = await dlRes.arrayBuffer();
      prepared.push({
        title: it.title,
        isAdit: it.isAdit ?? false,
        docName,
        base64: blobToBase64(buf),
      });
    }

    if (prepared.length === 0) {
      return json({ error: "Falha ao baixar todos os arquivos" }, 502);
    }

    // 2. Destinatários ativos
    const { data: recipients, error: recErr } = await supabase
      .from("whatsapp_recipients")
      .select("id, name, phone, active, kind")
      .eq("active", true);
    if (recErr) throw recErr;

    if (!recipients?.length) {
      return json({ skipped: true, reason: "Nenhum destinatário ativo", sent: 0 });
    }

    let sent = 0;
    let failed = 0;
    let skippedInvalid = 0;
    const results: Array<{ phone: string; title: string; success: boolean; error?: string }> = [];

    const total = prepared.length;

    // 3. Para cada destinatário, envia todos os arquivos em sequência
    for (const r of recipients) {
      let stopRecipient = false;
      for (let idx = 0; idx < prepared.length; idx++) {
        const file = prepared[idx];
        const caption = total > 1
          ? `📋 BG ${bgDate} (${idx + 1}/${total}): ${file.title}`
          : `📋 Novo BG: ${file.title} – ${bgDate}`;

        try {
          const res = await fetch(`${wapiUrl}/send/media`, {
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
          });

          const ok = res.ok;
          let errMsg: string | undefined;
          if (!ok) {
            errMsg = await getEvolutionError(res);
          }

          const invalidGroup = !ok && r.kind === "group" && isInvalidGroupMembership(errMsg);
          if (ok) sent++;
          else if (invalidGroup) {
            skippedInvalid++;
            stopRecipient = true;
          } else failed++;
          results.push({ phone: r.phone, title: file.title, success: ok, error: errMsg });

          await supabase.from("whatsapp_send_log").insert({
            bg_date: bgDate,
            bg_title: file.title,
            recipient_phone: r.phone,
            recipient_name: r.name,
            success: ok,
            error_message: errMsg ?? null,
          });
        } catch (e) {
          failed++;
          const errMsg = e instanceof Error ? e.message : "Erro desconhecido";
          results.push({ phone: r.phone, title: file.title, success: false, error: errMsg });
          await supabase.from("whatsapp_send_log").insert({
            bg_date: bgDate,
            bg_title: file.title,
            recipient_phone: r.phone,
            recipient_name: r.name,
            success: false,
            error_message: errMsg,
          });
        }

        // Anti-rate-limit entre envios consecutivos pro mesmo destinatário
        if (stopRecipient) break;
        if (idx < prepared.length - 1) await sleep(800);
      }
    }

    const success = sent > 0;
    const onlyInvalidRecipients = sent === 0 && failed === 0 && skippedInvalid > 0;

    return json({
      success,
      sent,
      failed,
      skippedInvalid,
      skipped: onlyInvalidRecipients,
      reason: onlyInvalidRecipients ? "Grupo inválido: a instância não participa desse grupo. O destinatário não foi desmarcado." : undefined,
      files: prepared.length,
      recipients: recipients.length,
      total: prepared.length * recipients.length,
      results,
    }, success || onlyInvalidRecipients ? 200 : 502);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-whatsapp error:", msg);
    return json({ error: msg }, 500);
  }
});
