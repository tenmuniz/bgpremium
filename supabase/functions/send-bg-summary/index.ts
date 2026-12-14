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

const MAX_DOCS = 10; // um dia chega a ter 7 documentos (BG + 6 aditamentos)
// Sem corte: o BG passa de 100 páginas e o que ficava depois do limite (às
// vezes uma audiência de militar da unidade) simplesmente desaparecia.
const MAX_CHARS_PER_DOC = 1_000_000;

// ── Prompt ───────────────────────────────────────────────────────────

const CONTEXT = `Você vai ler o Boletim Geral (BG) da Polícia Militar do Pará (PMPA) e entregar um resumo curto e direto, sempre no mesmo formato.

CONTEXTO
O destinatário é o Capitão Willames Cezar Braga Muniz, comandante da 20ª CIPM, que abrange Muaná e Ponta de Pedras, subordinada ao CPR XI (CPR 11). De segunda a sexta, depois das 19h, o BG é publicado com determinações, transferências, exonerações e nomeações. Ele não quer abrir o PDF e procurar item por item: leia o documento inteiro e reporte só o que importa, de forma sucinta.

Você recebe UM documento por vez. Nunca misture conteúdos de documentos diferentes.

Você INTERPRETA o texto. Não transcreve, não copia parágrafo, não faz busca por palavra: leia, entenda e diga em poucas palavras o que muda na prática.`;

const CRITERIA = `AS CINCO SEÇÕES — e só elas

1) nome — SEU NOME
Qualquer menção a Willames Cezar Braga Muniz, Willames ou Muniz: citação, elogio, designação, dispensa, transferência, promoção.
Homônimo não é ele (outro Willames ou outro Muniz de unidade diferente): avise que não é ele.
Sem menção: "nada".

2) cipm20 — 20ª CIPM
Tudo que envolve a 20ª CIPM, Muaná ou Ponta de Pedras: policiais da unidade, ordens de serviço, elogios, inspeção médica, afastamento, determinação, escala.
Um militar por linha, com o resultado dele. Nome completo como está no BG.
Audiência de militar da unidade: data, hora e quem foi intimado.
Elogio: diga quem consignou ou aprovou. Ele é o comandante e precisa saber se o elogio foi dado por ele ou por outra autoridade.
Sem nada: "nada".

3) exoneracoes — EXONERAÇÕES / TRANSFERÊNCIAS
Só OFICIAIS, de Tenente a Coronel, de qualquer unidade da PMPA: exonerado, transferido, nomeado, dispensado de comando, respondendo pelo comando.
Formato: quem, de onde para onde.
NÃO entram praças, aspirantes, férias, trânsito, instalação.
Sem nada: "Nenhuma."

4) cpr11 — CPR XI (MUITO SUCINTO)
No máximo 3 linhas. Só o que muda algo no comando da região.
Sem nada: "nada".

5) soure — SOURE (MUITO SUCINTO)
Uma linha. Elogios: só a quantidade. Um fato relevante: uma linha.
Sem nada: "nada".

O QUE NUNCA ENTRA
- outro batalhão ou unidade que não seja 20ª CIPM, CPR XI ou Soure
- praça em exoneração ou transferência
- manual, doutrina, resolução interna, currículo, contrato, licitação
- audiência de militar de OUTRA unidade (a de militar da 20ª CIPM entra)
- qualquer coisa que não caiba nas cinco seções acima`;

const FORMAT = `COMO ESCREVER CADA LINHA
- Emoji no começo: 🚔 serviço/operação, 👮 pessoal, 🏥 saúde, 🎖️ elogio, 📄 norma.
- Negrito no WhatsApp é *asterisco simples*. Nunca **dois**.
- Curto: ~15 palavras. O que não muda decisão não entra.
- Termine com a página: "· p. 41". A página onde o item está, não uma faixa.
- Nome de pessoa por extenso, como no BG. Nunca abrevie nem invente nome de guerra.
- Não repita o mesmo fato em duas seções.
- Os exemplos deste prompt mostram formato, não dados: não copie número, nome nem página deles.`;

