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

const blobToBase64 = async (buf: ArrayBuffer): Promise<string> => {
  const bytes = new Uint8Array(buf);
  // Chunked to avoid call-stack issues on large PDFs
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const wapiUrl = (Deno.env.get("WHATSAPI_SERVER_URL") ?? "").replace(/\/$/, "");
  const wapiToken = Deno.env.get("WHATSAPI_INSTANCE_TOKEN") ?? "";

  if (!wapiUrl || !wapiToken) {
    return json({ error: "WHATSAPI_SERVER_URL ou WHATSAPI_INSTANCE_TOKEN não configurados" }, 500);
  }

  try {
    const body = await req.json().catch(() => ({}));
    const bgUrl = String(body.bgUrl ?? "");
    const bgTitle = String(body.bgTitle ?? "Boletim Geral");
    const bgDate = String(body.bgDate ?? new Date().toLocaleDateString("pt-BR"));

    if (!bgUrl) return json({ error: "bgUrl é obrigatório" }, 400);

    // 1. Download PDF via download-bg
    const dlRes = await fetch(`${supabaseUrl}/functions/v1/download-bg`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${serviceKey}`,
      },
      body: JSON.stringify({ url: bgUrl }),
    });

    if (!dlRes.ok) {
      const errTxt = await dlRes.text().catch(() => "");
      return json({ error: `Falha ao baixar PDF: ${dlRes.status}`, details: errTxt }, 502);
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
      docName = `${bgTitle.replace(/[\\/:*?"<>|]+/g, " ").trim()}.pdf`;
    }

    const pdfBuf = await dlRes.arrayBuffer();
    const pdfBase64 = await blobToBase64(pdfBuf);

    // 2. Active recipients (contacts + groups)
    const { data: recipients, error: recErr } = await supabase
      .from("whatsapp_recipients")
      .select("id, name, phone, active, kind")
      .eq("active", true);
    if (recErr) throw recErr;

    if (!recipients?.length) {
      return json({ skipped: true, reason: "Nenhum destinatário ativo", sent: 0 });
    }

    const caption = `📋 Novo BG: ${bgTitle} – ${bgDate}`;

    let sent = 0;
    let failed = 0;
    const results: Array<{ phone: string; success: boolean; error?: string }> = [];

    for (const r of recipients) {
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
            file: pdfBase64,
            docName,
            mimetype: "application/pdf",
            text: caption,
          }),
        });

        const ok = res.ok;
        let errMsg: string | undefined;
        if (!ok) {
          errMsg = (await res.text().catch(() => "")) || `HTTP ${res.status}`;
        }

        if (ok) sent++; else failed++;
        results.push({ phone: r.phone, success: ok, error: errMsg });

        await supabase.from("whatsapp_send_log").insert({
          bg_date: bgDate,
          bg_title: bgTitle,
          recipient_phone: r.phone,
          recipient_name: r.name,
          success: ok,
          error_message: errMsg ?? null,
        });
      } catch (e) {
        failed++;
        const errMsg = e instanceof Error ? e.message : "Erro desconhecido";
        results.push({ phone: r.phone, success: false, error: errMsg });
        await supabase.from("whatsapp_send_log").insert({
          bg_date: bgDate,
          bg_title: bgTitle,
          recipient_phone: r.phone,
          recipient_name: r.name,
          success: false,
          error_message: errMsg,
        });
      }
    }

    return json({ success: true, sent, failed, total: recipients.length, results });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-whatsapp error:", msg);
    return json({ error: msg }, 500);
  }
});
