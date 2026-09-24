import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

// ── Helpers ──────────────────────────────────────────────────────────

function base64urlEncode(buf: Uint8Array): string {
  let b = "";
  for (const byte of buf) b += String.fromCharCode(byte);
  return btoa(b).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concatBuffers(...bufs: Uint8Array[]): Uint8Array {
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

async function createVapidJwt(
  endpoint: string,
  privateKeyJwk: JsonWebKey,
  subject: string
): Promise<string> {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;

  const header = base64urlEncode(
    new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))
  );
  const payload = base64urlEncode(
    new TextEncoder().encode(JSON.stringify({ aud: audience, exp, sub: subject }))
  );

  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateKeyJwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  const sigBuf = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    new TextEncoder().encode(`${header}.${payload}`)
  );

  const sig = base64urlEncode(new Uint8Array(sigBuf));
  return `${header}.${payload}.${sig}`;
}

// ── Web Push Encryption (RFC 8291 / aes128gcm) ──────────────────────

async function encryptPayload(
  plaintext: string,
  subscriberP256dh: string,
  subscriberAuth: string
): Promise<Uint8Array> {
  const subscriberPubRaw = base64urlDecode(subscriberP256dh);
  const authSecret = base64urlDecode(subscriberAuth);

  // Ephemeral ECDH key pair
  const localKeyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );

  const localPubRaw = new Uint8Array(
    await crypto.subtle.exportKey("raw", localKeyPair.publicKey)
  );

  // Import subscriber public key
  const subscriberPubKey = await crypto.subtle.importKey(
    "raw",
    subscriberPubRaw,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  // ECDH shared secret
  const sharedSecretBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: subscriberPubKey },
    localKeyPair.privateKey,
    256
  );

  // IKM = HKDF(salt=auth, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || local_pub, L=32)
  const sharedSecretKey = await crypto.subtle.importKey(
    "raw",
    sharedSecretBits,
    { name: "HKDF" },
    false,
    ["deriveBits"]
  );

  const ikmInfo = concatBuffers(
    new TextEncoder().encode("WebPush: info\0"),
    subscriberPubRaw,
    localPubRaw
  );

  const ikm = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", salt: authSecret, info: ikmInfo, hash: "SHA-256" },
      sharedSecretKey,
      256
    )
  );

  // salt (random 16 bytes)
  const salt = crypto.getRandomValues(new Uint8Array(16));

  // PRK key
  const prkKey = await crypto.subtle.importKey(
    "raw",
    ikm,
    { name: "HKDF" },
    false,
    ["deriveBits"]
  );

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
      128
    )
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
      96
    )
  );

  // Encrypt with AES-128-GCM
  const aesKey = await crypto.subtle.importKey(
    "raw",
    cek,
    { name: "AES-GCM" },
    false,
    ["encrypt"]
  );

  const paddedPayload = concatBuffers(
    new TextEncoder().encode(plaintext),
    new Uint8Array([2]) // delimiter
  );

  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, paddedPayload)
  );

  // aes128gcm header: salt(16) || rs(4) || idlen(1) || keyid(65) || ciphertext
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);

  return concatBuffers(
    salt,
    rs,
    new Uint8Array([localPubRaw.length]),
    localPubRaw,
    ciphertext
  );
}

// ── Send Push ────────────────────────────────────────────────────────

