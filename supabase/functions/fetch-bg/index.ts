// Busca a lista de BGs/Aditamentos no Gestor.Web PMPA  (v2)(gestorweb.pm.pa.gov.br).
// A API fica em apiapoio.pm.pa.gov.br e exige login (CPF + MD5 da senha → JWT válido por 7 dias).
import { crypto as stdCrypto } from "https://deno.land/std@0.224.0/crypto/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const API_BASE = "https://apiapoio.pm.pa.gov.br";

interface BGItem {
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
  id?: number;
  createdAt?: string | null;
}

interface BGResponse {
  success: boolean;
  items: BGItem[];
  todayBG: BGItem | null;
  lastBG: BGItem | null;
  auth?: { attempted: boolean; success: boolean };
  error?: string;
}

interface GestorDoc {
  id: number;
  categoria?: string;
  titulo?: string;
  numero?: string | null;
  data_documento?: string | null;
  criado_em?: string | null;
}

// ── Gestor.Web: login + chamadas autenticadas ───────────────────────

const MONTHS_FMT = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];

let cachedToken: { token: string; exp: number } | null = null;

const md5Hex = async (text: string) => {
  const buf = await stdCrypto.subtle.digest("MD5", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
};

const decodeJwtExp = (token: string): number => {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return Number(payload.exp) || 0;
  } catch {
    return 0;
  }
};