const OUTPUT_SPEC = `Responda SOMENTE um objeto JSON válido, sem markdown em volta e sem texto fora do JSON, com exatamente estas chaves, cada uma uma lista de strings (lista vazia quando não houver nada):
{"nome": [], "cipm20": [], "cpr11": [], "soure": [], "exoneracoes": []}

Cada string é UMA linha já pronta para o WhatsApp, com emoji, negrito *simples* e a página. Não inclua o marcador "•" (ele é adicionado depois).`;

const SYSTEM_PROMPT = `${CONTEXT}

${CRITERIA}

${FORMAT}

SAÍDA
${OUTPUT_SPEC}`;

// ── Etapa 1: localizar (código, não IA) ──────────────────────────────
// A IA não consegue varrer 63 páginas sem esquecer item ou duplicar. Quem
// localiza aqui é o código: determinístico, não esquece e não inventa. A IA
// entra só na etapa 2, para interpretar o que foi encontrado.
const RE_NOME = /WILLAMES|MUNIZ/i;
// Variações que aparecem no BG: "20ª CIPM", "20 CIPM", "20º CIPM",
// "VIGÉSIMA CIPM", "20ª COMPANHIA", e o município (às vezes sem acento).
const RE_CIPM20 =
  /20\s*[ªa°ºo]?\s*CIPM|VIG[ÉE]SIMA\s+CIPM|20\s*[ªa°ºo]?\s*COMPANHIA|MUAN[AÁ]|PONTA\s+DE\s+PEDRAS/i;
const RE_CPR11 = /CPR\s*[-–]?\s*(XI|11)\b|CPRXI/i;
const RE_SOURE = /SOURE|8\s*[ºo°]?\s*BPM|OITAVO\s+BPM/i;
const RE_EXON =
  /EXONERA|TRANSFERID|TRANSFERIR|TRANSFERÊNCIA|NOMEAR|NOMEADO|DISPENSAR|DISPENSADO|RESPONDER\s+PELO/i;

// Só interessa exoneração/transferência de OFICIAL (Tenente a Coronel).
// Praça (subtenente, sargento, cabo, soldado) fica de fora, mesmo na mesma página.
const OFFICER_RE =
  /\b(CEL|CORONEL|TEN\s*CEL|TENENTE[- ]CORONEL|MAJ|MAJOR|CAP|CAPIT[ÃA]O|1[ºo°]\s*TEN|2[ºo°]\s*TEN|TENENTE)\b/i;
const PRACA_RE = /\b(SUBTEN|SUB\s*TEN|SGT|CB|SD|SOLDADO|CABO|AL\s*PM)\b/i;

const MAX_BLOCKS = 60; // por seção, para não estourar o contexto
// Contexto generoso: quem assina o ato (o comandante, o chefe de gabinete)
// costuma estar 5 ou 6 linhas acima do ELOGIO/da exoneração.
const CONTEXT_LINES = 6;
// O título da página vai junto em todo trecho. Sem ele o modelo adivinha o
// que é a lista — foi assim que a "RELAÇÃO DE CONVOCADOS" do CAP virou
// "apto ao serviço ativo".
const PAGE_HEAD_LINES = 20;

const splitPages = (text: string): Array<{ n: number; body: string }> => {
  const re = /=== PÁGINA (\d+) ===/g;
  const marks: Array<{ n: number; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) marks.push({ n: Number(m[1]), start: m.index, end: m.index + m[0].length });

  return marks.map((mark, i) => {
    const body = text.slice(mark.end, i + 1 < marks.length ? marks[i + 1].start : text.length);
    // O BG imprime a página no rodapé ("PMPA/AJG Pág. 87"). É essa que o
    // comandante usa para achar o item — vale mais que o índice do PDF.
    const printed = Number(body.match(/P[áa]g\.\s*(\d+)/i)?.[1] ?? 0);
    return { n: printed > 0 ? printed : mark.n, body };
  });
};

