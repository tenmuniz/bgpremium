import { supabase } from '@/integrations/supabase/client';

export interface BGItem {
  title: string;
  link: string;
  date: string | null;
  isAdit: boolean;
  number: string | null;
}

export interface BGResponse {
  success: boolean;
  items: BGItem[];
  todayBG: BGItem | null;
  lastBG: BGItem | null;
  auth?: {
    attempted: boolean;
    success: boolean;
  };
  error?: string;
}

export interface BGCredentials {
  username: string;
  password: string;
}

const MONTH_SLUGS = [
  'janeiro',
  'fevereiro',
  'marco',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
] as const;

/**
 * Monta a URL da categoria do mês no site da PMPA.
 * Padrão observado (2026): 2154-janeiro, 2155-fevereiro, ...
 * Para manter a UX simples, inferimos o ID como base + índice do mês.
 */
export function getCategoryUrlForMonth(year: number, monthIndex0: number): string {
  const safeMonth = Math.min(11, Math.max(0, monthIndex0));
  const slug = MONTH_SLUGS[safeMonth];

  // Base conhecida para 2026 (Jan = 2154). Caso mude no futuro, ainda dá pra ajustar aqui.
  const baseIdByYear: Record<number, number> = {
    2026: 2154,
  };
  const baseId = baseIdByYear[year] ?? 2154;

  const categoryId = baseId + safeMonth;
  return `https://www.pm.pa.gov.br/bg-e-adit/category/${categoryId}-${slug}.html`;
}

export function getCategoryUrlForDate(date: Date): string {
  return getCategoryUrlForMonth(date.getFullYear(), date.getMonth());
}

export async function fetchBGStatus(
  url: string,
  includeAdit: boolean = false,
  credentials?: BGCredentials,
  targetDate?: string
): Promise<BGResponse> {
  try {
    const { data, error } = await supabase.functions.invoke('fetch-bg', {
      body: { url, includeAdit, credentials, targetDate }
    });

    if (error) {
      console.error('Erro na função edge:', error);
      return {
        success: false,
        items: [],
        todayBG: null,
        lastBG: null,
        error: error.message || 'Erro ao verificar BG'
      };
    }

    return data as BGResponse;
  } catch (err) {
    console.error('Erro ao chamar API:', err);
    return {
      success: false,
      items: [],
      todayBG: null,
      lastBG: null,
      error: err instanceof Error ? err.message : 'Erro de conexão'
    };
  }
}

// Formata data atual no padrão brasileiro
export function formatTodayDate(): string {
  return formatDate(new Date());
}

export function formatDate(date: Date): string {
  const months = ['JAN', 'FEV', 'MAR', 'ABR', 'MAI', 'JUN', 'JUL', 'AGO', 'SET', 'OUT', 'NOV', 'DEZ'];
  const d = new Date(date);
  const day = d.getDate().toString().padStart(2, '0');
  const month = months[d.getMonth()];
  const year = d.getFullYear();
  return `${day} ${month} ${year}`;
}