async function gestorLogin(): Promise<string> {
  const now = Date.now() / 1000;
  if (cachedToken && cachedToken.exp - now > 600) return cachedToken.token;

  const cpf = (Deno.env.get("GESTORWEB_CPF") ?? Deno.env.get("CPF") ?? "").replace(/\D/g, "");
  const senhaMd5 = (Deno.env.get("GESTORWEB_SENHA_MD5") ?? "").trim().toLowerCase();
  const senha = Deno.env.get("GESTORWEB_SENHA") ?? Deno.env.get("SENHA") ?? "";
  if (cpf.length !== 11 || (!senhaMd5 && !senha)) {
    throw new AuthError("Credenciais do Gestor.Web não configuradas (GESTORWEB_CPF e GESTORWEB_SENHA).");
  }

  const res = await fetch(`${API_BASE}/api/v1/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ cpf, senha: senhaMd5 || (await md5Hex(senha)) }),
    signal: AbortSignal.timeout(40000), // Gestor.Web às vezes leva ~20 s para logar
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.token) {
    throw new AuthError(
      `Login no Gestor.Web falhou (HTTP ${res.status}): ${data?.error ?? data?.message ?? "sem token"}`,
    );
  }
  cachedToken = { token: data.token, exp: decodeJwtExp(data.token) };
  return data.token;
}

class AuthError extends Error {}

async function gestorGet(path: string): Promise<Response> {
  const doFetch = async (token: string) =>
    fetch(`${API_BASE}/${path.replace(/^\/+/, "")}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json, application/pdf, */*" },
      signal: AbortSignal.timeout(45000),
    });
  let res = await doFetch(await gestorLogin());
  if (res.status === 401) {
    cachedToken = null; // token expirado/revogado → novo login
    res = await doFetch(await gestorLogin());
  }
  return res;
}

async function listDocsForMonth(mes: string): Promise<GestorDoc[]> {
  const all: GestorDoc[] = [];
  for (let page = 1; page <= 10; page++) {
    const res = await gestorGet(`boletins/bg/documentos?page=${page}&limit=100&mes=${mes}`);
    if (!res.ok) throw new Error(`Erro ao listar boletins (HTTP ${res.status})`);
    const body = await res.json();
    const data: GestorDoc[] = Array.isArray(body?.data) ? body.data : [];
    all.push(...data);
    if (data.length === 0 || all.length >= Number(body?.total ?? 0)) break;
  }
  return all;
}

function docToItem(d: GestorDoc): BGItem {
  const title = String(d.titulo ?? `Documento ${d.id}`).trim();
  let date: string | null = null;
  const m = String(d.data_documento ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) date = `${m[3]} ${MONTHS_FMT[Number(m[2]) - 1]} ${m[1]}`;
  const numero =
    String(d.numero ?? "")
      .split("/")[0]
      .trim() ||
    title.match(/n[ºo°]\s*(\d+)/i)?.[1] ||
    null;
  return {
    title,
    link: `${API_BASE}/boletins/bg/documentos/${d.id}/arquivo`,
    date,
    isAdit: /^aditamento/i.test(title),
    number: numero,
    id: d.id,
    createdAt: d.criado_em ?? null,
  };
}

// ── Datas ───────────────────────────────────────────────────────────

const MONTHS_PT: Record<string, number> = {
  JAN: 0,
  JANEIRO: 0,
  FEV: 1,
  FEVEREIRO: 1,
  MAR: 2,
  MARCO: 2,
  MARÇO: 2,
  ABR: 3,
  ABRIL: 3,
  MAI: 4,
  MAIO: 4,
  JUN: 5,
  JUNHO: 5,
  JUL: 6,
  JULHO: 6,
  AGO: 7,
  AGOSTO: 7,
  SET: 8,
  SETEMBRO: 8,
  OUT: 9,
  OUTUBRO: 9,
  NOV: 10,
  NOVEMBRO: 10,
  DEZ: 11,
  DEZEMBRO: 11,
};

function parseDate(dateStr: string): Date | null {
  const match = dateStr.match(/(\d{1,2})\s+([A-ZÇ]{3,9})\s+(\d{4})/i);
  if (!match) return null;
  const month = MONTHS_PT[match[2].toUpperCase()];
  if (month === undefined) return null;
  return new Date(parseInt(match[3], 10), month, parseInt(match[1], 10));
}

function brasiliaToday(): Date {
  const d = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  d.setHours(0, 0, 0, 0);
  return d;
}

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

function findBGForDate(items: BGItem[], target: Date, includeAdit: boolean): BGItem | null {
  return (
    items.find((it) => {
      if (!it.date || (!includeAdit && it.isAdit)) return false;
      const d = parseDate(it.date);
      return d?.getTime() === target.getTime();
    }) ?? null
  );
}

function findLastBG(items: BGItem[], includeAdit: boolean): BGItem | null {
  let last: BGItem | null = null;
  let lastDate: Date | null = null;
  for (const it of items) {
    if (!it.date || (!includeAdit && it.isAdit)) continue;
    const d = parseDate(it.date);
    if (d && (!lastDate || d > lastDate)) {
      lastDate = d;
      last = it;
    }
  }
  return last;
}

// ── Handler ─────────────────────────────────────────────────────────

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const body = (await req.json().catch(() => ({}))) as {
      includeAdit?: boolean;
      targetDate?: string;
      mes?: string; // "YYYY-MM" (opcional)
    };
    const includeAdit = Boolean(body.includeAdit);

    const target = (body.targetDate && parseDate(body.targetDate.trim())) || brasiliaToday();
    target.setHours(0, 0, 0, 0);
    const mes = /^\d{4}-\d{2}$/.test(body.mes ?? "") ? body.mes! : ym(target);

    const docs = await listDocsForMonth(mes);
    const items = docs.map(docToItem);
    console.log(`Gestor.Web: ${items.length} documentos em ${mes}`);

    const result: BGResponse = {
      success: true,
      items,
      todayBG: findBGForDate(items, target, includeAdit),
      lastBG: findLastBG(items, includeAdit),
      auth: { attempted: true, success: true },
    };
    return json(result);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Erro desconhecido";
    console.error("fetch-bg erro:", msg);
    if (error instanceof AuthError) {
      return json(
        {
          success: false,
          items: [],
          todayBG: null,
          lastBG: null,
          auth: { attempted: true, success: false },
          error: msg,
        },
        401,
      );
    }
    const offline = /aborted|timed? ?out|certificate|ECONNREFUSED|ENOTFOUND|connection/i.test(msg);
    if (offline) {
      return json({
        success: false,
        siteOffline: true,
        items: [],
        todayBG: null,
        lastBG: null,
        error: "Gestor.Web temporariamente indisponível. Tente novamente mais tarde.",
      });
    }
    return json({ success: false, items: [], todayBG: null, lastBG: null, error: msg }, 500);
  }
});