// ── Títulos do documento ─────────────────────────────────────────────
// Um nome solto numa lista de 30 páginas não diz nada: a IA preenche o vazio
// inventando ("apto ao serviço ativo" numa relação de convocados do CAP).
// Aqui a gente acha os títulos e leva junto o que explica cada trecho.
const HEADING_START =
  /^(ANEXO|EDITAL|PORTARIA|RESOLUÇÃO|INSTRUÇÃO|●|PARTE|CAPÍTULO|TÍTULO|SEÇÃO|CAP\b|CURSO|PROCESSO|OFÍCIO|DESPACHO|RETIFICAÇÃO|CONVOCA|RELAÇÃO)/i;

const isHeading = (line: string): boolean => {
  const t = line.trim();
  if (t.length < 4 || t.length > 100) return false;
  if (/\bRG\b/i.test(t)) return false; // linha de militar, não título
  if (/^\d+\s/.test(t)) return false; // item numerado de lista
  if (/^BOLETIM GERAL/i.test(t)) return false; // cabeçalho repetido em toda página
  if (HEADING_START.test(t)) return true;

  const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, "");
  if (letters.length < 5) return false;
  const upper = (t.match(/[A-ZÀ-Þ]/g) ?? []).length;
  return upper / letters.length > 0.8;
};

