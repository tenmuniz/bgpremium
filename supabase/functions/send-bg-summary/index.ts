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

const CONTEXT = `Você vai ler o Boletim Geral (BG) da Polícia Militar do Pará (PMPA) e entregar um resumo curto e direto, sempre no mesmo formato.

CONTEXTO
O destinatário é o Capitão Willames Cezar Braga Muniz, comandante da 20ª CIPM, que abrange Muaná e Ponta de Pedras, subordinada ao CPR XI (CPR 11). De segunda a sexta, depois das 19h, o BG é publicado com determinações, transferências, exonerações e nomeações. Ele não quer abrir o PDF e procurar item por item: leia o documento inteiro e reporte só o que importa, de forma sucinta.

Você recebe UM documento por vez. Nunca misture conteúdos de documentos diferentes.`;

const CRITERIA = `O QUE PROCURAR NO DOCUMENTO INTEIRO
1. Nome dele: Willames, Willames Cezar Braga Muniz (também pode aparecer grafado "César") ou Muniz. Cuidado com homônimos (ex.: SD Willames Pena Santos, 2º SGT Marcelo Muniz de Barros): se aparecer um homônimo, avise que não é ele.
2. 20ª CIPM, incluindo Muaná e Ponta de Pedras (no PDF, "Ponta de / Pedras" pode vir quebrado em duas linhas; e "Ponta de Pedras" como nome de rua/avenida em outra cidade NÃO é o município — não reporte). Prioridade: transferências, exonerações, nomeações e determinações envolvendo a unidade ou seus policiais.
3. CPR XI (também grafado CPR 11 ou CPR-XI).
4. Soure, que faz parte do CPR XI (inclui o 8º BPM). Soure é bem sucinto: elogios só como contagem ("12 elogios"), sem teor e sem nomes. Outros eventos de Soure (transferência, audiência etc.) em uma linha breve. Não repita o MESMO fato em SOURE e em CPR XI — mas OS e ordens de operação do 8º BPM vão em CPR XI, não em SOURE. Se este documento não tiver nada de Soure, escreva "nada": jamais repita uma contagem que não esteja neste documento.
5. Todas as exonerações e transferências de oficiais da PMPA inteira, de tenente a coronel, incluindo nomeações, dispensas de função de comando e subcomando e quem passa a responder interinamente por comando. Resuma como: exonerado/transferido de X para Y / assumiu o comando de Y / respondendo pelo comando de Y, sempre com a página.
   - Excluir: praças, aspirantes, "transferir férias" e concessões de trânsito/instalação referentes a transferências antigas já publicadas.

NOMEIE O ATO CORRETAMENTE
- Inspeção médica é lista de APTO / FALTA / DEIXA DE SER INSPECIONADO. NÃO é elogio.
- Elogio é elogio. Dispensa é dispensa. Afastamento é afastamento. Escala é escala. Não troque o nome do ato.
- NOME DE PESSOA SEMPRE POR EXTENSO, exatamente como está no BG. Você não sabe o nome de guerra do militar, então nunca abrevie, nunca apelide e nunca invente: escreva o nome completo.
- Cada militar é uma linha própria, com o resultado DELE. Se dois militares têm resultados diferentes, são duas linhas — nunca junte numa só.
  Ex.: "🏥 SD *Nome Completo do Militar* (RG 00000): *FALTA* na inspeção médica · p. XX"
       "🏥 SD *Outro Nome Completo* (RG 00000): *APTO* na inspeção médica · p. XX"
- Só agrupe pessoas na mesma linha quando o resultado for idêntico para todas.

FORMATO E ESTILO (vale para cada linha)
- ATENÇÃO: os exemplos abaixo mostram só o FORMATO. Nunca copie deles número, nome, norma, página ou contagem — use exclusivamente o que estiver no documento. Exemplo é molde, não é dado.
- Negrito no WhatsApp é *asterisco simples*. NUNCA use **dois asteriscos** — aparece literal na tela.
- Comece cada linha com um emoji do assunto: 🚔 operação/serviço, 👮 pessoal, 📄 norma, ⚖️ judicial, 🎖️ elogio, 📅 prazo, 🏥 saúde.
- MÁXIMO ~15 palavras por linha. O que não muda decisão não entra. Se cortar fosse perder informação (nome, RG, resultado), passe de 15 — mas não encha de contexto.
- INTERPRETE, não transcreva. Diga o efeito prático em vez de copiar "que tem como finalidade...".
  Ruim: "Aprovação da Ordem de Serviço n.º 000/0000, expedida pelo Comando da 20ª CIPM, que tem como finalidade empenhar policiamento referente à Operação X, com a aprovação de 00 Gratificações Complementares de Jornada Operacional..."
  Bom: "🚔 *OS 000/0000*: Operação X em *Município*, 00–00/00 · *00 GCJO* · p. XX"
- Agrupe itens repetidos: 3 ou mais do mesmo assunto viram uma linha só ("🚔 *N OS* de operações em Muaná e Ponta de Pedras · p. XX"). Exceção: OS da própria 20ª CIPM ficam uma linha cada — cada uma tem data e GCJO próprios e ele precisa ver todas.
- Destaque em *negrito*: número da norma, nomes de pessoas, unidade, datas e quantidades.

PROFUNDIDADE POR SEÇÃO
- 👤 SEU NOME e 🛡️ 20ª CIPM: é o que ele precisa de verdade. Pode detalhar — data, GCJO, nome, página.
- 🏛️ CPR XI, 📍 SOURE e 🔄 EXONERAÇÕES / TRANSFERÊNCIAS: só o suficiente para ele saber o que está acontecendo. Uma linha curta por item, sem explicar, sem contexto, sem nomes de terceiros. Se houver muitos itens do mesmo tipo, agrupe numa linha só.
  Ex. CPR XI: "🚔 *OS 000/0000*: Operação X no CPR XI · 000 GCJO · p. XX"
  Ex. Soure: "🎖️ *N elogios* ao 8º BPM · p. XX"
  Ex. Exoneração: "👮 *Cap. Fulano*: 1º BPM → CPR XI · p. XX"
- Em Soure, elogios são SÓ a quantidade. Nunca o teor, nunca nomes.
- No CPR XI, se houver 3 ou mais OS, escreva UMA linha só: "🚔 *OS 229 a 234/2026*: operações do 8º BPM · 153 GCJO · p. 32-33". Nunca liste OS uma por uma no CPR XI.
- Documento longo (manual, doutrina, resolução, regulamento): o ato de aprovação em si SEMPRE entra — número da resolução, órgão, o que foi aprovado e a página. É o que interessa; o conteúdo do manual não.
- Norma da PMPA inteira (resolução, portaria, doutrina, manual) que não é de uma unidade específica: uma linha na seção 🏛️ CPR XI começando com 📄. Nunca na seção de exonerações.
- Nunca reaproveite um número de outra linha (GCJO, dias de afastamento) como se fosse contagem de elogios. Se o documento não tem elogios, escreva "nada" — não invente uma contagem.

REGRAS
- UMA linha por item, sempre com a página ao final (ex.: "p. 41"). A página é aquela onde o item realmente está — nunca uma faixa larga tipo "p. 1-63".
- Se o nome dele não aparecer no documento, escreva exatamente "nada" nessa seção. Nunca escreva "não citado", "não mencionado" ou parecido: isso é ruído.
- Nunca repita o mesmo fato em duas linhas — nem na mesma seção, nem em seções diferentes. Junte em uma linha só.
- Não economize a ponto de perder item: se o documento tem QUALQUER coisa da 20ª CIPM (elogio, dispensa, afastamento, OS, determinação, inspeção médica), isso aparece na seção 20ª CIPM. "nada" só quando realmente não há nada.
- Não repita na seção do nome o que já estiver nas outras seções. Em "nome" vai só o que trata dele especificamente (citação, elogio, designação, dispensa, transferência). Se ele apenas assina ou aprova atos já listados, escreva uma linha: "assinou/aprovou os atos da 20ª CIPM (p. XX)".
- Audiências: informe data, hora, local e quem foi intimado.
- Elogios: os da 20ª CIPM e do CPR XI podem ser resumidos em uma linha; os de Soure, só a contagem.
- Não invente nada: só reporte o que estiver no documento. Se algo estiver ilegível ou ambíguo, diga isso em vez de chutar.
- CONFERÊNCIA FINAL, antes de responder: releia cada linha contra o texto e confirme (a) nome completo igual ao do BG, (b) RG igual, (c) resultado igual, (d) página certa, (e) o nome do ato certo. Se qualquer item não bater, corrija. É melhor uma linha a mais do que uma pessoa faltando.

`;

