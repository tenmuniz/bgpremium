// Envia o BG (PDF em anexo) por e-mail para os destinatários cadastrados.
// Provedores suportados (detectados pelos secrets do projeto):
//   • Resend  → RESEND_API_KEY (+ EMAIL_FROM opcional)
//   • Gmail   → GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN (+ GMAIL_FROM opcional)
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

const SITE_URL = Deno.env.get("SITE_URL") ?? "https://bgpremium.lovable.app";

// Limite seguro de anexo (base64). Acima disso o e-mail vai só com o resumo.
const MAX_ATTACHMENT_CHARS = 26 * 1024 * 1024;

// Depois de N falhas no mesmo par (destinatário × arquivo) desiste, para um
// endereço com problema não travar a fila da noite.
const MAX_ATTEMPTS = 3;

type Provider = "resend" | "gmail";

const detectProvider = (): Provider | null => {
  if (Deno.env.get("RESEND_API_KEY")) return "resend";
  if (
    Deno.env.get("GMAIL_CLIENT_ID") &&
    Deno.env.get("GMAIL_CLIENT_SECRET") &&
    Deno.env.get("GMAIL_REFRESH_TOKEN")
  ) {
    return "gmail";
  }
  return null;
};

// ── Base64 / MIME ────────────────────────────────────────────────────

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
};

const utf8ToBase64 = (text: string) => bytesToBase64(new TextEncoder().encode(text));

const toBase64Url = (text: string) =>
  utf8ToBase64(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Quebra em linhas de 76 colunas (exigido para anexos em MIME). */
const wrap76 = (b64: string) => (b64.match(/.{1,76}/g) ?? []).join("\r\n");

const isAscii = (s: string) => /^[\x20-\x7E]*$/.test(s);

/** Assunto/cabeçalhos com acento precisam de RFC 2047. */
const mimeHeaderValue = (s: string) => (isAscii(s) ? s : `=?UTF-8?B?${utf8ToBase64(s)}?=`);

/** Nome de arquivo seguro para o cabeçalho (mantém o original em filename*). */
const asciiFilename = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/["\\\r\n]/g, "")
    .trim() || "BG.pdf";

interface Attachment {
  filename: string;
  base64: string;
}

interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachment?: Attachment;
}

function buildMime(from: string, msg: EmailMessage): string {
  const boundary = `bg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const alt = `${boundary}-alt`;
  const disk = msg.attachment ? asciiFilename(msg.attachment.filename) : "";

  const lines: string[] = [
    `From: ${from}`,
    `To: ${msg.to}`,
    `Subject: ${mimeHeaderValue(msg.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    "",
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    "",
    `--${alt}`,
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(utf8ToBase64(msg.text)),
    "",
    `--${alt}`,
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap76(utf8ToBase64(msg.html)),
    "",
    `--${alt}--`,
    "",
  ];

  if (msg.attachment) {
    lines.push(
      `--${boundary}`,
      `Content-Type: application/pdf; name="${disk}"`,
      `Content-Disposition: attachment; filename="${disk}"; filename*=UTF-8''${encodeURIComponent(msg.attachment.filename)}`,
      "Content-Transfer-Encoding: base64",
      "",
      wrap76(msg.attachment.base64),
      "",
    );
  }

  lines.push(`--${boundary}--`, "");
  return lines.join("\r\n");
}

// ── Resend ───────────────────────────────────────────────────────────

async function sendViaResend(msg: EmailMessage): Promise<void> {
  const key = Deno.env.get("RESEND_API_KEY")!;
  const from = Deno.env.get("EMAIL_FROM") ?? "BG Notify <onboarding@resend.dev>";

  const res = await fetchWithTimeout(
    "https://api.resend.com/emails",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [msg.to],
        subject: msg.subject,
        html: msg.html,
        text: msg.text,
        attachments: msg.attachment
          ? [{ filename: msg.attachment.filename, content: msg.attachment.base64 }]
          : undefined,
      }),
    },
    45_000,
  );

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const detail = data?.message ?? data?.error ?? (await res.text().catch(() => ""));
    throw new Error(`Resend HTTP ${res.status}: ${String(detail).slice(0, 300)}`);
  }
}

// ── Gmail API (OAuth2) ───────────────────────────────────────────────

let gmailToken: { token: string; exp: number } | null = null;
let gmailFromAddress: string | null = null;