async function sendPush(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapidPublicKey: string,
  vapidPrivateKeyJwk: JsonWebKey
): Promise<boolean> {
  try {
    const jwt = await createVapidJwt(
      subscription.endpoint,
      vapidPrivateKeyJwk,
      "mailto:bg-notify@consulta-bg.app"
    );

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

// ── BG URL builder ──────────────────────────────────────────────────

const MONTH_SLUGS = [
  "janeiro", "fevereiro", "marco", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

const MONTHS_FMT = [
  "JAN", "FEV", "MAR", "ABR", "MAI", "JUN",
  "JUL", "AGO", "SET", "OUT", "NOV", "DEZ",
];

const CATEGORY_IDS: Record<number, Partial<Record<number, number>>> = {
  2026: { 0: 2154, 1: 2155, 2: 2156, 3: 2157, 4: 2167 },
};

function getCategoryUrl(year: number, month0: number): string {
  const yearMap = CATEGORY_IDS[year] ?? {};
  let catId = yearMap[month0];
  if (!catId) {
    const known = Object.keys(yearMap).map(Number).sort((a, b) => a - b);
    if (known.length > 0) {
      const last = known[known.length - 1];
      catId = (yearMap[last] as number) + (month0 - last);
    } else {
      catId = 2154 + month0;
    }
  }
  return `https://www.pm.pa.gov.br/bg-e-adit/category/${catId}-${MONTH_SLUGS[month0]}.html`;
}

function formatDateBR(d: Date): string {
  const dd = String(d.getDate()).padStart(2, "0");
  return `${dd} ${MONTHS_FMT[d.getMonth()]} ${d.getFullYear()}`;
}

// ── Main handler ─────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    // Determine current time in Brasilia (UTC-3)
    const now = new Date();
    const brasiliaStr = now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" });
    const brasilia = new Date(brasiliaStr);

    const day = brasilia.getDay();
    const hour = brasilia.getHours();
    const todayStr = formatDateBR(brasilia);

    const { data: cfg } = await supabase
      .from("bg_check_settings")
      .select("start_hour, end_hour, completed_date")
      .eq("id", 1)
      .maybeSingle();
    const startHour = cfg?.start_hour ?? 19;
    const endHour = cfg?.end_hour ?? 23;

    // Only run on weekdays inside the configured window.
    if (day === 0 || day === 6 || hour < startHour || hour >= endHour) {
      return new Response(
        JSON.stringify({ skipped: true, reason: `Fora do horário (dias úteis ${startHour}h-${endHour}h)` }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Stop as soon as every delivery for today is done.
    if (cfg?.completed_date === todayStr) {
      return new Response(
        JSON.stringify({ skipped: true, reason: "Envios de hoje já concluídos" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    // Check if already notified today
    const { data: logEntry } = await supabase
      .from("notification_log")
      .select("id")
      .eq("bg_date", todayStr)
      .maybeSingle();

    // Não encerramos o fluxo aqui: o WhatsApp só é considerado concluído quando
    // TODOS os arquivos chegaram a TODOS os destinatários ativos. Esse controle
    // é feito dentro de send-bg-whatsapp (idempotente por arquivo/destinatário),
    // então se um lote caiu no meio a próxima execução do cron retoma o restante.



    // Call fetch-bg to check today's BG
    const monthUrl = getCategoryUrl(brasilia.getFullYear(), brasilia.getMonth());

    const bgRes = await fetch(
      `${Deno.env.get("SUPABASE_URL")}/functions/v1/fetch-bg`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
        },
        body: JSON.stringify({ url: monthUrl, includeAdit: true, targetDate: todayStr }),
      }
    );

    if (!bgRes.ok) {
      return new Response(
        JSON.stringify({ error: "Falha ao verificar BG", status: bgRes.status }),
        { status: 502, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const bgData = await bgRes.json();

    if (!bgData.success || !bgData.todayBG) {
      return new Response(
        JSON.stringify({ skipped: true, reason: "Nenhum BG novo encontrado" }),
        { headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const { data: subscriptions } = await supabase
      .from("push_subscriptions")
      .select("id, endpoint, p256dh, auth");

    const payload = JSON.stringify({
      title: "📋 Novo BG Publicado!",
      body: `${bgData.todayBG.title} – ${todayStr}`,
      url: "/",
    });

    let sentCount = 0;
    const expiredIds: string[] = [];

    // Não repete push quando ele já foi contabilizado; continua tentando o
    // WhatsApp até existir uma entrega confirmada no histórico específico.
    if (!logEntry && (subscriptions?.length ?? 0) > 0) {
      const { data: vapidRow } = await supabase
        .from("vapid_keys")
        .select("public_key, private_key")
        .eq("id", 1)
        .maybeSingle();

      if (!vapidRow) {
        console.error("VAPID keys não configuradas; seguindo apenas com WhatsApp");
      } else {
        const vapidPrivateKeyJwk = JSON.parse(vapidRow.private_key) as JsonWebKey;

        for (const sub of subscriptions ?? []) {
          const ok = await sendPush(
            sub,
            payload,
            vapidRow.public_key,
            vapidPrivateKeyJwk
          );
          if (ok) {
            sentCount++;
          } else {
            expiredIds.push(sub.id);
          }
        }
      }
    }

    // Clean up expired subscriptions
    if (expiredIds.length > 0) {
      await supabase
        .from("push_subscriptions")
        .delete()
        .in("id", expiredIds);
    }

    // Best-effort: send PDF via WhatsApp to registered recipients
    // Envia BG + todos os aditamentos do dia
    const todaysItems = Array.isArray(bgData.items)
      ? bgData.items
          .filter((it: any) => it?.date === todayStr && it?.link)
          .map((it: any) => ({
            url: it.link,
            title: it.title,
            isAdit: Boolean(it.isAdit),
            number: it.number ?? null,
          }))
      : [{
          url: bgData.todayBG.link,
          title: bgData.todayBG.title,
          isAdit: false,
        }];

    let whatsappResult: Record<string, unknown> | null = null;
    try {
      const waRes = await fetch(
        `${Deno.env.get("SUPABASE_URL")}/functions/v1/send-bg-whatsapp`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          },
          body: JSON.stringify({
            items: todaysItems,
            bgDate: todayStr,
          }),
        },
      );
      const waBody = await waRes.json().catch(() => ({}));
      whatsappResult = {
        status: waRes.status,
        ...(waBody && typeof waBody === "object" ? waBody as Record<string, unknown> : {}),
      };
    } catch (e) {
      whatsappResult = { error: e instanceof Error ? e.message : "erro whatsapp" };
      console.error("send-bg-whatsapp call failed:", whatsappResult);
    }

    const whatsappSent = typeof whatsappResult?.sent === "number" ? whatsappResult.sent : 0;
    const whatsappComplete = whatsappResult?.complete === true;
    const whatsappPending = typeof whatsappResult?.pending === "number" ? whatsappResult.pending : null;
    const anyDeliverySucceeded = sentCount > 0 || whatsappSent > 0 || whatsappComplete;

    if (anyDeliverySucceeded && !logEntry) {
      await supabase.from("notification_log").insert({
        bg_date: todayStr,
        sent_count: sentCount + whatsappSent,
      });
    } else if (!anyDeliverySucceeded) {
      console.error("Nenhum canal conseguiu entregar a notificação", {
        bgDate: todayStr,
        pushSent: sentCount,
        whatsappResult,
      });
    }

    if (whatsappComplete) {
      await supabase
        .from("bg_check_settings")
        .update({ completed_date: todayStr, updated_at: new Date().toISOString() })
        .eq("id", 1);
    } else {
      console.warn("Envio de WhatsApp incompleto; será retomado na próxima execução", {
        bgDate: todayStr,
        pending: whatsappPending,
      });
    }


    return new Response(
      JSON.stringify({
        success: anyDeliverySucceeded,
        sent: sentCount,
        expired: expiredIds.length,
        bg: bgData.todayBG.title,
        whatsapp: whatsappResult,
        logged: anyDeliverySucceeded,
      }),
      {
        status: anyDeliverySucceeded ? 200 : 502,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("check-bg-notify error:", msg);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
