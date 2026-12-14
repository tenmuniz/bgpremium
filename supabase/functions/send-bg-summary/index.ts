// Resumo do BG por IA, enviado no WhatsApp apenas para os destinatários
// marcados com `summary = true`. O PDF completo continua indo para todos.
//
// Um resumo POR DOCUMENTO (regra do prompt: nunca misturar documentos), com o
// formato final montado aqui — o layout não depende do humor do modelo.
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

const MAX_DOCS = 5;
const MAX_CHARS_PER_DOC = 220_000; // ~55k tokens, cabe no contexto do modelo

// ── Prompt ───────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `Você vai ler o Boletim Geral (BG) da Polícia Militar do Pará (PMPA) e entregar um resumo curto e direto, sempre no mesmo formato.

CONTEXTO
O destinatário é o Capitão Willames Cezar Braga Muniz, comandante da 20ª CIPM, que abrange Muaná e Ponta de Pedras, subordinada ao CPR XI (CPR 11). De segunda a sexta, depois das 19h, o BG é publicado com determinações, transferências, exonerações e nomeações. Ele não quer abrir o PDF e procurar item por item: leia o documento inteiro e reporte só o que importa, de forma sucinta.

Você recebe UM documento por vez. Nunca misture conteúdos de documentos diferentes.

O QUE PROCURAR NO DOCUMENTO INTEIRO
1. Nome dele: Willames, Willames Cezar Braga Muniz (também pode aparecer grafado "César") ou Muniz. Cuidado com homônimos (ex.: SD Willames Pena Santos, 2º SGT Marcelo Muniz de Barros): se aparecer um homônimo, avise que não é ele.
2. 20ª CIPM, incluindo Muaná e Ponta de Pedras (no PDF, "Ponta de / Pedras" pode vir quebrado em duas linhas; e "Ponta de Pedras" como nome de rua/avenida em outra cidade NÃO é o município — não reporte). Prioridade: transferências, exonerações, nomeações e determinações envolvendo a unidade ou seus policiais.
3. CPR XI (também grafado CPR 11 ou CPR-XI).
4. Soure, que faz parte do CPR XI (inclui o 8º BPM). Soure é bem sucinto: elogios só como contagem ("12 elogios"), sem teor e sem nomes. Outros eventos de Soure (transferência, audiência etc.) em uma linha breve.
5. Todas as exonerações e transferências de oficiais da PMPA inteira, de tenente a coronel, incluindo nomeações, dispensas de função de comando e subcomando e quem passa a responder interinamente por comando. Resuma como: exonerado/transferido de X para Y / assumiu o comando de Y / respondendo pelo comando de Y, sempre com a página.
   - Excluir: praças, aspirantes, "transferir férias" e concessões de trânsito/instalação referentes a transferências antigas já publicadas.

REGRAS
- Seja sucinto: UMA linha por item, no máximo ~20 palavras, com a página (ex.: "p. 41").
- NUNCA copie o parágrafo do BG. Cite a norma pelo número e diga o efeito. Nível de detalhe esperado:
  "OS 058/2026 – Operação Festas Seguras em Muaná (22–31/12), 50 GCJO (p. 31)"
  "Port. 123/2026 – Transferência do Cap. Silva do 1º BPM para o CPR XI (p. 12)"
- Não repita na seção do nome o que já estiver nas outras seções. Em "nome" vai só o que trata dele especificamente (citação, elogio, designação, dispensa, transferência). Se ele apenas assina ou aprova atos já listados, escreva uma linha: "assinou/aprovou os atos da 20ª CIPM (p. XX)".
- Audiências: informe data, hora, local e quem foi intimado.
- Elogios: os da 20ª CIPM e do CPR XI podem ser resumidos em uma linha; os de Soure, só a contagem.
- Não invente nada: só reporte o que estiver no documento. Se algo estiver ilegível ou ambíguo, diga isso em vez de chutar.

