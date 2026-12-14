// v2 Gestor.Web v3
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

// ── Helpers ──────────────────────────────────────────────────────────

function base64urlEncode(buf: Uint8Array): string {
  let b = "";
  for (const byte of buf) b += String.fromCharCode(byte);
  return btoa(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(str: string): Uint8Array<ArrayBuffer> {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concatBuffers(...bufs: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const len = bufs.reduce((s, b) => s + b.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const b of bufs) {
    out.set(b, offset);
    offset += b.length;
  }
  return out;
}

// ── VAPID JWT (ES256) ────────────────────────────────────────────────

async function createVapidJwt(endpoint: string, privateKeyJwk: JsonWebKey, subject: string): Promise<string> {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;

  const header = base64urlEncode(new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64urlEncode(new TextEncoder().encode(JSON.stringify({ aud: audience, exp, sub: subject })));

  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );

  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`),
  );

  const sig = base64urlEncode(new Uint8Array(sigBuf));
  return `${header}.${payload}.${sig}`;
}

// ── Web Push Encryption (RFC 8291 / aes128gcm) ──────────────────────

async function encryptPayload(
  plaintext: string,
  subscriberP256dh: string,
  subscriberAuth: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const subscriberPubRaw = base64urlDecode(subscriberP256dh);
  const authSecret = base64urlDecode(subscriberAuth);

  // Ephemeral ECDH key pair
  const localKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);

  const localPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", localKeyPair.publicKey));

  // Import subscriber public key
  const subscriberPubKey = await crypto.subtle.importKey(
    "raw",
    subscriberPubRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  // ECDH shared secret
  const sharedSecretBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: subscriberPubKey },
    localKeyPair.privateKey,
    256,
  );

  // IKM = HKDF(salt=auth, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || local_pub, L=32)
  const sharedSecretKey = await crypto.subtle.importKey("raw", sharedSecretBits, { name: "HKDF" }, false, [
    "deriveBits",
  ]);

  const ikmInfo = concatBuffers(new TextEncoder().encode("WebPush: info\0"), subscriberPubRaw, localPubRaw);

  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", salt: authSecret, info: ikmInfo, hash: "SHA-256" },
      sharedSecretKey,
      256,
    ),
  );

  // salt (random 16 bytes)
  const salt = crypto.getRandomValues(new Uint8Array(16));

  // PRK key
  const prkKey = await crypto.subtle.importKey("raw", ikm, { name: "HKDF" }, false, ["deriveBits"]);

  // CEK = HKDF(salt, ikm, "Content-Encoding: aes128gcm\0", 16)
  const cek = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        salt,
        info: new TextEncoder().encode("Content-Encoding: aes128gcm\0"),
        hash: "SHA-256",
      },
      prkKey,
      128,
    ),
  );

  // nonce = HKDF(salt, ikm, "Content-Encoding: nonce\0", 12)
  const nonce = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        salt,
        info: new TextEncoder().encode("Content-Encoding: nonce\0"),
        hash: "SHA-256",
      },
      prkKey,
      96,
    ),
  );

  // Encrypt with AES-128-GCM
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);

  const paddedPayload = concatBuffers(
    new TextEncoder().encode(plaintext),
    new Uint8Array([2]), // delimiter
  );

  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, paddedPayload));

  // aes128gcm header: salt(16) || rs(4) || idlen(1) || keyid(65) || ciphertext
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);

  return concatBuffers(salt, rs, new Uint8Array([localPubRaw.length]), localPubRaw, ciphertext);
}

// ── Send Push ────────────────────────────────────────────────────────

async function sendPush(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapidPublicKey: string,
  vapidPrivateKeyJwk: JsonWebKey,
): Promise<boolean> {
  try {
    const jwt = await createVapidJwt(subscription.endpoint, vapidPrivateKeyJwk, "mailto:bg-notify@consulta-bg.app");

    const body = await encryptPayload(payload, subscription.p256dh, subscription.auth);

    const res = await fetch(subscription.endpoint, {
      method: "POST",
      headers: {
        Authorization: `vapid t=${jwt}, k=${vapidPublicKey}`,
        "Content-Type": "application/octet-stream",
        "Content-Encoding": "aes128gcm",
        TTL: "86400",
      },
      body,
    });

    if (res.status === 410 || res.status === 404) {
      // Subscription expired / invalid – should be removed
      return false;
    }

    return res.ok;
  } catch (e) {
    console.error("Erro ao enviar push:", e);
    return false;
  }
}

// ── Detecção de BG novo (Gestor.Web) ────────────────────────────────
//
// O Gestor.Web publica os BGs com atraso variável (às vezes dias depois da
// data do documento). Por isso não procuramos "o BG de hoje": cada documento
// tem um id, e enviamos todo documento cujo id ainda não foi registrado em
// notification_log (bg_date = "doc:<id>").

const DOC_PREFIX = "doc:";
const NIGHT_PREFIX = "noite:"; // marca que o BG daquela noite já foi enviado
// Janela noturna (horário de Brasília): do "start_hour" da tela de
// configurações (bg_check_settings, padrão 19h) até 03h da madrugada seguinte,
// porque o BG às vezes sai depois da meia-noite. O intervalo do cron também
// vem dessa tela. Fora da janela, ou depois que o BG da noite já foi enviado,
// a função retorna sem acessar o Gestor.Web.
const DEFAULT_START_HOUR = 19;
const END_HOUR_NEXT_DAY = 3; // exclusivo (para às 03:00)
const SKIP_WEEKDAYS = [6, 0]; // noites de sábado e domingo (não sai BG)
const AFTER_BG_GRACE_MIN = 30; // continua sondando por aditamentos após o BG
const MAX_DOCS_PER_RUN = 15;

interface Item {
  id: number;
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

const MONTHS_FMT = ["JAN", "FEV", "MAR", "ABR", "MAI", "JUN", "JUL", "AGO", "SET", "OUT", "NOV", "DEZ"];
// Chave estável de um documento, independente do id e do formato do título:
// "06 NOV 2026|203|BG" ou "06 NOV 2026|203|A:DGEC"
const KEY_PREFIX = "key:";
function docKey(it: Item): string {
  const norm = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "");
  const number = String(it.number ?? "").replace(/\D/g, "") || norm(it.title).slice(0, 20);
  if (!it.isAdit) return `${KEY_PREFIX}${it.date}|${number}|BG`;
  const parts = it.title.split(/\s[-—–]\s/);
  const suffix = parts.length > 1 ? norm(parts[parts.length - 1]) : norm(it.title);
  return `${KEY_PREFIX}${it.date}|${number}|A:${suffix}`;
}

const formatDateBR = (d: Date) =>
  `${String(d.getDate()).padStart(2, "0")} ${MONTHS_FMT[d.getMonth()]} ${d.getFullYear()}`;

async function fetchMonth(mes: string): Promise<Item[]> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/fetch-bg`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
    },
    body: JSON.stringify({ mes, includeAdit: true }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body?.success) {
    throw new Error(`fetch-bg ${mes}: ${body?.error ?? `HTTP ${res.status}`}`);
  }
  return (Array.isArray(body.items) ? body.items : []).filter((it: Item) => typeof it?.id === "number" && it.link);
}

// ── Main handler ─────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  try {
    const reqBody = (await req.json().catch(() => ({}))) as { force?: boolean };
    const force = Boolean(reqBody?.force);

    const brasilia = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
    const hour = brasilia.getHours();

    // A "noite" é identificada pela data em que a janela começou
    // (01:30 de terça pertence à noite de segunda).
    const nightStart = new Date(brasilia);
    if (hour < END_HOUR_NEXT_DAY) nightStart.setDate(nightStart.getDate() - 1);
    const nightKey = `${NIGHT_PREFIX}${nightStart.getFullYear()}-${String(nightStart.getMonth() + 1).padStart(2, "0")}-${String(nightStart.getDate()).padStart(2, "0")}`;
    const nightLabel = formatDateBR(nightStart); // ex.: "11 NOV 2026" (usado em bg_check_settings.completed_date)

    const { data: cfg } = await supabase.from("bg_check_settings").select("start_hour").eq("id", 1).maybeSingle();
    const startHour = Number.isInteger(cfg?.start_hour) ? (cfg!.start_hour as number) : DEFAULT_START_HOUR;

    if (!force) {
      const inWindow = hour >= startHour || hour < END_HOUR_NEXT_DAY;
      if (!inWindow) {
        return json({ skipped: true, reason: `Fora da janela (${startHour}h–0${END_HOUR_NEXT_DAY}h)` });
      }
      if (SKIP_WEEKDAYS.includes(nightStart.getDay())) {
        return json({ skipped: true, reason: "Fim de semana (sem BG)" });
      }
      const { data: doneTonight } = await supabase
        .from("notification_log")
        .select("notified_at")
        .eq("bg_date", nightKey)
        .maybeSingle();
      // Depois de enviar o BG, continua olhando por mais 30 min (aditamentos
      // costumam sair logo em seguida); depois disso encerra a noite.
      const doneAt = doneTonight?.notified_at ? new Date(doneTonight.notified_at).getTime() : 0;
      if (doneAt && Date.now() - doneAt > AFTER_BG_GRACE_MIN * 60_000) {
        return json({ skipped: true, reason: "BG desta noite já enviado" });
      }
    }

    // Mês atual + mês anterior (BG do fim do mês pode ser postado no mês seguinte)
    const prev = new Date(brasilia.getFullYear(), brasilia.getMonth() - 1, 1);
    const months = brasilia.getDate() <= 10 ? [ym(brasilia), ym(prev)] : [ym(brasilia)];
    const items: Item[] = [];
    for (const mes of months) items.push(...(await fetchMonth(mes)));

    const { data: seenRows, error: seenErr } = await supabase
      .from("notification_log")
      .select("bg_date")
      .or(`bg_date.like.${DOC_PREFIX}%,bg_date.like.${KEY_PREFIX}%`);
    if (seenErr) throw new Error(`notification_log: ${seenErr.message}`);
    const seen = new Set((seenRows ?? []).map((r: { bg_date: string }) => r.bg_date));
    const isSeen = (it: Item) => seen.has(`${DOC_PREFIX}${it.id}`) || seen.has(docKey(it));

    // Registra pelo id E por uma chave estável (data + nº do BG + aditamento),
    // porque o Gestor às vezes reimporta o mesmo BG com outro id e outro título.
    const markSeen = async (list: Item[], sentCount: number) => {
      if (list.length === 0) return;
      const rows = list.flatMap((it) => [
        { bg_date: `${DOC_PREFIX}${it.id}`, sent_count: sentCount },
        { bg_date: docKey(it), sent_count: sentCount },
      ]);
      const { error } = await supabase.from("notification_log").upsert(rows, {
        onConflict: "bg_date",
        ignoreDuplicates: true,
      });
      if (error) console.error("Falha ao registrar documentos:", error.message);
    };

    // Primeira execução com o Gestor.Web: registra o que já existe sem enviar
    // (evita disparar todo o acervo do mês no WhatsApp).
    if (seen.size === 0) {
      await markSeen(items, 0);
      return json({
        seeded: true,
        registered: items.length,
        reason: "Primeira execução: acervo atual registrado sem envio",
      });
    }

    // Só envia o BG da noite atual (data do documento = data da noite).
    // BGs de dias anteriores postados com atraso, ou reimportados pelo Gestor,
    // são apenas registrados, sem envio.
    const unseen = items.filter((it) => !isSeen(it));
    const stale = unseen.filter((it) => it.date !== nightLabel);
    if (stale.length > 0) {
      await markSeen(stale, 0);
      console.log(
        "Ignorados (data diferente da noite atual):",
        stale.map((it) => it.title),
      );
    }

    const newItems = unseen
      .filter((it) => it.date === nightLabel)
      .sort((a, b) => a.id - b.id)
      .slice(0, MAX_DOCS_PER_RUN);

    if (newItems.length === 0) {
      return json({
        skipped: true,
        reason: `Nenhum BG novo de ${nightLabel}`,
        checked: items.length,
        ignoredOld: stale.length,
      });
    }

    // Agrupa por data do documento (BG + aditamentos do mesmo dia juntos)
    const groups = new Map<string, Item[]>();
    for (const it of newItems) {
      const key = it.date ?? "sem data";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(it);
    }
    // BG principal primeiro, depois aditamentos
    for (const list of groups.values()) {
      list.sort((a, b) => Number(a.isAdit) - Number(b.isAdit) || a.id - b.id);
    }

    // ── Push (uma notificação resumindo tudo) ──
    let pushSent = 0;
    const expiredIds: string[] = [];
    const { data: subscriptions } = await supabase.from("push_subscriptions").select("id, endpoint, p256dh, auth");

    if ((subscriptions?.length ?? 0) > 0) {
      const { data: vapidRow } = await supabase
        .from("vapid_keys")
        .select("public_key, private_key")
        .eq("id", 1)
        .maybeSingle();
      if (vapidRow) {
        const main = newItems.find((i) => !i.isAdit) ?? newItems[0];
        const payload = JSON.stringify({
          title: "📋 Novo BG Publicado!",
          body: newItems.length > 1 ? `${main.title} (+${newItems.length - 1} arquivo(s))` : main.title,
          url: "/",
        });
        const vapidPrivateKeyJwk = JSON.parse(vapidRow.private_key) as JsonWebKey;
        for (const sub of subscriptions ?? []) {
          const ok = await sendPush(sub, payload, vapidRow.public_key, vapidPrivateKeyJwk);
          if (ok) pushSent++;
          else expiredIds.push(sub.id);
        }
      } else {
        console.error("VAPID keys não configuradas; seguindo apenas com WhatsApp");
      }
    }
    if (expiredIds.length > 0) {
      await supabase.from("push_subscriptions").delete().in("id", expiredIds);
    }

    // ── WhatsApp + E-mail (um lote por data) ──
    const results: Record<string, unknown>[] = [];
    let whatsappTotal = 0;
    let emailTotal = 0;
    let deliveredMainBG = false;
    // Grupos prontos para registrar como vistos. O registro é adiado para
    // depois do resumo: se a IA falhar, a próxima verificação tenta de novo
    // (o PDF não reenvia — send-bg-whatsapp/send-bg-email são idempotentes).
    const toMark: Array<{ list: Item[]; count: number }> = [];

    const callFn = async (name: string, payload: unknown) => {
      let status = 0;
      let body: Record<string, unknown> = {};
      try {
        const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/${name}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          },
          body: JSON.stringify(payload),
        });
        status = res.status;
        body = await res.json().catch(() => ({}));
      } catch (e) {
        body = { error: e instanceof Error ? e.message : `erro ${name}` };
      }
      return { status, body };
    };

    for (const [bgDate, list] of groups) {
      const items = list.map((it) => ({ url: it.link, title: it.title, isAdit: it.isAdit, number: it.number }));

      const wa = await callFn("send-bg-whatsapp", { bgDate, items });
      const em = await callFn("send-bg-email", { bgDate, items });

      const waSent = typeof wa.body.sent === "number" ? (wa.body.sent as number) : 0;
      const emSent = typeof em.body.sent === "number" ? (em.body.sent as number) : 0;
      whatsappTotal += waSent;
      emailTotal += emSent;

      // As duas funções são idempotentes por arquivo/destinatário e devolvem
      // complete=true quando todos os arquivos chegaram a todos os
      // destinatários (ou não há destinatários / canal não configurado).
      // Enquanto qualquer canal estiver incompleto, a próxima verificação
      // retoma só o que faltou.
      const complete = wa.body.complete === true && em.body.complete === true;
      if (complete) {
        toMark.push({ list, count: waSent + emSent + pushSent });
        if (list.some((it) => !it.isAdit)) deliveredMainBG = true;
      } else {
        console.error("Entrega incompleta; nova tentativa na próxima execução", {
          bgDate,
          whatsapp: { status: wa.status, ...wa.body },
          email: { status: em.status, ...em.body },
        });
      }

      results.push({
        bgDate,
        files: list.map((it) => it.title),
        whatsapp: { status: wa.status, ...wa.body },
        email: { status: em.status, ...em.body },
      });
    }

    // ── Resumo por IA (só para os destinatários marcados) ──
    // Sai na MESMA execução, logo depois do PDF, para chegar junto com o BG.
    // Se o BG não foi entregue, o resumo não vai sozinho.
    // Idempotente pela chave resumo:<data> em notification_log.
    let summarySent = 0;
    let summaryOk = true;
    if (deliveredMainBG) {
      try {
        const sum = await callFn("send-bg-summary", {
          bgDate: nightLabel,
          items: newItems.map((it) => ({ url: it.link, title: it.title })),
        });
        if (typeof sum.body.sent === "number") summarySent = sum.body.sent as number;
        if (sum.body.error) {
          summaryOk = false;
          console.error("Resumo falhou:", sum.body.error);
        }
      } catch (e) {
        summaryOk = false;
        console.error("Resumo falhou:", e);
      }
    }

    // Registra os documentos como vistos. Só depois do resumo: se a IA falhou,
    // não registra, e a próxima verificação tenta o resumo outra vez.
    if (summaryOk) {
      for (const m of toMark) await markSeen(m.list, m.count);
    } else {
      console.error("Resumo não saiu; documentos não registrados — nova tentativa na próxima execução");
    }

    // BG principal entregue → encerra a sondagem desta noite.
    // Aditamentos que saírem depois serão enviados na noite seguinte (controle por id).
    if (deliveredMainBG) {
      await supabase
        .from("notification_log")
        .upsert(
          { bg_date: nightKey, sent_count: whatsappTotal + emailTotal + pushSent },
          { onConflict: "bg_date", ignoreDuplicates: true },
        );
      // Mantém a tela de configurações informada ("envios de hoje concluídos")
      await supabase
        .from("bg_check_settings")
        .update({ completed_date: nightLabel, updated_at: new Date().toISOString() })
        .eq("id", 1);
    }

    return json({
      success: whatsappTotal > 0 || emailTotal > 0 || pushSent > 0,
      nightDone: deliveredMainBG,
      newDocs: newItems.length,
      pushSent,
      expired: expiredIds.length,
      emailSent: emailTotal,
      summarySent,
      summaryOk,
      batches: results,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("check-bg-notify error:", msg);
    return json({ error: msg }, 500);
  }
});
