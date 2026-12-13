import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

// ── helpers ──────────────────────────────────────────────────────────
function base64urlEncode(buf: Uint8Array): string {
  let binary = "";
  for (const byte of buf) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
  for (const b of bufs) { out.set(b, offset); offset += b.length; }
  return out;
}

async function createVapidJwt(endpoint: string, privateKeyJwk: JsonWebKey, subject: string): Promise<string> {
  const audience = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const header = base64urlEncode(new TextEncoder().encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = base64urlEncode(new TextEncoder().encode(JSON.stringify({ aud: audience, exp, sub: subject })));
  const privateKey = await crypto.subtle.importKey("jwk", privateKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sigBuf = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64urlEncode(new Uint8Array(sigBuf))}`;
}

async function encryptPayload(plaintext: string, subscriberP256dh: string, subscriberAuth: string): Promise<Uint8Array<ArrayBuffer>> {
  const subscriberPubRaw = base64urlDecode(subscriberP256dh);
  const authSecret = base64urlDecode(subscriberAuth);
  const localKeyPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const localPubRaw = new Uint8Array(await crypto.subtle.exportKey("raw", localKeyPair.publicKey));
  const subscriberPubKey = await crypto.subtle.importKey("raw", subscriberPubRaw, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const sharedSecretBits = await crypto.subtle.deriveBits({ name: "ECDH", public: subscriberPubKey }, localKeyPair.privateKey, 256);
  const sharedSecretKey = await crypto.subtle.importKey("raw", sharedSecretBits, { name: "HKDF" }, false, ["deriveBits"]);
  const ikmInfo = concatBuffers(new TextEncoder().encode("WebPush: info\0"), subscriberPubRaw, localPubRaw);
  const ikm = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", salt: authSecret, info: ikmInfo, hash: "SHA-256" }, sharedSecretKey, 256));
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await crypto.subtle.importKey("raw", ikm, { name: "HKDF" }, false, ["deriveBits"]);
  const cek = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", salt, info: new TextEncoder().encode("Content-Encoding: aes128gcm\0"), hash: "SHA-256" }, prkKey, 128));
  const nonce = new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", salt, info: new TextEncoder().encode("Content-Encoding: nonce\0"), hash: "SHA-256" }, prkKey, 96));
  const aesKey = await crypto.subtle.importKey("raw", cek, { name: "AES-GCM" }, false, ["encrypt"]);
  const paddedPayload = concatBuffers(new TextEncoder().encode(plaintext), new Uint8Array([2]));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, aesKey, paddedPayload));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concatBuffers(salt, rs, new Uint8Array([localPubRaw.length]), localPubRaw, ciphertext);
}

async function sendTestPush(
  subscription: { endpoint: string; p256dh: string; auth: string },
  payload: string,
  vapidPublicKey: string,
  vapidPrivateKeyJwk: JsonWebKey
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
    return res.ok;
  } catch (e) {
    console.error("Erro ao enviar push de teste:", e);
    return false;
  }
}

async function getOrCreateVapidKeys(
  supabase: ReturnType<typeof createClient<VapidDatabase>>
): Promise<{ publicKey: string; privateKeyJwk: string }> {
  const { data } = await supabase
    .from("vapid_keys")
    .select("public_key, private_key")
    .eq("id", 1)
    .maybeSingle();

  if (data) {
    return { publicKey: data.public_key, privateKeyJwk: data.private_key };
  }

  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"]
  );

  const publicKeyRaw = new Uint8Array(
    await crypto.subtle.exportKey("raw", keyPair.publicKey)
  );
  const publicKeyB64 = base64urlEncode(publicKeyRaw);

  const privateKeyJwk = JSON.stringify(
    await crypto.subtle.exportKey("jwk", keyPair.privateKey)
  );

  await supabase
    .from("vapid_keys")
    .upsert({ id: 1, public_key: publicKeyB64, private_key: privateKeyJwk });

  return { publicKey: publicKeyB64, privateKeyJwk };
}

// ── handler ──────────────────────────────────────────────────────────
type VapidDatabase = {
  public: {
    Tables: {
      vapid_keys: {
        Row: { id: number; public_key: string; private_key: string };
        Insert: { id: number; public_key: string; private_key: string };
        Update: { id?: number; public_key?: string; private_key?: string };
        Relationships: [];
      };
    };
    Views: Record<never, never>;
    Functions: Record<never, never>;
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
  );

  try {
    const body = await req.json();
    const action: string = body.action;

    if (action === "get-key") {
      const { publicKey } = await getOrCreateVapidKeys(createClient<VapidDatabase>(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!));
      return new Response(JSON.stringify({ publicKey }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "subscribe") {
      const { endpoint, p256dh, auth } = body.subscription as {
        endpoint: string;
        p256dh: string;
        auth: string;
      };

      if (!endpoint || !p256dh || !auth) {
        return new Response(
          JSON.stringify({ error: "Subscription data incompleta" }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      await supabase.from("push_subscriptions").upsert(
        { endpoint, p256dh, auth },
        { onConflict: "endpoint" }
      );

      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "unsubscribe") {
      const { endpoint } = body as { endpoint: string };
      if (endpoint) {
        await supabase
          .from("push_subscriptions")
          .delete()
          .eq("endpoint", endpoint);
      }
      return new Response(JSON.stringify({ ok: true }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (action === "send-test") {
      // Send test to ALL subscribed devices
      const { data: subscriptions } = await supabase
        .from("push_subscriptions")
        .select("endpoint, p256dh, auth");

      if (!subscriptions?.length) {
        return new Response(
          JSON.stringify({ error: "Nenhum dispositivo cadastrado" }),
          { status: 404, headers: { ...corsHeaders, "Content-Type": "application/json" } }
        );
      }

      const { publicKey, privateKeyJwk } = await getOrCreateVapidKeys(createClient<VapidDatabase>(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!));
      const vapidPrivateKey = JSON.parse(privateKeyJwk);

      const payload = JSON.stringify({
        title: "🔔 Teste de Notificação",
        body: "Se você está vendo isso, as notificações estão funcionando!",
        url: "/",
      });

      let sent = 0;
      for (const sub of subscriptions) {
        const ok = await sendTestPush(sub, payload, publicKey, vapidPrivateKey);
        if (ok) sent++;
      }

      return new Response(JSON.stringify({ ok: sent > 0, sent, total: subscriptions.length }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ error: "Ação inválida" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