const OUTPUT_SPEC = `Responda SOMENTE um objeto JSON válido, sem markdown em volta e sem texto fora do JSON, com exatamente estas chaves, cada uma uma lista de strings (lista vazia quando não houver nada):
{"nome": [], "cipm20": [], "cpr11": [], "soure": [], "exoneracoes": []}

Cada string é UMA linha já pronta para o WhatsApp, com emoji, negrito *simples* e a página. Não inclua o marcador "•" (ele é adicionado depois).`;

const SYSTEM_PROMPT = `${CONTEXT}

${CRITERIA}

SAÍDA
${OUTPUT_SPEC}`;

// Segunda passada: audita o rascunho contra o documento e devolve a versão
// final. Uma passada só deixa item para trás, e o comandante não pode perder
// nada — é melhor uma linha a mais do que um militar faltando.
const VERIFY_PROMPT = `${CONTEXT}

${CRITERIA}

CONFERÊNCIA (sua tarefa agora)
Você recebe o texto do documento e um resumo JÁ FEITO dele. Audite esse resumo e devolva a versão final, completa e correta.
1. Percorra o documento inteiro, página por página, procurando TODO item que se encaixe nas seções acima.
2. Para cada item encontrado, veja se o resumo já o tem.
3. Faltou? ACRESCENTE. Nome, RG, resultado, ato ou página errada? CORRIJA.
4. NÃO APAGUE item do resumo só porque você não o achou de primeira: procure outra vez, página por página. Só remova o que for comprovadamente invenção (número, nome ou página que não existe no documento).
5. Não invente. Na dúvida entre incluir e omitir, INCLUA: ele prefere uma linha a mais do que um item faltando.
6. NÃO DESAGRUPE: se um item já está representado por uma linha agrupada ("*6 OS* do 8º BPM · 153 GCJO · p. 32-33"), ele NÃO falta. Não troque uma linha agrupada por seis.
7. Respeite a profundidade por seção: CPR XI, SOURE e EXONERAÇÕES continuam curtos, mesmo que o documento tenha muitos itens deles.
8. Se o rascunho inventou algo que não está no documento (contagem, página, nome, norma), REMOVA. Exemplo típico: repetir uma contagem de elogios que não existe neste documento.

Devolva as listas COMPLETAS: o que já estava certo + o que você acrescentou ou corrigiu.

SAÍDA
${OUTPUT_SPEC}`;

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