async function gmailAccessToken(): Promise<string> {
  const now = Date.now();
  if (gmailToken && gmailToken.exp - now > 60_000) return gmailToken.token;

  const res = await fetchWithTimeout(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: Deno.env.get("GMAIL_CLIENT_ID")!,
        client_secret: Deno.env.get("GMAIL_CLIENT_SECRET")!,
        refresh_token: Deno.env.get("GMAIL_REFRESH_TOKEN")!,
        grant_type: "refresh_token",
      }).toString(),
    },
    20_000,
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(
      `OAuth Gmail falhou (HTTP ${res.status}): ${data?.error_description ?? data?.error ?? "sem access_token"}`,
    );
  }

  gmailToken = {
    token: data.access_token as string,
    exp: now + (Number(data.expires_in) || 3000) * 1000,
  };
  return gmailToken.token;
}

async function gmailFrom(token: string): Promise<string> {
  const configured = Deno.env.get("GMAIL_FROM") ?? Deno.env.get("GMAIL_USER");
  if (configured) return configured;
  if (gmailFromAddress) return gmailFromAddress;

  const res = await fetchWithTimeout(
    "https://gmail.googleapis.com/gmail/v1/users/me/profile",
    { headers: { Authorization: `Bearer ${token}` } },
    15_000,
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.emailAddress) {
    throw new Error(`Não foi possível ler o endereço da conta Gmail (HTTP ${res.status})`);
  }
  gmailFromAddress = data.emailAddress as string;
  return gmailFromAddress;
}

async function sendViaGmail(msg: EmailMessage): Promise<void> {
  const token = await gmailAccessToken();
  const from = await gmailFrom(token);
  const raw = toBase64Url(buildMime(from, msg));

  const res = await fetchWithTimeout(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    },
    45_000,
  );

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const detail = data?.error?.message ?? data?.error ?? (await res.text().catch(() => ""));
    throw new Error(`Gmail HTTP ${res.status}: ${String(detail).slice(0, 300)}`);
  }
}

async function deliver(provider: Provider, msg: EmailMessage): Promise<void> {
  if (provider === "resend") return sendViaResend(msg);
  return sendViaGmail(msg);
}

// ── Download do PDF ──────────────────────────────────────────────────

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
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${serviceKey}` },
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
  const filenameRaw = cd.match(/filename=([^;]+)/i)?.[1]?.replace(/"/g, "").trim();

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
  if (!/\.pdf$/i.test(docName)) docName += ".pdf";

  const buf = await dlRes.arrayBuffer();
  return {
    title: item.title,
    isAdit: item.isAdit ?? false,
    docName,
    base64: bytesToBase64(new Uint8Array(buf)),
  };
};

// ── Conteúdo do e-mail ───────────────────────────────────────────────

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// "test" não tem anexo por natureza: a mensagem não pode sugerir falha.
type ContentMode = "attachment" | "too-large" | "test";

const NOTES: Record<ContentMode, string> = {
  attachment: "O arquivo PDF está em anexo.",
  "too-large": `O arquivo é grande demais para ir em anexo. Abra o app para baixar: ${SITE_URL}`,
  test: "Este é um e-mail de teste do Consulta BG. Quando um BG for publicado, ele chega aqui com o PDF em anexo.",
};

function buildContent(title: string, bgDate: string, mode: ContentMode) {
  const subject = `BG de ${bgDate}: ${title}`;
  const note = NOTES[mode];

  const text = [
    `Boletim Geral — ${bgDate}`,
    "",
    title,
    "",
    note,
    "",
    `Consulta BG · 20ª Companhia Independente · PMPA`,
    SITE_URL,
  ].join("\n");

  const html = `<!doctype html>
<html lang="pt-BR"><body style="margin:0;padding:24px;background:#f5f6f8;font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#111827">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:14px;padding:24px;border:1px solid #e5e7eb">
    <p style="margin:0 0 4px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#6b7280">Boletim Geral · ${escapeHtml(bgDate)}</p>
    <h1 style="margin:0 0 16px;font-size:18px;line-height:1.35;color:#111827">${escapeHtml(title)}</h1>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#374151">${escapeHtml(note)}</p>
    <a href="${SITE_URL}" style="display:inline-block;padding:10px 16px;border-radius:10px;background:#1d4ed8;color:#ffffff;font-size:14px;text-decoration:none">Abrir o Consulta BG</a>
    <p style="margin:20px 0 0;font-size:11px;color:#9ca3af">Enviado automaticamente · Consulta BG · 20ª Companhia Independente · PMPA</p>
  </div>
