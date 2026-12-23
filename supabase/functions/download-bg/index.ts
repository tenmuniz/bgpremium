// Baixa o PDF de um BG/Aditamento do Gestor.Web PMPA. (v2)
// Recebe { url: "https://apiapoio.pm.pa.gov.br/boletins/bg/documentos/<id>/arquivo" } (o "link" devolvido por fetch-bg).
import { crypto as stdCrypto } from "https://deno.land/std@0.224.0/crypto/mod.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Expose-Headers": "Content-Disposition, Content-Type",
};

const API_BASE = "https://apiapoio.pm.pa.gov.br";
const DOC_URL_RE = /^https:\/\/apiapoio\.pm\.pa\.gov\.br\/boletins\/(bg|bgr|bar)\/documentos\/(\d+)\/arquivo$/i;

class AuthError extends Error {}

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

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const { url } = (await req.json().catch(() => ({}))) as { url?: string };
    const match = String(url ?? "")
      .trim()
      .match(DOC_URL_RE);
    if (!match) {
      return json({ error: "Link de documento inválido. Atualize a lista de BGs e tente novamente." }, 400);
    }

    const fetchPdf = async (token: string) =>
      fetch(url!.trim(), {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/pdf,*/*" },
        signal: AbortSignal.timeout(60000),
      });

    let res = await fetchPdf(await gestorLogin());
    if (res.status === 401) {
      cachedToken = null;
      res = await fetchPdf(await gestorLogin());
    }

    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return json({ error: `Erro ao baixar arquivo: HTTP ${res.status}`, details: txt.slice(0, 300) }, 502);
    }

    const headers: Record<string, string> = {
      ...corsHeaders,
      "Content-Type": res.headers.get("content-type") ?? "application/pdf",
    };
    const cd = res.headers.get("content-disposition");
    if (cd) headers["Content-Disposition"] = cd; // sem CD, quem chama usa o título como nome do arquivo

    return new Response(res.body, { status: 200, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Erro desconhecido";
    console.error("download-bg erro:", message);
    return json({ error: message }, error instanceof AuthError ? 401 : 500);
  }
});