/** Trechos do documento que interessam, com a página — encontrados por código. */
const locate = (text: string): Record<keyof Sections, string[]> => {
  const res: Record<keyof Sections, string[]> = {
    nome: [],
    cipm20: [],
    cpr11: [],
    soure: [],
    exoneracoes: [],
  };

  const pages = splitPages(text);

  // Títulos do documento inteiro, em ordem: (página, linha) → texto.
  const headings: Array<{ page: number; line: number; text: string }> = [];
  for (const page of pages) {
    const lines = page.body.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (isHeading(lines[i])) headings.push({ page: page.n, line: i, text: lines[i].trim() });
    }
  }

  /** Último título antes deste ponto do documento — é o que explica o trecho. */
  const sectionAt = (page: number, line: number): string => {
    let found = "";
    for (const h of headings) {
      if (h.page < page || (h.page === page && h.line <= line)) found = h.text;
      else break;
    }
    return found;
  };

  // Título maior do documento (edital, curso, processo): é o que dá sentido a
  // uma seção como "RELAÇÃO DE CONVOCADOS" — sem ele não se sabe convocado
  // para quê.
  const docTitle = headings.slice(0, 4).map((h) => h.text).join(" | ");

  for (let pi = 0; pi < pages.length; pi++) {
    const page = pages[pi];
    const lines = page.body.split("\n");
    const pageHasOfficer = OFFICER_RE.test(page.body);
    const picks: Record<keyof Sections, Set<number>> = {
      nome: new Set(),
      cipm20: new Set(),
      cpr11: new Set(),
      soure: new Set(),
      exoneracoes: new Set(),
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const targets: Array<keyof Sections> = [];

      // Cada trecho cai em UMA seção territorial só — a mais específica.
      // É isso que impede o mesmo fato de sair em 20ª CIPM e em CPR XI.
      if (RE_CIPM20.test(line)) targets.push("cipm20");
      else if (RE_CPR11.test(line)) targets.push("cpr11");
      else if (RE_SOURE.test(line)) targets.push("soure");

      if (RE_NOME.test(line)) targets.push("nome");
      if (pageHasOfficer && RE_EXON.test(line) && !PRACA_RE.test(line)) targets.push("exoneracoes");

      for (const t of targets) {
        const from = Math.max(0, i - CONTEXT_LINES);
        const to = Math.min(lines.length - 1, i + CONTEXT_LINES);
        for (let j = from; j <= to; j++) picks[t].add(j);
      }
    }

    // Janelas sobrepostas viram um bloco contíguo só: sem texto repetido,
    // que é o que fazia o redator comprimir tudo numa frase vaga.
    for (const key of Object.keys(picks) as Array<keyof Sections>) {
      const idx = [...picks[key]].sort((a, b) => a - b);
      if (idx.length === 0) continue;

      const ranges: Array<[number, number]> = [];
      let start = idx[0];
      let prev = idx[0];
      for (const n of idx.slice(1)) {
        if (n === prev + 1) {
          prev = n;
          continue;
        }
        ranges.push([start, prev]);
        start = n;
        prev = n;
      }
      ranges.push([start, prev]);

      for (const [a, b] of ranges) {
        if (res[key].length >= MAX_BLOCKS) break;
        const body = lines.slice(a, b + 1).join("\n").replace(/\n{2,}/g, "\n").trim();
        if (!body) continue;

        const head = lines.slice(0, PAGE_HEAD_LINES).join("\n").replace(/\n{2,}/g, "\n").trim();
        const block = a < PAGE_HEAD_LINES ? body : `CABEÇALHO DA PÁGINA:\n${head}\n[...]\n${body}`;

        // Trecho no começo da página: o que explica o título (o nome do curso,
        // por exemplo) costuma estar no fim da página anterior.
        let prefix = "";
        if (a < PAGE_HEAD_LINES + 10 && pi > 0) {
          const prev = pages[pi - 1].body.split("\n").slice(-15).join("\n").replace(/\n{2,}/g, "\n").trim();
          if (prev) prefix = `FIM DA PÁGINA ANTERIOR:\n${prev}\n[...]\n`;
        }

        const section = sectionAt(page.n, a);
        const sectionLine = section ? `SEÇÃO DO DOCUMENTO: ${section}\n` : "";
        const titleLine = docTitle && docTitle !== section ? `TÍTULO DO DOCUMENTO: ${docTitle}\n` : "";
        res[key].push(`[p. ${page.n}]\n${titleLine}${sectionLine}${prefix}${block}`);
      }
    }
  }

  // Uma seção mais ampla que só repete o que já está numa mais específica é
  // descartada: 20ª CIPM > CPR XI > Soure. Sem isso o mesmo fato sai duas vezes.
  const dropRepeats = (higher: string[], lower: string[]): string[] => {
    const sigs = higher.map(signature);
    return lower.filter((block) => {
      const s = signature(block);
      return !sigs.some((h) => sameFact(s, h));
    });
  };

  res.cpr11 = dropRepeats(res.cipm20, res.cpr11);
  res.soure = dropRepeats([...res.cipm20, ...res.cpr11], res.soure);

  return res;
};