</body></html>`;

  return { subject, text, html };
}

// ── Handler ──────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  try {
    const started = Date.now();
    const TIME_BUDGET_MS = 90_000;

    const body = await req.json().catch(() => ({}));
    const isTest = Boolean(body.test);
    const force = Boolean(body.force);
    const bgDate = String(body.bgDate ?? new Date().toLocaleDateString("pt-BR"));

    let items: SendItem[] = [];
    if (Array.isArray(body.items) && body.items.length > 0) {
      items = body.items
        .map((it: SendItem) => ({
          url: String(it?.url ?? ""),
          title: String(it?.title ?? "Boletim Geral"),
          isAdit: Boolean(it?.isAdit),
          number: it?.number ?? null,
        }))
        .filter((it: SendItem) => it.url);
    } else if (body.bgUrl) {
      items = [{ url: String(body.bgUrl), title: String(body.bgTitle ?? "Boletim Geral"), isAdit: false, number: null }];
    }

    if (!isTest && items.length === 0) {
      return json({ error: "Nenhum item para enviar (forneça items[] ou bgUrl)" }, 400);
    }

    // 1. Destinatários ativos
    const { data: allRecipients, error: recErr } = await supabase
      .from("email_recipients")
      .select("id, name, email, active")
      .eq("active", true)
      .order("created_at", { ascending: true });
    if (recErr) throw recErr;

    const onlyEmail = String(body.onlyEmail ?? "").trim().toLowerCase();
    const recipients = onlyEmail
      ? (allRecipients ?? []).filter((r) => String(r.email ?? "").toLowerCase() === onlyEmail)
      : allRecipients;

    if (onlyEmail && !recipients?.length) {
      return json({ error: "onlyEmail não corresponde a nenhum destinatário ativo" }, 400);
    }

    if (!recipients?.length) {
      return json({ complete: true, skipped: true, reason: "Nenhum e-mail cadastrado/ativo", sent: 0 });
    }

    const provider = detectProvider();
    if (!provider) {
      return json({
        complete: true,
        skipped: true,
        reason:
          "Envio por e-mail não configurado: defina RESEND_API_KEY (ou GMAIL_CLIENT_ID/GMAIL_CLIENT_SECRET/GMAIL_REFRESH_TOKEN) nos secrets do projeto",
        sent: 0,
      });
    }

    // 2. Modo teste: mensagem simples, sem anexo e sem histórico
    if (isTest) {
      const { text, html } = buildContent("E-mail de teste do Consulta BG", bgDate, "test");
      const subject = `Teste de envio · Consulta BG (${bgDate})`;
      const results: Array<{ email: string; success: boolean; error?: string }> = [];
      let sent = 0;

      for (const r of recipients) {
        try {
          await deliver(provider, { to: r.email, subject, text, html });
          sent++;
          results.push({ email: r.email, success: true });
        } catch (e) {
          const message = e instanceof Error ? e.message : "Erro desconhecido";
          results.push({ email: r.email, success: false, error: message });
        }
        await sleep(300);
      }

      return json({ success: sent > 0, test: true, provider, sent, failed: recipients.length - sent, results });
    }

    // 3. Envios já confirmados / tentativas que falharam (idempotência e retomada)
    const alreadySent = new Set<string>();
    const failedAttempts = new Map<string, number>();
    if (!force) {
      const { data: logRows } = await supabase
        .from("email_send_log")
        .select("recipient_email, bg_title, success")
        .eq("bg_date", bgDate);
      for (const row of logRows ?? []) {
        const key = `${row.recipient_email}|${row.bg_title ?? ""}`;
        if (row.success) alreadySent.add(key);
        else failedAttempts.set(key, (failedAttempts.get(key) ?? 0) + 1);
      }
    }

    const pendingPairs: Array<{ recipient: (typeof recipients)[number]; item: SendItem }> = [];
    let abandoned = 0;
    for (const r of recipients) {
      for (const item of items) {
        const key = `${r.email}|${item.title}`;
        if (alreadySent.has(key)) continue;
        // Um endereço inválido não pode travar a fila para sempre.
        if ((failedAttempts.get(key) ?? 0) >= MAX_ATTEMPTS) {
          abandoned++;
          continue;
        }
        pendingPairs.push({ recipient: r, item });
      }
    }

    if (pendingPairs.length === 0) {
      return json({
        success: true,
        complete: true,
        alreadyComplete: true,
        provider,
        sent: 0,
        pending: 0,
        abandoned,
        recipients: recipients.length,
        files: items.length,
      });
    }

    // 4. Envia arquivo por arquivo dentro da mesma execução. Antes era um PDF
    // por execução, e o cron (a cada 5 min) levava ~5 min entre um arquivo e
    // outro. Agora segue para o próximo enquanto houver tempo; o que sobrar é
    // retomado na próxima execução (a função continua idempotente).
    // Só começa um arquivo novo se ainda houver folga para o download (até
    // 60 s) caber no limite de execução da Edge Function.
    const START_NEW_FILE_BEFORE_MS = 50_000;
    const pendingTitles: string[] = [];
    for (const p of pendingPairs) if (!pendingTitles.includes(p.item.title)) pendingTitles.push(p.item.title);

    let sent = 0;
    let failed = 0;
    let timedOut = false;
    let attachedAll = true;
    const downloadErrors: string[] = [];
    const results: Array<{ email: string; title: string; success: boolean; error?: string }> = [];

    for (const [fileIdx, neededTitle] of pendingTitles.entries()) {
      if (fileIdx > 0 && Date.now() - started > START_NEW_FILE_BEFORE_MS) {
        timedOut = true;
        break;
      }
      const neededItem = items.find((it) => it.title === neededTitle)!;

      let file: PreparedFile | null = null;
      try {
        file = await prepareFile(neededItem, supabaseUrl, serviceKey);
      } catch (e) {
        const message = e instanceof Error ? e.message : "Falha desconhecida no download";
        downloadErrors.push(message);
        console.error(message);
        continue; // tenta os outros arquivos; este volta na próxima execução
      }

      const attach = file.base64.length <= MAX_ATTACHMENT_CHARS;
      if (!attach) attachedAll = false;
      const { subject, text, html } = buildContent(file.title, bgDate, attach ? "attachment" : "too-large");
      const attachment: Attachment | undefined = attach ? { filename: file.docName, base64: file.base64 } : undefined;

      // 5. Envia este arquivo para cada destinatário pendente
      for (const pair of pendingPairs) {
        if (pair.item.title !== neededTitle) continue;
        if (Date.now() - started > TIME_BUDGET_MS) {
          timedOut = true;
          break;
        }

        const r = pair.recipient;
        let ok = false;
        let errMsg: string | undefined;

        try {
          await deliver(provider, { to: r.email, subject, text, html, attachment });
          ok = true;
        } catch (e) {
          errMsg = e instanceof Error ? e.message : "Erro desconhecido";
        }

        if (ok) sent++;
        else failed++;

        results.push({ email: r.email, title: file.title, success: ok, error: errMsg });

        const { error: logError } = await supabase.from("email_send_log").insert({
          bg_date: bgDate,
          bg_title: file.title,
          recipient_email: r.email,
          recipient_name: r.name,
          success: ok,
          error_message: errMsg ?? null,
        });
        if (logError) console.error("Falha ao registrar envio de e-mail:", logError.message);

        // Pequena pausa entre envios para respeitar o limite do provedor
        await sleep(300);
      }
      if (timedOut) break;
    }

    if (sent === 0 && failed === 0 && downloadErrors.length > 0) {
      return json({ error: "Falha ao baixar o arquivo", complete: false, provider, downloadErrors }, 502);
    }

    // Falhas continuam pendentes (tentamos de novo na próxima execução) até
    // atingirem MAX_ATTEMPTS, quando o par é abandonado.
    const pending = pendingPairs.length - sent;
    const complete = pending <= 0;

    return json(
      {
        success: sent > 0,
        complete,
        pending: Math.max(pending, 0),
        timedOut,
        provider,
        sent,
        failed,
        abandoned,
        attached: attachedAll,
        downloadErrors,
        recipients: recipients.length,
        total: items.length * recipients.length,
        results,
      },
      sent > 0 ? 200 : 502,
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("send-bg-email error:", msg);
    return json({ error: msg }, 500);
  }
});
