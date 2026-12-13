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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

const sanitizeEmail = (raw: string) => raw.trim().toLowerCase();
const validEmail = (e: string) => e.length <= 254 && EMAIL_RE.test(e);

// Qual provedor de e-mail está configurado nos secrets do projeto.
// "resend" usa RESEND_API_KEY; "gmail" usa as credenciais OAuth do Gmail.
const detectProvider = (): "resend" | "gmail" | null => {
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  try {
    const listAll = async () => {
      const { data, error } = await supabase
        .from("email_recipients")
        .select("id, name, email, active, created_at")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return json({ recipients: data ?? [], provider: detectProvider() });
    };

    if (req.method === "GET") return await listAll();

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "list" || action === "") return await listAll();

    if (action === "create") {
      const name = String(body.name ?? "").trim();
      const email = sanitizeEmail(String(body.email ?? ""));

      if (!name || name.length > 100) return json({ error: "Nome inválido" }, 400);
      if (!validEmail(email)) return json({ error: "E-mail inválido" }, 400);

      const { data, error } = await supabase
        .from("email_recipients")
        .insert({ name, email, active: true })
        .select()
        .single();

      if (error) {
        if (error.code === "23505") return json({ error: "Este e-mail já está cadastrado" }, 400);
        throw error;
      }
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
      if (typeof body.email === "string") {
        const e = sanitizeEmail(body.email);
        if (!validEmail(e)) return json({ error: "E-mail inválido" }, 400);
        patch.email = e;
      }
      if (typeof body.active === "boolean") patch.active = body.active;

      const { data, error } = await supabase
        .from("email_recipients")
        .update(patch)
        .eq("id", id)
        .select()
        .single();

      if (error) {
        if (error.code === "23505") return json({ error: "Este e-mail já está cadastrado" }, 400);
        throw error;
      }
      return json({ recipient: data });
    }

    if (action === "delete") {
      const id = String(body.id ?? "");
      if (!id) return json({ error: "id obrigatório" }, 400);
      const { error } = await supabase.from("email_recipients").delete().eq("id", id);
      if (error) throw error;
      return json({ success: true });
    }

    return json({ error: "Ação desconhecida" }, 400);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Erro desconhecido";
    console.error("email-recipients error:", msg);
    return json({ error: msg }, 500);
  }
});
