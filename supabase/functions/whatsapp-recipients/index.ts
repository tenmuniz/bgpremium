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

// JID grupo: <digitos>-<digitos>@g.us  OU  <digitos>@g.us (formato novo)
const isGroupJid = (s: string) => /^\d+(-\d+)?@g\.us$/.test(s);

// Extrai código de convite a partir de link ou string solta
const extractInviteCode = (raw: string): string | null => {
  const s = raw.trim();
  // URL completa
  const m = s.match(/chat\.whatsapp\.com\/(?:invite\/)?([A-Za-z0-9_-]{15,})/i);
  if (m) return m[1];
  // Código solto
  if (/^[A-Za-z0-9_-]{15,}$/.test(s)) return s;
  return null;
};

const pickGroupJid = (value: unknown): string | null => {
  if (typeof value === "string") return isGroupJid(value) ? value : null;
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  for (const key of ["JID", "jid", "id", "groupJid", "remoteJid"]) {
    const found = pickGroupJid(obj[key]);
    if (found) return found;
  }
  for (const nested of Object.values(obj)) {
    const found = pickGroupJid(nested);
    if (found) return found;
  }
  return null;
};

// Resolve invite code -> group JID via Evolution Go
const resolveInviteToJid = async (
  inviteCode: string,
  serverUrl: string,
  token: string,
  instanceName: string,
): Promise<string> => {
  const base = serverUrl.replace(/\/$/, "");
  const res = await fetch(`${base}/group/inviteInfo/${encodeURIComponent(instanceName)}?inviteCode=${encodeURIComponent(inviteCode)}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: token,
    },
  });

  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Falha ao consultar grupo (${res.status}): ${t || "sem detalhes"}`);
  }

  const data = await res.json().catch(() => ({} as Record<string, unknown>));
  const jid = pickGroupJid(data);

  if (!jid) {
    throw new Error(`Resposta inesperada da API ao resolver link: ${JSON.stringify(data).slice(0, 200)}`);
  }
  return jid;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const wapiUrl = Deno.env.get("WHATSAPI_SERVER_URL") ?? "";
  const wapiToken = Deno.env.get("WHATSAPI_INSTANCE_TOKEN") ?? "";
  const instanceName = Deno.env.get("WHATSAPI_INSTANCE_NAME") ?? "20cipm";

  try {
    if (req.method === "GET") {
      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .select("id, name, phone, active, kind, summary, created_at")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return json({ recipients: data ?? [] });
    }

    const body = await req.json().catch(() => ({}));
    const action = String(body.action ?? "");

    if (action === "list" || action === "") {
      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .select("id, name, phone, active, kind, summary, created_at")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return json({ recipients: data ?? [] });
    }

    if (action === "create") {
      const name = String(body.name ?? "").trim();
      const kind = body.kind === "group" ? "group" : "contact";
      const rawTarget = String(body.phone ?? "").trim();

      if (!name || name.length > 100) return json({ error: "Nome inválido" }, 400);

      let storedPhone = "";

      if (kind === "contact") {
        storedPhone = sanitizePhone(rawTarget);
        if (!validPhone(storedPhone)) {
          return json({ error: "Telefone inválido (use DDI+DDD+número, somente dígitos, 10–15)" }, 400);
        }
      } else {
        // grupo: aceita JID direto OU link de convite
        if (isGroupJid(rawTarget)) {
          storedPhone = rawTarget;
        } else {
          const code = extractInviteCode(rawTarget);
          if (!code) {
            return json({
              error: "Link/código de grupo inválido. Cole o link no formato https://chat.whatsapp.com/XXXXXXX",
            }, 400);
          }
          if (!wapiUrl || !wapiToken) {
            return json({ error: "Integração WhatsApp não configurada (servidor/token)" }, 500);
          }
          try {
            storedPhone = await resolveInviteToJid(code, wapiUrl, wapiToken, instanceName);
          } catch (e) {
            const msg = e instanceof Error ? e.message : "Erro ao resolver link do grupo";
            return json({ error: msg }, 502);
          }
        }
      }

      const { data, error } = await supabase
        .from("whatsapp_recipients")
        .insert({ name, phone: storedPhone, active: true, kind, summary: body.summary === true })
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
      if (typeof body.active === "boolean") patch.active = body.active;
      if (typeof body.summary === "boolean") patch.summary = body.summary;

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
