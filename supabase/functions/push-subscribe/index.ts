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

async function getOrCreateVapidKeys(
  supabase: ReturnType<typeof createClient>
): Promise<{ publicKey: string; privateKeyJwk: string }> {
  const { data } = await supabase
    .from("vapid_keys")
    .select("public_key, private_key")
    .eq("id", 1)
    .maybeSingle();

  if (data) {
    return { publicKey: data.public_key, privateKeyJwk: data.private_key };
  }

  // Generate new ECDSA P-256 key pair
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
      const { publicKey } = await getOrCreateVapidKeys(supabase);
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
