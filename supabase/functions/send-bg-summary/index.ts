// Resumo do BG por IA, enviado no WhatsApp apenas para os destinatários
// marcados com `summary = true`. O PDF completo continua indo para todos.
//
// Secrets: OPENAI_API_KEY (obrigatório), OPENAI_MODEL (opcional),
//          WHATSAPI_SERVER_URL / WHATSAPI_INSTANCE_TOKEN / WHATSAPI_INSTANCE_NAME
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const fetchWithTimeout = (input: string, init: RequestInit, ms: number): Promise<Response> =>
  fetch(input, { ...init, signal: AbortSignal.timeout(ms) });

// Limites para não estourar tempo/memória nem a conta da API.
const MAX_DOCS = 5;
const MAX_CHARS_PER_DOC = 45_000;
const MAX_PROMPT_CHARS = 120_000;

interface SendItem {
  url: string;
  title: string;
  isAdit?: boolean;
  number?: string | null;
}

const downloadPdf = async (url: string, supabaseUrl: string, serviceKey: string): Promise<Uint8Array> => {
  const res = await fetchWithTimeout(
    `${supabaseUrl}/functions/v1/download-bg`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ url }),
    },
    90_000,
  );
  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new Error(`download ${res.status}: ${txt.slice(0, 200)}`);
  }
  return new Uint8Array(await res.arrayBuffer());
};

const pdfToText = async (bytes: Uint8Array): Promise<string> => {
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: true });
  return String(text ?? "");
};

