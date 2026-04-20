import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

// Phone: digits only, 10–15 chars (E.164-ish)
const sanitizePhone = (raw: string) => raw.replace(/\D+/g, "");
const validPhone = (p: string) => /^\d{10,15}$/.test(p);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  try {
    if (req.method === "GET") {
      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .select("id, name, phone, active, created_at")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return json({ recipients: data ?? [] });
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "create") {
      const name = String(body.name ?? "").trim();
      const phone = sanitizePhone(String(body.phone ?? ""));
      if (!name || name.length > 100) return json({ error: "Nome inválido" }, 400);
      if (!validPhone(phone)) return json({ error: "Telefone inválido (use DDI+DDD+número, somente dígitos, 10–15 caracteres)" }, 400);

      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .insert({ name, phone, active: true })
        .select()
        .single();
      if (error) throw error;
      return json({ recipient: data });
    }

    if (action === "update") {
      const id = String(body.id ?? "");
      if (!id) return json({ error: "id obrigatório" }, 400);
      const patch: Record<string, unknown> = {};
      if (typeof body.name === "string") {
        const n = body.name.trim();
        if (!n || n.length > 100) return json({ error: "Nome inválido" }, 400);
        patch.name = n;
      }
      if (typeof body.phone === "string") {
        const p = sanitizePhone(body.phone);
        if (!validPhone(p)) return json({ error: "Telefone inválido" }, 400);
        patch.phone = p;
      }
      if (typeof body.active === "boolean") patch.active = body.active;

      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .update(patch)
        .eq("id", id)
        .select()
        .single();
      if (error) throw error;
      return json({ recipient: data });
    }

    if (action === "delete") {
      const id = String(body.id ?? "");
      if (!id) return json({ error: "id obrigatório" }, 400);
      const { error } = await supabase
        .from("whatsapp_recipients")
        .delete()
        .eq("id", id);
      if (error) throw error;
      return json({ success: true });
    }

    return json({ error: "Ação desconhecida" }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    return json({ error: msg }, 500);
  }
});