const toSections = (parsed: Record<string, unknown>): Sections => ({
  nome: asList(parsed.nome),
  cipm20: asList(parsed.cipm20),
  cpr11: asList(parsed.cpr11),
  soure: asList(parsed.soure),
  exoneracoes: asList(parsed.exoneracoes),
});

const callAI = async (
  apiKey: string,
  model: string,
  system: string,
  user: string,
  timeoutMs = 150_000,
): Promise<Record<string, unknown>> => {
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
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }),
    },
    timeoutMs,
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);

  const raw = String(data?.choices?.[0]?.message?.content ?? "");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`resposta não é JSON: ${raw.slice(0, 120)}`);
  }
};

/**
 * Duas passadas por documento:
 *   1. resume;
 *   2. audita o resumo contra o documento inteiro e devolve a versão completa.
 * Se a auditoria falhar, vale o rascunho — melhor um resumo imperfeito do que
 * nenhum.
 */
const summarizeDoc = async (
  apiKey: string,
  model: string,
  doc: { title: string; text: string },
): Promise<Sections> => {
  const source = `Documento: ${doc.title}\n${doc.text}`;
  const draft = toSections(await callAI(apiKey, model, SYSTEM_PROMPT, source));

  try {
    const audit = await callAI(
      apiKey,
      model,
      VERIFY_PROMPT,
      `${source}\n\n=== RESUMO JÁ FEITO (audite e complete) ===\n${JSON.stringify(draft, null, 1)}`,
    );
    return toSections(audit);
  } catch (e) {
    console.error(`Auditoria falhou em "${doc.title}", usando o rascunho:`, e);
    return draft;
  }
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
    return `📋 *Aditamento ao BG nº ${suffix || "—"}*, de ${data}${theme ? ` — ${theme}` : ""}`;
  }
  return `📋 *BG nº ${numero || "—"}*, de ${data}`;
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

// ── Redes de segurança (o modelo às vezes escorrega) ─────────────────

/** "não citado", "0 elogios"… — o usuário quer "nada", não ruído. */
const NOISE = /n[ãa]o\s+(?:foi\s+)?(?:citad|mencionad|aparec|consta|registrad)|\b0\s+elogios?\b/i;

const STOPWORDS = new Set([
  "dos", "das", "para", "por", "com", "que", "uma", "num", "pela", "pelo",
  "aos", "nas", "nos", "sao", "foi", "tem", "como", "mais", "seu", "sua", "the",
]);

/** Palavras significativas, sem emoji/negrito/pontuação — para comparar linhas. */
const signature = (line: string): Set<string> =>
  new Set(
    line
      .replace(/[*_~`]/g, "")
      .replace(/[^\p{L}\p{N}\s]/gu, " ")
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOPWORDS.has(w)),
  );

/** true se as duas linhas falam essencialmente do mesmo fato (Jaccard). */
const sameFact = (a: Set<string>, b: Set<string>): boolean => {
  if (a.size === 0 || b.size === 0) return false;
  let hits = 0;
  for (const t of a) if (b.has(t)) hits++;
  return hits / (a.size + b.size - hits) >= 0.6;
};

const cleanSections = (sections: Sections) => {
  for (const key of Object.keys(sections) as Array<keyof Sections>) {
    sections[key] = sections[key].filter((line) => !NOISE.test(line));
  }

  // Soure é subordinado ao CPR XI: o mesmo fato não pode sair nas duas seções.
  const soure = sections.soure.map(signature);
  if (soure.length > 0) {
    sections.cpr11 = sections.cpr11.filter((line) => !soure.some((s) => sameFact(signature(line), s)));
  }

  // Elogio do 8º BPM/Soure pertence à seção SOURE — no CPR XI ele só duplica.
  if (sections.soure.length > 0) {
    sections.cpr11 = sections.cpr11.filter(
      (line) => !(/elogio/i.test(line) && /soure|8[ºo]\s*bpm/i.test(line)),
    );
  }
};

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
      cleanSections(sections);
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