const buildPrompt = (bgDate: string, docs: Array<{ title: string; text: string }>) => {
  const body = docs
    .map((d) => `### ${d.title}\n${d.text.slice(0, MAX_CHARS_PER_DOC)}`)
    .join("\n\n")
    .slice(0, MAX_PROMPT_CHARS);

  return [
    {
      role: "system",
      content:
        "Você resume Boletins Gerais da Polícia Militar do Pará para um oficial da 20ª Companhia " +
        "Independente. Escreva em português do Brasil, direto, sem introdução e sem markdown. " +
        "Use no máximo 8 linhas curtas, cada uma começando com '• '. " +
        "Priorize: determinações, prazos, movimentação de pessoal, férias, escalas, " +
        "alterações que afetam a 20ª CIPM ou o serviço operacional. " +
        "Ignore expediente rotineiro, protocolo e agradecimentos. " +
        "Se nada for relevante, responda apenas: 'Sem alterações relevantes.'",
    },
    { role: "user", content: `Boletim de ${bgDate}.\n\n${body}` },
  ];
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const wapiUrl = (Deno.env.get("WHATSAPI_SERVER_URL") ?? "").replace(/\/$/, "");
  const wapiToken = Deno.env.get("WHATSAPI_INSTANCE_TOKEN") ?? "";
  const instanceName = Deno.env.get("WHATSAPI_INSTANCE_NAME") ?? "20cipm";
  const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  const model = Deno.env.get("OPENAI_MODEL") ?? "gpt-4o-mini";

  try {
    const body = await req.json().catch(() => ({}));
    const bgDate = String(body.bgDate ?? new Date().toLocaleDateString("pt-BR"));
    const force = Boolean(body.force);
    const test = Boolean(body.test);

    const items: SendItem[] = (Array.isArray(body.items) ? body.items : [])
      .map((it: SendItem) => ({ url: String(it?.url ?? ""), title: String(it?.title ?? "Boletim Geral") }))
      .filter((it: SendItem) => it.url)
      .slice(0, MAX_DOCS);

    if (items.length === 0) return json({ error: "Nenhum item para resumir" }, 400);

    // Quem recebe o resumo (além do PDF)
    const { data: recipients, error: recErr } = await supabase
      .from("whatsapp_recipients")
      .select("id, name, phone, active, summary")
      .eq("active", true)
      .eq("summary", true);
    if (recErr) throw recErr;

    if (!recipients?.length) {
      return json({ complete: true, skipped: true, reason: "Nenhum destinatário marcado para receber resumo", sent: 0 });
    }

    // 1. Texto de cada PDF
    const docs: Array<{ title: string; text: string }> = [];
    const errors: string[] = [];
    for (const item of items) {
      try {
        const bytes = await downloadPdf(item.url, supabaseUrl, serviceKey);
        const text = await pdfToText(bytes);
        if (text.trim().length < 200) {
          errors.push(`${item.title}: PDF sem texto extraível (${text.trim().length} chars)`);
          continue;
        }
        docs.push({ title: item.title, text });
      } catch (e) {
        errors.push(`${item.title}: ${e instanceof Error ? e.message : "falha na extração"}`);
      }
    }

    if (docs.length === 0) {
      return json({ error: "Não foi possível extrair texto dos PDFs", details: errors }, 502);
    }

    // Modo teste: só mostra o que foi extraído, sem IA e sem envio
    if (test) {
      return json({
        test: true,
        docs: docs.map((d) => ({ title: d.title, chars: d.text.length, preview: d.text.slice(0, 300) })),
        recipients: recipients.map((r) => r.name),
        errors,
        hasOpenAIKey: Boolean(openaiKey),
        model,
      });
    }

    if (!openaiKey) {
      return json({ complete: true, skipped: true, reason: "OPENAI_API_KEY não configurada", sent: 0 });
    }
    if (!wapiUrl || !wapiToken) {
      return json({ error: "WHATSAPI_SERVER_URL ou WHATSAPI_INSTANCE_TOKEN não configurados" }, 500);
    }

    // 2. Um resumo por dia (não por arquivo), para não repetir a mesma leitura
    const summaryKey = `resumo:${bgDate}`;
    if (!force) {
      const { data: seen } = await supabase
        .from("notification_log")
        .select("bg_date")
        .eq("bg_date", summaryKey)
        .maybeSingle();
      if (seen) return json({ complete: true, alreadySent: true, skipped: true, sent: 0 });
    }

    const aiRes = await fetchWithTimeout(
      "https://api.openai.com/v1/chat/completions",
      {
        method: "POST",
        headers: { Authorization: `Bearer ${openaiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0.2,
          messages: buildPrompt(bgDate, docs),
        }),
      },
      90_000,
    );

    const aiData = await aiRes.json().catch(() => ({}));
    if (!aiRes.ok) {
      const detail = aiData?.error?.message ?? `HTTP ${aiRes.status}`;
      return json({ error: `OpenAI: ${detail}` }, 502);
    }

    const summary = String(aiData?.choices?.[0]?.message?.content ?? "").trim();
    if (!summary) return json({ error: "Resposta vazia da IA" }, 502);

    // 3. Envio no WhatsApp, só para quem está marcado
    const message = `📝 Resumo do BG de ${bgDate}\n\n${summary}`;
    const results: Array<{ phone: string; success: boolean; error?: string }> = [];
    let sent = 0;

    for (const r of recipients) {
      let ok = false;
      let errMsg: string | undefined;
      try {
        const res = await fetchWithTimeout(
          `${wapiUrl}/send/text`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", token: wapiToken },
            body: JSON.stringify({ number: r.phone, text: message, instance: instanceName }),
          },
          30_000,
        );
        ok = res.ok;
        if (!ok) errMsg = (await res.text().catch(() => "")).slice(0, 300);
      } catch (e) {
        errMsg = e instanceof Error ? e.message : "erro no envio";
      }
      if (ok) sent++;
      results.push({ phone: r.phone, success: ok, error: errMsg });
      await new Promise((r2) => setTimeout(r2, 400));
    }

    if (sent > 0) {
      await supabase
        .from("notification_log")
        .upsert({ bg_date: summaryKey, sent_count: sent }, { onConflict: "bg_date", ignoreDuplicates: true });
    }

    return json({ success: sent > 0, complete: sent === recipients.length, sent, summary, results, errors }, sent > 0 ? 200 : 502);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-summary error:", msg);
    return json({ error: msg }, 500);
  }
});
