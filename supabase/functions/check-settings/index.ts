import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // Garante que o Vault tenha a URL e a service key e que o job do pg_cron
  // exista. Numa instalação nova (fora da Lovable) é isto que cria o cron;
  // em bancos que já têm tudo, a chamada é inofensiva.
  const bootstrapCron = async (): Promise<string | null> => {
    const { data, error } = await sb.rpc("set_bg_cron_secrets", {
      p_url: Deno.env.get("SUPABASE_URL"),
      p_key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),
    });
    if (error) {
      console.error("bootstrap do cron:", error.message);
      return null;
    }
    return typeof data === "string" ? data : null;
  };

  try {
    let cron = await bootstrapCron();
    const body = await req.json().catch(() => ({}));
    if (body?.action === "whatsapp") {
      if (typeof body.enabled !== "boolean") return json({ error: "Valor inválido" }, 400);
      const { error } = await sb.from("bg_check_settings")
        .update({ whatsapp_enabled: body.enabled, updated_at: new Date().toISOString() })
        .eq("id", 1);
      if (error) throw error;
    }
    if (body?.action === "save") {
      const i = Number(body.interval_minutes), s = Number(body.start_hour), e = Number(body.end_hour);
      if (![i, s, e].every(Number.isInteger) || i < 5 || i > 60 || s < 0 || s > 23 || e < 1 || e > 24 || e <= s) {
        return json({ error: "Valores inválidos" }, 400);
      }
      const { error } = await sb.from("bg_check_settings")
        .update({ interval_minutes: i, start_hour: s, end_hour: e, updated_at: new Date().toISOString() })
        .eq("id", 1);
      if (error) throw error;
      const { error: rpcErr } = await sb.rpc("apply_bg_check_schedule");
      if (rpcErr) throw rpcErr;
      cron = (await bootstrapCron()) ?? cron;
    }
    const { data, error } = await sb.from("bg_check_settings")
      .select("interval_minutes, start_hour, end_hour, completed_date, whatsapp_enabled").eq("id", 1).single();
    if (error) throw error;
    return json({ settings: data, cron });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Erro" }, 500);
  }
});
