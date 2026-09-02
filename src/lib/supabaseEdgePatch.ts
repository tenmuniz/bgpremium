import { supabase } from '@/integrations/supabase/client';

// Patch global para diagnóstico e fallback de Edge Functions
// Corrige o erro genérico "Failed to send a request to the Edge Function"
// logando causa real (função não deployada, CORS, URL incorreta) e tentando fallback via fetch direto.

const originalInvoke = supabase.functions.invoke.bind(supabase.functions);

// @ts-ignore - monkey patch intencional para melhorar resiliência
supabase.functions.invoke = async (functionName: string, options: any = {}) => {
  try {
    const result: any = await originalInvoke(functionName, options);
    if (result.error) {
      const msg = result.error?.message ? String(result.error.message) : String(result.error);
      console.error(`[EdgeFunction:${functionName}] error:`, result.error);
      if (msg.includes('Failed to send a request') || msg.includes('FunctionsFetchError')) {
        console.warn(
          `[EdgeFunction:${functionName}] Falha ao conectar. Verifique: 1) supabase functions deploy ${functionName} executado, 2) VITE_SUPABASE_URL correto, 3) CORS liberado na função (corsHeaders). Tentando fallback via fetch direto...`
        );
        // Fallback: tenta fetch direto para dar mensagem mais precisa
        try {
          const url = (import.meta as any).env?.VITE_SUPABASE_URL;
          const anonKey = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY;
          if (url && anonKey) {
            const fetchUrl = `${String(url).replace(/\/$/, '')}/functions/v1/${functionName}`;
            const res = await fetch(fetchUrl, {
              method: options?.method || 'POST',
              headers: {
                'Content-Type': 'application/json',
                apikey: anonKey,
                Authorization: `Bearer ${anonKey}`,
              },
              body: options?.body ? JSON.stringify(options.body) : undefined,
            });
            const text = await res.text();
            console.info(`[EdgeFunction:${functionName}] fallback status ${res.status}:`, text.slice(0, 500));
          }
        } catch (fallbackErr) {
          console.error(`[EdgeFunction:${functionName}] fallback falhou:`, fallbackErr);
        }
      }
    }
    return result;
  } catch (err: any) {
    console.error(`[EdgeFunction:${functionName}] throw:`, err);
    throw err;
  }
};

export {};