SAÍDA
Responda SOMENTE um objeto JSON válido, sem markdown e sem texto fora do JSON, com exatamente estas chaves, cada uma uma lista de strings (lista vazia quando não houver nada):
{"nome": [], "cipm20": [], "cpr11": [], "soure": [], "exoneracoes": []}`;

interface Sections {
  nome: string[];
  cipm20: string[];
  cpr11: string[];
  soure: string[];
  exoneracoes: string[];
}

const EMPTY_SECTIONS = (): Sections => ({ nome: [], cipm20: [], cpr11: [], soure: [], exoneracoes: [] });

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : [];

// ── Extração e IA ────────────────────────────────────────────────────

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

/** Texto com marcação de página — o resumo precisa citar "p. N". */
const pdfToText = async (bytes: Uint8Array): Promise<string> => {
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  const pages = Array.isArray(text) ? text : [String(text ?? "")];
  return pages
    .map((pageText, i) => `\n\n=== PÁGINA ${i + 1} ===\n${pageText}`)
    .join("")
    .slice(0, MAX_CHARS_PER_DOC);
};

const summarizeDoc = async (
  apiKey: string,
  model: string,
  doc: { title: string; text: string },
): Promise<Sections> => {
  const res = await fetchWithTimeout(
    "https://api.openai.com/v1/chat/completions",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: `Documento: ${doc.title}\n${doc.text}` },
        ],
      }),
    },
    120_000,
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);

  const raw = String(data?.choices?.[0]?.message?.content ?? "");
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`resposta não é JSON: ${raw.slice(0, 120)}`);
  }

  return {
    nome: asList(parsed.nome),
    cipm20: asList(parsed.cipm20),
    cpr11: asList(parsed.cpr11),
    soure: asList(parsed.soure),
    exoneracoes: asList(parsed.exoneracoes),
  };
};

// ── Montagem da mensagem ─────────────────────────────────────────────

const MONTHS: Record<string, string> = {
  JAN: "01", FEV: "02", MAR: "03", ABR: "04", MAI: "05", JUN: "06",
  JUL: "07", AGO: "08", SET: "09", OUT: "10", NOV: "11", DEZ: "12",
};

/** Cabeçalho a partir do título do documento. */
const buildHeader = (title: string, fallbackDate: string): string => {
  const numero = title.match(/N[.º°\s]*(\d+)/i)?.[1] ?? "";
  const roman = title.match(/N[.º°\s]*\d+\s*(I{1,3}|IV|V)\b/)?.[1] ?? "";
  const m = title.match(/(\d{1,2})\s+([A-Z]{3})\s+(\d{4})/i);
  const data = m ? `${m[1].padStart(2, "0")}/${MONTHS[m[2].toUpperCase()] ?? "??"}/${m[3]}` : fallbackDate;

  if (/^ADIT/i.test(title.trim())) {
    const theme = title.split(/\s[-—–]\s/).slice(1).join(" - ").trim();
    const suffix = [roman ? `${numero} ${roman}` : numero].filter(Boolean).join(" ");
    return `📋 Aditamento ao BG nº ${suffix || "—"}, de ${data}${theme ? ` — ${theme}` : ""}`;
  }
  return `📋 BG nº ${numero || "—"}, de ${data}`;
};

const unique = (items: string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
};

/** Números de norma citados numa linha ("OS 058/2026", "Port. 123/2026"). */
const normTokens = (line: string): string[] =>
  (line.match(/\b\d{2,4}\s*\/\s*20\d{2}\b/g) ?? []).map((t) => t.replace(/\s+/g, ""));

/**
 * Tira da seção do nome o que já está listado nas outras seções: se a linha
 * cita a mesma norma (OS/Portaria) que aparece em 20ª CIPM/CPR XI/Soure, ela é
 * repetição — o nome do comandante aparece nesses atos porque ele os assinou.
 */
const dedupeAgainstSections = (sections: Sections) => {
  const others = new Set(
    [...sections.cipm20, ...sections.cpr11, ...sections.soure, ...sections.exoneracoes]
      .flatMap((line) => normTokens(line)),
  );
  if (others.size === 0) return;

  const before = sections.nome.length;
  sections.nome = sections.nome.filter((line) => {
    const tokens = normTokens(line);
    return tokens.length === 0 || !tokens.some((t) => others.has(t));
  });

  // Se tudo o que havia sobre ele era assinatura de atos já listados, diz isso
  // em vez de "nada" — o fato de ele ter assinado continua sendo informação.
  if (before > 0 && sections.nome.length === 0) {
    sections.nome = ["assinou/aprovou os atos já listados abaixo"];
  }
};

const isDocumentEmpty = (sections: Sections) =>
  (Object.keys(sections) as Array<keyof Sections>).every((k) => sections[k].length === 0);

const bullets = (items: string[], emptyText: string) =>
  items.length === 0 ? `• ${emptyText}` : items.map((i) => `• ${i}`).join("\n");

const buildMessage = (header: string, sections: Sections): string => {
  // Documento sem nada: uma linha basta — mandar o template inteiro é ruído.
  if (isDocumentEmpty(sections)) return `${header}\n• nada de relevante.`;

  return [
    header,
    "",
    `👤 SEU NOME:`,
    bullets(sections.nome, "nada"),
    "",
    `🛡️ 20ª CIPM:`,
    bullets(sections.cipm20, "nada"),
    "",
    `🏛️ CPR XI:`,
    bullets(sections.cpr11, "nada"),
    "",
    `📍 SOURE:`,
    bullets(sections.soure, "nada"),
    "",
    `➖➖➖➖➖➖➖➖`,
    `🔄 EXONERAÇÕES / TRANSFERÊNCIAS`,
    bullets(sections.exoneracoes, "Nenhuma."),
  ].join("\n");
};

// ── Handler ──────────────────────────────────────────────────────────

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
    const dryRun = Boolean(body.dryRun); // monta as mensagens e devolve, sem enviar

    const items = (Array.isArray(body.items) ? body.items : [])
      .map((it: { url?: string; title?: string }) => ({
        url: String(it?.url ?? ""),
        title: String(it?.title ?? "Boletim Geral"),
      }))
      .filter((it: { url: string }) => it.url)
      .slice(0, MAX_DOCS);

    if (items.length === 0) return json({ error: "Nenhum item para resumir" }, 400);

    const { data: recipients, error: recErr } = await supabase
      .from("whatsapp_recipients")
      .select("id, name, phone, active, summary")
      .eq("active", true)
      .eq("summary", true);
    if (recErr) throw recErr;

    if (!recipients?.length) {
      return json({ complete: true, skipped: true, reason: "Nenhum destinatário marcado para receber resumo", sent: 0 });
    }

    // 1. Texto de cada PDF, com marcação de página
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

    if (test) {
      return json({
        test: true,
        docs: docs.map((d) => ({ title: d.title, chars: d.text.length, preview: d.text.slice(0, 240) })),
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

    const summaryKey = `resumo:${bgDate}`;
    if (!force && !dryRun) {
      const { data: seen } = await supabase
        .from("notification_log")
        .select("bg_date")
        .eq("bg_date", summaryKey)
        .maybeSingle();
      if (seen) return json({ complete: true, alreadySent: true, skipped: true, sent: 0 });
    }

    // 2. Uma chamada de IA por documento, em paralelo (documentos não se misturam)
    const settled = await Promise.allSettled(docs.map((d) => summarizeDoc(openaiKey, model, d)));

    const messages: Array<{ title: string; text: string }> = [];
    settled.forEach((result, idx) => {
      const doc = docs[idx];
      if (result.status === "rejected") {
        errors.push(`${doc.title}: ${result.reason instanceof Error ? result.reason.message : "falha na IA"}`);
        return;
      }
      const sections = result.value;
      for (const key of Object.keys(sections) as Array<keyof Sections>) {
        sections[key] = unique(sections[key]);
      }
      dedupeAgainstSections(sections);
      messages.push({ title: doc.title, text: buildMessage(buildHeader(doc.title, bgDate), sections) });
    });

    if (messages.length === 0) return json({ error: "A IA não conseguiu resumir nenhum documento", details: errors }, 502);

    if (dryRun) return json({ dryRun: true, messages: messages.map((m) => m.text), errors });

    // 3. Envio: por destinatário, na ordem dos documentos
    const results: Array<{ phone: string; docs: number; success: boolean; error?: string }> = [];
    let sent = 0;

    for (const r of recipients) {
      let okCount = 0;
      let errMsg: string | undefined;

      for (const msg of messages) {
        try {
          const res = await fetchWithTimeout(
            `${wapiUrl}/send/text`,
            {
              method: "POST",
              headers: { "Content-Type": "application/json", token: wapiToken },
              body: JSON.stringify({ number: r.phone, text: msg.text, instance: instanceName }),
            },
            30_000,
          );
          if (res.ok) okCount++;
          else if (!errMsg) errMsg = (await res.text().catch(() => "")).slice(0, 300);
        } catch (e) {
          if (!errMsg) errMsg = e instanceof Error ? e.message : "erro no envio";
        }
        await new Promise((r2) => setTimeout(r2, 600));
      }

      if (okCount > 0) sent++;
      results.push({ phone: r.phone, docs: okCount, success: okCount === messages.length, error: errMsg });
    }

    if (sent > 0) {
      await supabase
        .from("notification_log")
        .upsert({ bg_date: summaryKey, sent_count: sent }, { onConflict: "bg_date", ignoreDuplicates: true });
    }

    return json(
      { success: sent > 0, complete: sent === recipients.length, sent, messages: messages.map((m) => m.text), results, errors },
      sent > 0 ? 200 : 502,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-summary error:", msg);
    return json({ error: msg }, 500);
  }
});