// ── Etapa 2: escrever a partir dos trechos ───────────────────────────
const WRITE_PROMPT = `${CONTEXT}

${CRITERIA}

${FORMAT}

Você recebe TRECHOS LITERAIS do documento, já separados por seção, cada um com a página.
Eles foram encontrados por busca no texto — então podem ter sobrado trechos que não
interessam, e podem faltar detalhes que estão fora do trecho. Escreva o resumo a partir
SÓ desses trechos.

- Interprete o trecho e diga o efeito em poucas palavras. Não copie o trecho inteiro.
- NÃO acrescente nada que não esteja nos trechos. Se o trecho não diz o motivo, não invente o motivo.
- Use a palavra do documento: se diz FALTA, escreva FALTA; se diz APTO, escreva APTO. Não troque por outra coisa.
- Se o trecho for uma relação/anexo, diga o que é a relação conforme o CABEÇALHO DA PÁGINA (ex.: "relação de convocados", "cronograma"). Se o cabeçalho não disser, escreva só o que está escrito. NUNCA invente um parecer ("apto ao serviço ativo") que não esteja no texto.
- Cada trecho vem com a SEÇÃO DO DOCUMENTO: é o título que explica o que é aquela lista ou aquele ato. Use isso para dizer o que o militar está fazendo ali (convocado para curso, inspeção de saúde, elogio, audiência, dispensa). Se a seção não bastar, escreva só o que está escrito.
- Nome de pessoa por extenso, como no trecho. Se o trecho traz um militar, ele entra.
- Um militar por linha, com o resultado dele. Dois militares, duas linhas.
- Cada Ordem de Serviço é uma linha própria: número da OS, operação, município, datas e GCJO.
- Cada trecho já vem na seção certa: não repita o mesmo fato em outra seção.
- Trecho que não é da seção (outro batalhão, outro estado, praça em exoneração, manual): ignore.
- Cada seção recebe só os trechos dela. Trecho de uma seção não vaza para outra.
- Seção com "(nada)" ou só com trechos irrelevantes: escreva "nada" (ou "Nenhuma." em exoneracoes).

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
 * Relatório de cobertura: quantas páginas foram lidas e quantos trechos o
 * código achou em cada seção. Serve para desconfiar do resumo quando um
 * documento grande volta com zero trechos.
 */
const coverageOf = (docs: Array<{ title: string; text: string }>) =>
  docs.map((d) => {
    const blocks = locate(d.text);
    const keys = Object.keys(blocks) as Array<keyof Sections>;
    const counts = Object.fromEntries(keys.map((k) => [k, blocks[k].length]));
    const total = keys.reduce((n, k) => n + blocks[k].length, 0);
    return {
      title: d.title,
      pages: splitPages(d.text).length,
      blocks: counts,
      total,
      warning: total === 0 ? "nenhum trecho encontrado neste documento" : undefined,
    };
  });

/**
 * A página vem SEMPRE do trecho que combina com a linha, não do que a IA
 * escreveu. Ela acertava o fato e errava a página (9h na p. 87 saía como
 * p. 89) — e página errada, no militarismo, não é detalhe.
 */
const fixPages = (sections: Sections, blocks: Record<keyof Sections, string[]>) => {
  const pageOf = (block: string) => Number(block.match(/^\[p\. (\d+)\]/)?.[1] ?? 0);

  for (const key of Object.keys(sections) as Array<keyof Sections>) {
    if (blocks[key].length === 0) continue;

    sections[key] = sections[key].map((line) => {
      if (/^nada$|^nenhuma\.?$/i.test(line.trim())) return line;

      let best = 0;
      let bestHits = 0;
      const lineSig = signature(line);
      for (const block of blocks[key]) {
        const blockSig = signature(block);
        let hits = 0;
        for (const t of lineSig) if (blockSig.has(t)) hits++;
        if (hits > bestHits) {
          bestHits = hits;
          best = pageOf(block);
        }
      }

      const cited = Number(line.match(/p\.\s*(\d+)/)?.[1] ?? 0);
      // Só troca quando o trecho combina de verdade com a linha.
      if (best === 0 || bestHits < 3) return line;
      if (cited === best) return line;
      return cited > 0 ? line.replace(/p\.\s*\d+/, `p. ${best}`) : `${line} · p. ${best}`;
    });
  }
};

/**
 * Soure: se a IA não escreveu nada mas o código achou trecho, conta os elogios
 * e cita as páginas. Silêncio num item que existe é o pior resultado possível.
 */
const fillSoure = (sections: Sections, blocks: Record<keyof Sections, string[]>) => {
  const empty = sections.soure.length === 0 || sections.soure.every((l) => /^nada$/i.test(l.trim()));
  if (!empty || blocks.soure.length === 0) return;

  const elogios = blocks.soure.join("\n").match(/ELOGIO/gi)?.length ?? 0;
  const pages = [...new Set(blocks.soure.map((b) => b.match(/^\[p\. (\d+)\]/)?.[1]).filter(Boolean))].slice(0, 3);
  if (elogios > 0) {
    sections.soure = [`🎖️ ${elogios} elogio(s) em Soure · p. ${pages.join(", ")}`];
  }
};

const formatQuotes = (q: Record<keyof Sections, string[]>): string =>
  (Object.keys(q) as Array<keyof Sections>)
    .map((k) => `=== ${k} ===\n${q[k].length === 0 ? "(nada)" : q[k].join("\n")}`)
    .join("\n\n");

/**
 * Duas etapas por documento:
 *   1. LOCALIZAR — o código acha os trechos relevantes, com a página;
 *   2. ESCREVER — a IA interpreta SÓ esses trechos.
 * A IA não varre o documento inteiro: é isso que impede esquecer item,
 * duplicar linha e inventar o que não está escrito.
 */
const summarizeDoc = async (
  apiKey: string,
  model: string,
  doc: { title: string; text: string },
): Promise<{ sections: Sections; blocks: Record<keyof Sections, string[]> }> => {
  const blocks = locate(doc.text);
  const total = (Object.keys(blocks) as Array<keyof Sections>).reduce((n, k) => n + blocks[k].length, 0);
  if (total === 0) return { sections: EMPTY_SECTIONS(), blocks };

  const written = await callAI(
    apiKey,
    model,
    WRITE_PROMPT,
    `Documento: ${doc.title}\n\nTRECHOS LOCALIZADOS:\n${formatQuotes(blocks)}`,
  );
  return { sections: toSections(written), blocks };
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

// Teto de linhas por seção: CPR XI e Soure são para informar, não para detalhar.
const MAX_LINES: Record<keyof Sections, number> = {
  nome: 10,
  cipm20: 20,
  cpr11: 3,
  soure: 1,
  exoneracoes: 20,
};

/** O mesmo fato não sai em duas seções, e CPR XI/Soure não esticam. */
const enforceLimits = (sections: Sections) => {
  /** Duas linhas falam do mesmo assunto se compartilham N palavras-chave. */
  const overlaps = (a: string, b: string, min: number): boolean => {
    const sa = signature(a);
    const sb = signature(b);
    let hits = 0;
    for (const t of sa) if (sb.has(t)) {
      hits++;
      if (hits >= min) return true;
    }
    return false;
  };

  const dropRelated = (higher: string[], lower: string[], min: number): string[] =>
    lower.filter((line) => !higher.some((h) => overlaps(line, h, min)));

  /** Mesma norma (OS 057/2026) em duas seções é o mesmo fato repetido. */
  const dropSameNorm = (higher: string[], lower: string[]): string[] => {
    const norms = new Set(higher.flatMap(normTokens));
    if (norms.size === 0) return lower;
    return lower.filter((line) => {
      const t = normTokens(line);
      return t.length === 0 || !t.some((x) => norms.has(x));
    });
  };

  // 20ª CIPM > CPR XI > Soure: o mais específico manda. Linha do CPR XI que
  // cita a 20ª CIPM, Muaná ou Ponta de Pedras é conteúdo da 20ª CIPM.
  sections.cpr11 = dropSameNorm(sections.cipm20, sections.cpr11)
    .filter((line) => !RE_CIPM20.test(line))
    .filter((line) => RE_CPR11.test(line)); // CPR XI tem que citar o CPR XI
  sections.cpr11 = dropRelated(sections.cipm20, sections.cpr11, 4);
  sections.cpr11 = dropRelated(sections.exoneracoes, sections.cpr11, 5);

  sections.soure = dropSameNorm([...sections.cipm20, ...sections.cpr11], sections.soure)
    .filter((line) => !RE_CIPM20.test(line))
    .filter((line) => RE_SOURE.test(line)) // Soure tem que citar Soure ou o 8º BPM
    .filter((line) => !/f[ée]rias/i.test(line)); // férias não é o que acontece no comando
  sections.soure = dropRelated([...sections.cipm20, ...sections.cpr11], sections.soure, 4);

  // Exoneração/transferência é de oficial: praça não entra, nem que venha
  // de carona no contexto de um bloco. Férias também não é exoneração.
  sections.exoneracoes = sections.exoneracoes.filter(
    (line) => OFFICER_RE.test(line) && !PRACA_RE.test(line) && !/f[ée]rias/i.test(line),
  );

  // Férias não muda comando: não entra no CPR XI.
  sections.cpr11 = sections.cpr11.filter((line) => !/f[ée]rias/i.test(line));

  // Linha que não diz nada não vai para o WhatsApp.
  const USELESS = /sem destaque|sem altera[çc][ãa]o|nada de relevante|consta em rela[çc][ãa]o de militares|sem registro de novos fatos/i;
  for (const key of Object.keys(sections) as Array<keyof Sections>) {
    sections[key] = sections[key].filter((line) => !USELESS.test(line));
  }

  // O mesmo fato em duas páginas (o BG repete) é uma linha só.
  const withoutPage = (line: string) => line.replace(/[·,]?\s*p\.\s*[\d\-–,\s]+$/i, "").trim();
  for (const key of Object.keys(sections) as Array<keyof Sections>) {
    const seen = new Set<string>();
    sections[key] = sections[key].filter((line) => {
      const k = withoutPage(line).toLowerCase().replace(/\s+/g, " ");
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  // "🎖️ nada" não existe: marcador de vazio fica limpo.
  const EMPTY_MARK = /^[^\p{L}\p{N}]*(nada|nenhuma)\.?$/iu;
  for (const key of Object.keys(sections) as Array<keyof Sections>) {
    sections[key] = sections[key].map((line) =>
      EMPTY_MARK.test(line.trim()) ? (key === "exoneracoes" ? "Nenhuma." : "nada") : line,
    );
  }

  for (const key of Object.keys(MAX_LINES) as Array<keyof Sections>) {
    if (sections[key].length > MAX_LINES[key]) sections[key] = sections[key].slice(0, MAX_LINES[key]);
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

    // Depuração: mostra o que a localização encontrou, sem escrever nem enviar.
    if (body.debugExtract) {
      return json({
        debugExtract: docs.map((d) => {
          const blocks = locate(d.text);
          const keys = Object.keys(blocks) as Array<keyof Sections>;
          return {
            title: d.title,
            counts: Object.fromEntries(keys.map((k) => [k, blocks[k].length])),
            index: keys.flatMap((k) =>
              blocks[k].map((b) => ({
                section: k,
                page: b.match(/^\[p\. (\d+)\]/)?.[1] ?? "?",
                head: b.split("\n").slice(0, 8).join(" ").replace(/\s+/g, " ").slice(0, 150),
              })),
            ),
          };
        }),
      });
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
      const { sections, blocks } = result.value;
      cleanSections(sections);
      for (const key of Object.keys(sections) as Array<keyof Sections>) {
        sections[key] = unique(sections[key]);
      }
      dedupeAgainstSections(sections);
      enforceLimits(sections);
      fixPages(sections, blocks);
      fillSoure(sections, blocks);
      messages.push({ title: doc.title, text: buildMessage(buildHeader(doc.title, bgDate), sections) });
    });

    if (messages.length === 0) return json({ error: "A IA não conseguiu resumir nenhum documento", details: errors }, 502);

    if (dryRun) return json({ dryRun: true, messages: messages.map((m) => m.text), coverage: coverageOf(docs), errors });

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
      {
        success: sent > 0,
        complete: sent === recipients.length,
        sent,
        messages: messages.map((m) => m.text),
        results,
        coverage: coverageOf(docs),
        errors,
      },
      sent > 0 ? 200 : 502,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-summary error:", msg);
    return json({ error: msg }, 500);
  }
});
